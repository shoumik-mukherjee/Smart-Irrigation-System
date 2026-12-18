// Parse / write the firmware CSV. Same rules as plot_results.py:
// lines starting with '#' are not data, repeated headers (after a reset) are skipped.
import { COLS, HEADER } from './firmware.js';

const num = (v) => (v === '' || v == null ? null : Number(v));

export function parseRow(line) {
  const p = line.trim().split(',');
  if (p.length !== COLS.length || !/^\d+$/.test(p[0])) return null;
  const r = {
    time_s: +p[0], raw_adc: num(p[1]), moisture_pct: num(p[2]), pump: num(p[3]),
    state: p[4], mode: p[5], clock: p[6], light_raw: num(p[7]),
    water_round_ml: num(p[8]), water_total_ml: num(p[9]), tank_left_ml: num(p[10]),
  };
  if ([r.raw_adc, r.moisture_pct, r.pump].some((v) => v == null || Number.isNaN(v))) return null;
  return r;
}

export function rowToCsv(r) {
  const f = (v) => (v == null ? '' : v);
  return [r.time_s, r.raw_adc, r.moisture_pct.toFixed(1), r.pump, r.state, r.mode, r.clock, r.light_raw,
    r.water_round_ml == null ? '' : r.water_round_ml.toFixed(1),
    r.water_total_ml == null ? '' : r.water_total_ml.toFixed(1),
    r.tank_left_ml == null ? '' : r.tank_left_ml.toFixed(1)].map(f).join(',');
}

// Continuous time axis: time_s restarts at 0 when the ESP32 resets.
export class TimeLine {
  constructor() { this.offset = 0; this.last = null; this.lastT = 0; }
  next(time_s) {
    if (this.last != null && time_s < this.last) this.offset = this.lastT + 1 - time_s;
    this.last = time_s;
    this.lastT = time_s + this.offset;
    return this.lastT;
  }
}

// Whole log text -> { rows (with .t), hashes [{line, afterRow}], headerSeen, restarts }
export function parseLog(text) {
  const rows = [], hashes = [];
  let headerCount = 0;
  const tl = new TimeLine();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#')) { hashes.push({ line, afterRow: rows.length - 1 }); continue; }
    if (line === HEADER) { headerCount++; continue; }
    const r = parseRow(line);
    if (r) { r.t = tl.next(r.time_s); rows.push(r); }
  }
  return { rows, hashes, headerSeen: headerCount > 0, restarts: Math.max(0, headerCount - 1) };
}

// Pump ON periods [{start, end}] in continuous seconds (end = first OFF row)
export function pumpPeriods(rows) {
  const out = [];
  let start = null;
  for (const r of rows) {
    if (r.pump === 1 && start == null) start = r.t;
    if (r.pump !== 1 && start != null) { out.push({ start, end: r.t }); start = null; }
  }
  if (start != null) out.push({ start, end: rows[rows.length - 1].t + 1 });
  return out;
}

// Summary for History & Export
export function summarize(rows, hashes = []) {
  if (!rows.length) return null;
  const m = rows.map((r) => r.moisture_pct);
  let waterings = 0;
  for (let i = 0; i < rows.length; i++) if (rows[i].pump === 1 && (i === 0 || rows[i - 1].pump !== 1)) waterings++;

  // ON time: exact from '# PUMP OFF ... after N ms' lines when present, else from rows (1 row/s)
  const offMs = hashes.map((h) => /^# PUMP OFF \(.*\) after (\d+) ms/.exec(h.line)).filter(Boolean).map((x) => +x[1]);
  const periods = pumpPeriods(rows);
  const rowsOnS = periods.reduce((a, p) => a + (p.end - p.start), 0);
  const onTimeS = offMs.length ? offMs.reduce((a, b) => a + b, 0) / 1000 : rowsOnS;
  const onMethod = offMs.length ? 'firmware PUMP OFF lines (exact ms)' : 'CSV rows (1 s resolution)';

  // Flow rate known from the log?
  let flow = null;
  for (const h of hashes) {
    const a = /flow=([\d.]+) mL\/s/.exec(h.line) || /^# OK flow = ([\d.]+) mL\/s/.exec(h.line);
    if (a) flow = +a[1];
  }
  // Water: sum water_round_ml at the end of each round (firmware estimate), else ON time x flow
  let water = null, waterMethod = 'not available (flow not calibrated in this log)';
  const ends = [];
  for (let i = 1; i < rows.length; i++) if (rows[i - 1].pump === 1 && rows[i].pump !== 1) ends.push(rows[i]);
  if (ends.length && ends.every((r) => r.water_round_ml != null)) {
    water = ends.reduce((a, r) => a + r.water_round_ml, 0);
    waterMethod = 'firmware estimate (water_round_ml = flow x pump time)';
  } else if (flow) {
    water = onTimeS * flow;
    waterMethod = `pump ON time x ${flow.toFixed(2)} mL/s`;
  }
  const tank = rows.filter((r) => r.tank_left_ml != null);
  return {
    rows: rows.length,
    durationS: rows[rows.length - 1].t - rows[0].t,
    clockStart: (rows.find((r) => r.clock && r.clock !== 'unset') || rows[0]).clock, clockEnd: rows[rows.length - 1].clock,
    waterings, onTimeS, onMethod, water, waterMethod, flow,
    moistMin: Math.min(...m), moistMax: Math.max(...m), moistAvg: m.reduce((a, b) => a + b, 0) / m.length,
    moistStart: m[0], moistEnd: m[m.length - 1],
    tankStart: tank.length ? tank[0].tank_left_ml : null, tankEnd: tank.length ? tank[tank.length - 1].tank_left_ml : null,
    blockedRows: rows.filter((r) => r.state === 'BLOCKED_TIME').length,
  };
}

export function downloadText(name, text, type = 'text/csv') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}
