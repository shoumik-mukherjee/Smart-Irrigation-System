// Chart.js helpers (vendor/chartjs/chart.umd.js -> global Chart).
import { pumpPeriods } from './csv.js';

const C = {
  ink: '#2b3a31', muted: '#6b766a', grid: 'rgba(63, 90, 70, 0.12)', paper: '#fbf8f0',
  moist: '#3f6b4c', light: '#b8862f', tank: '#3c8dbc', pump: '#3c8dbc', dry: 'rgba(194, 103, 63, 0.09)',
  mid: 'rgba(217, 178, 95, 0.13)', wet: 'rgba(110, 150, 104, 0.12)', line30: '#c2673f', line50: '#4f7a57',
};

const FONT = '"Figtree", system-ui, sans-serif';

const bgPlugin = {
  id: 'paperBg',
  beforeDraw(chart) {
    const { ctx, width, height } = chart;
    ctx.save(); ctx.fillStyle = C.paper; ctx.fillRect(0, 0, width, height); ctx.restore();
  },
};

// Shaded moisture zones, dashed thresholds and pump-ON periods
const bandsPlugin = {
  id: 'irrBands',
  beforeDatasetsDraw(chart, _a, opts) {
    if (!opts || !opts.enabled) return;
    const { ctx, chartArea: a, scales: { x, y } } = chart;
    ctx.save();
    ctx.beginPath(); ctx.rect(a.left, a.top, a.width, a.height); ctx.clip();
    if (opts.zones) {
      const band = (lo, hi, col) => { const y1 = y.getPixelForValue(hi), y2 = y.getPixelForValue(lo); ctx.fillStyle = col; ctx.fillRect(a.left, y1, a.width, y2 - y1); };
      band(0, opts.on, C.dry); band(opts.on, opts.off, C.mid); band(opts.off, 100, C.wet);
    }
    for (const p of opts.showPeriods === false ? [] : opts.periods || []) {
      const x1 = x.getPixelForValue(p.start), x2 = Math.max(x.getPixelForValue(p.end), x1 + 2);
      ctx.fillStyle = 'rgba(60, 141, 188, 0.20)'; ctx.fillRect(x1, a.top, x2 - x1, a.height);
      ctx.fillStyle = 'rgba(60, 141, 188, 0.85)'; ctx.fillRect(x1, a.bottom - 4, x2 - x1, 4);
    }
    if (opts.zones) {
      ctx.setLineDash([6, 5]); ctx.lineWidth = 1.4;
      for (const [v, col, label] of [[opts.on, C.line30, `pump ON below ${opts.on} %`], [opts.off, C.line50, `pump OFF above ${opts.off} %`]]) {
        const yy = Math.round(y.getPixelForValue(v)) + 0.5;
        ctx.strokeStyle = col; ctx.beginPath(); ctx.moveTo(a.left, yy); ctx.lineTo(a.right, yy); ctx.stroke();
        ctx.fillStyle = col; ctx.font = `600 11px ${FONT}`; ctx.textAlign = 'left';
        ctx.fillText(label, a.left + 8, yy - 5);
      }
    }
    ctx.restore();
  },
};

let registered = false;
function ensure() {
  if (registered) return;
  registered = true;
  Chart.register(bgPlugin, bandsPlugin);
  Chart.defaults.font.family = FONT;
  Chart.defaults.font.size = 12;
  Chart.defaults.color = C.muted;
  Chart.defaults.animation = false;
  Chart.defaults.maintainAspectRatio = false;
}

// min/max downsampling so long logs stay fast
function downsample(pts, max = 1400) {
  if (pts.length <= max) return pts;
  const out = [], bucket = Math.ceil(pts.length / (max / 2));
  for (let i = 0; i < pts.length; i += bucket) {
    let lo = pts[i], hi = pts[i];
    for (let j = i; j < Math.min(i + bucket, pts.length); j++) { if (pts[j].y < lo.y) lo = pts[j]; if (pts[j].y > hi.y) hi = pts[j]; }
    if (lo.x <= hi.x) out.push(lo, hi); else out.push(hi, lo);
  }
  return out;
}

const SPECS = {
  moisture: { label: 'Soil moisture', unit: '%', color: C.moist, y: { min: 0, max: 100 }, field: 'moisture_pct', zones: true, fill: false },
  light: { label: 'Light (LDR raw)', unit: 'ADC', color: C.light, y: { min: 0, max: 4095 }, field: 'light_raw' },
  tank: { label: 'Tank left (estimate)', unit: 'mL', color: C.tank, y: { min: 0 }, field: 'tank_left_ml', fill: true },
  pump: { label: 'Pump', unit: '', color: C.pump, y: { min: 0, max: 1.2 }, field: 'pump', step: true, fill: true },
};

const reduceMotion = () => !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

export class TimeChart {
  constructor(canvas, kind, opts = {}) {
    ensure();
    this.kind = kind; this.spec = SPECS[kind]; this.opts = opts;
    const s = this.spec;
    this.chart = new Chart(canvas, {
      type: 'line',
      data: { datasets: [{ label: s.label, data: [], borderColor: s.color, backgroundColor: s.fill ? hexA(s.color, 0.18) : s.color, borderWidth: 2, pointRadius: 0, tension: s.step ? 0 : 0.25, stepped: s.step ? 'after' : false, fill: !!s.fill, spanGaps: false }] },
      options: {
        parsing: false, normalized: true,
        interaction: { mode: 'nearest', axis: 'x', intersect: false },
        layout: { padding: { top: 6, right: 10, left: 2, bottom: 0 } },
        scales: {
          x: { type: 'linear', title: { display: true, text: 'Time (min)', color: C.muted }, grid: { color: C.grid }, ticks: { maxTicksLimit: 8, callback: (v) => fmtNum(v) } },
          y: {
            ...s.y, grid: { color: C.grid },
            title: { display: true, text: s.unit ? `${s.label.replace(/ \(.*/, '')} (${s.unit})` : s.label, color: C.muted },
            ticks: kind === 'pump' ? { stepSize: 1, callback: (v) => (v === 1 ? 'ON' : v === 0 ? 'OFF' : '') } : { maxTicksLimit: 6 },
          },
        },
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: 'rgba(38, 51, 43, 0.94)', titleFont: { family: FONT, weight: '600' }, bodyFont: { family: FONT }, footerFont: { family: FONT, weight: '500' },
            padding: 10, cornerRadius: 10, boxPadding: 4, usePointStyle: true, caretSize: 6, footerColor: '#cfdcc5',
            callbacks: {
              title: (it) => (it[0] ? `${fmtNum(it[0].parsed.x)} min${it[0].raw.clock ? ' - ' + it[0].raw.clock : ''}` : ''),
              label: (it) => {
                const ds = it.dataset;
                if (ds.cmp) return ` ${ds.label}: ${ds.cmp === 'pump' ? (it.parsed.y ? 'ON' : 'OFF') : fmtNum(it.parsed.y) + ' ' + ds.unit}`;
                return kind === 'pump' ? (it.parsed.y ? ' pump ON' : ' pump OFF') : ` ${s.label}: ${fmtNum(it.parsed.y)} ${s.unit}`;
              },
              footer: (it) => { const r = it[0] && it[0].raw; return r && r.state ? `${r.state.replace('_', ' ')} - pump ${r.pump ? 'ON' : 'OFF'}` : ''; },
            },
          },
          irrBands: { enabled: kind === 'moisture' || opts.periods, zones: !!s.zones, on: opts.on || 30, off: opts.off || 50, periods: [] },
        },
      },
    });
  }

  // rows: parsed rows with .t; window: seconds to show (null = all)
  update(rows, { window = null, on, off, range = this.range, compare = this.compare, quiet = false } = {}) {
    this.range = range; this.compare = compare;
    let rs = rows;
    if (window && rows.length) { const tEnd = rows[rows.length - 1].t; let i = rows.length - 1; while (i > 0 && rows[i - 1].t >= tEnd - window) i--; rs = rows.slice(i); }
    const t0 = this.opts.t0 != null ? this.opts.t0 : (rows.length ? rows[0].t : 0);
    const f = this.spec.field;
    const pts = [];
    const inR = (x) => !range || (x >= range.min - 0.5 && x <= range.max + 0.5);
    for (const r of rs) { const x = (r.t - t0) / 60; if (r[f] != null && inR(x)) pts.push({ x, y: r[f], clock: r.clock, state: r.state, pump: r.pump }); }
    this.chart.data.datasets[0].data = this.kind === 'pump' ? pts : downsample(pts);
    this.setCompare(rs, t0, inR);
    const b = this.chart.options.plugins.irrBands;
    if (on != null) { b.on = on; b.off = off; }
    if (b.enabled) b.periods = pumpPeriods(rs).map((p) => ({ start: (p.start - t0) / 60, end: (p.end - t0) / 60 }));
    const x = this.chart.options.scales.x;
    if (range) { x.min = range.min; x.max = Math.max(range.max, range.min + 0.05); }
    else if (pts.length) { x.min = pts[0].x; x.max = Math.max(pts[pts.length - 1].x, pts[0].x + 1); } else { x.min = 0; x.max = 1; }
    if (this.kind === 'tank') this.chart.options.scales.y.max = this.opts.tankMax || undefined;
    // animate only on first draw, a new data set, a settings / range / comparison change - not on every live point
    const key = `${window}|${b.on}|${b.off}|${this.opts.tankMax || ''}|${range ? range.min.toFixed(2) + '-' + range.max.toFixed(2) : ''}|${compare || ''}`;
    const fresh = pts.length && (!this.drawn || key !== this.key || rows[0] !== this.first || rows.length < this.n);
    this.key = key; this.first = rows[0]; this.n = rows.length;
    if (fresh && !quiet && !reduceMotion()) { this.drawn = true; this.chart.options.animation = { duration: 280, easing: 'easeOutCubic' }; this.chart.update(); this.chart.options.animation = false; }
    else { if (pts.length) this.drawn = true; this.chart.update('none'); }
    return pts.length;
  }

  // second reading overlaid on the moisture graph (right axis)
  setCompare(rs, t0, inR) {
    const cmp = this.kind === 'moisture' ? this.compare : null;
    const ch = this.chart, sets = ch.data.datasets, y2 = ch.options.scales.y2;
    const b = ch.options.plugins.irrBands;
    if (this.compare !== undefined && this.kind === 'moisture') b.showPeriods = cmp === 'pump';
    if (!cmp || cmp === 'none') { if (sets.length > 1) sets.length = 1; if (y2) y2.display = false; return; }
    const S = { pump: { label: 'Pump', unit: '', field: 'pump', color: C.pump, max: 1.2 }, light: { label: 'Light (LDR raw)', unit: 'ADC', field: 'light_raw', color: C.light, max: 4095 }, tank: { label: 'Tank (estimate)', unit: 'mL', field: 'tank_left_ml', color: C.tank, max: this.opts.tankMax } }[cmp];
    const pts = [];
    for (const r of rs) { const x = (r.t - t0) / 60; if (r[S.field] != null && inR(x)) pts.push({ x, y: r[S.field], clock: r.clock, state: r.state, pump: r.pump }); }
    const ds = { label: S.label, cmp, unit: S.unit, data: cmp === 'pump' ? pts : downsample(pts), yAxisID: 'y2', borderColor: S.color, backgroundColor: hexA(S.color, 0.12), borderWidth: 1.6, pointRadius: 0, stepped: cmp === 'pump' ? 'after' : false, tension: cmp === 'pump' ? 0 : 0.2, fill: cmp === 'pump', borderDash: cmp === 'pump' ? [] : [5, 4] };
    sets[1] = ds;
    ch.options.scales.y2 = { position: 'right', display: true, min: 0, max: S.max, grid: { display: false },
      title: { display: true, text: S.unit ? `${S.label.replace(/ \(.*/, '')} (${S.unit})` : S.label, color: C.muted },
      ticks: cmp === 'pump' ? { stepSize: 1, callback: (v) => (v === 1 ? 'ON' : v === 0 ? 'OFF' : '') } : { maxTicksLimit: 5 } };
  }

  toPNG() { return this.chart.toBase64Image('image/png', 1); }
  resize() { this.chart.resize(); }
  destroy() { this.chart.destroy(); }
}

function hexA(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}
function fmtNum(v) { return Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1).replace(/\.0$/, '') : v.toFixed(2).replace(/0$/, '').replace(/\.0$/, ''); }

// small overview strip for the History time-range selector
export function overviewChart(canvas) {
  ensure();
  return new Chart(canvas, {
    type: 'line',
    data: { datasets: [{ data: [], borderColor: C.moist, backgroundColor: hexA(C.moist, 0.14), borderWidth: 1.4, pointRadius: 0, fill: true, tension: 0.2 }] },
    options: { parsing: false, normalized: true, events: [], layout: { padding: 0 }, scales: { x: { type: 'linear', display: false }, y: { display: false, min: 0, max: 100 } }, plugins: { legend: { display: false }, tooltip: { enabled: false }, irrBands: { enabled: true, zones: false, periods: [] } } },
  });
}

export function downloadDataUrl(name, url) {
  const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
}
