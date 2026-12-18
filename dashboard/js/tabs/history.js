// HISTORY & EXPORT tab: load a saved log, graphs + summary, export PNG / CSV.
import { parseLog, summarize, downloadText } from '../csv.js';
import { TimeChart, downloadDataUrl, overviewChart } from '../charts.js';
import { pumpPeriods } from '../csv.js';
import { FW } from '../firmware.js';

export function initHistory(app) {
  const $ = (id) => document.getElementById(id);
  let charts = null, current = null, overview = null, dragging = false, dur = 1, range = null, compare = 'pump';

  async function load(text, name) {
    const log = parseLog(text);
    if (!log.rows.length) { alert(`${name}: no CSV data rows found (expected the header ${'time_s,raw_adc,...'})`); return; }
    current = { name, ...log, sum: summarize(log.rows, log.hashes) };
    $('histEmpty').hidden = true; $('histBody').hidden = false;
    $('histName').textContent = `${name} - summary`;
    if (!charts) {
      charts = {
        moisture: new TimeChart($('histMoist'), 'moisture'),
        pump: new TimeChart($('histPump'), 'pump'),
        light: new TimeChart($('histLight'), 'light'),
        tank: new TimeChart($('histTank'), 'tank', { periods: true }),
      };
    }
    const size = (() => { for (const h of log.hashes) { const m = /tank_size=([\d.]+)|tank size = ([\d.]+)/.exec(h.line); if (m) return +(m[1] || m[2]); } return FW.tankMl; })();
    charts.tank.opts.tankMax = Math.max(size, ...log.rows.map((r) => r.tank_left_ml || 0));
    range = null;
    drawOverview(log.rows);
    redraw();
    $('histTankEmpty').hidden = log.rows.some((r) => r.tank_left_ml != null);
    renderSummary(current.sum);
  }

  // ---------------------------------------------------------------- time range (logs have no dates: minutes from the start)
  function drawOverview(rows) {
    if (!overview) overview = overviewChart($('histOverview'));
    const t0 = rows[0].t;
    dur = Math.max(0.05, (rows[rows.length - 1].t - t0) / 60);
    const pts = rows.map((r) => ({ x: (r.t - t0) / 60, y: r.moisture_pct }));
    overview.data.datasets[0].data = pts.length > 1500 ? pts.filter((_, i) => i % Math.ceil(pts.length / 1500) === 0) : pts;
    overview.options.scales.x.min = 0; overview.options.scales.x.max = dur;
    overview.options.plugins.irrBands.periods = pumpPeriods(rows).map((p) => ({ start: (p.start - t0) / 60, end: (p.end - t0) / 60 }));
    overview.update('none');
  }
  function redraw() {
    if (!current) return;
    for (const [k, c] of Object.entries(charts)) c.update(current.rows, { range, compare: k === 'moisture' ? compare : undefined, quiet: dragging });
    const win = $('histWin');
    const a = range ? range.min / dur : 0, b = range ? range.max / dur : 1;
    win.style.left = `${a * 100}%`; win.style.width = `${Math.max(0.5, (b - a) * 100)}%`;
    $('histRangeInfo').textContent = range ? `${range.min.toFixed(1)} - ${range.max.toFixed(1)} min of ${dur.toFixed(1)} min` : `whole log (${dur.toFixed(1)} min)`;
    legend();
  }
  function legend() {
    const ext = { pump: '<span><i class="box" style="background:#3c8dbc"></i>pump ON</span>', light: '<span><i class="dash" style="color:#b8862f"></i>light (right axis)</span>', tank: '<span><i class="dash" style="color:#3c8dbc"></i>tank (right axis)</span>', none: '' }[compare];
    $('histLegend').innerHTML = `<span><i style="background:#3f6b4c"></i>moisture</span>${ext}<span><i class="dash" style="color:#c2673f"></i>${FW.on} / ${FW.off} %</span>`;
  }
  // drag on the strip: new window; drag the window: move; drag an edge: resize; double-click: whole log
  (() => {
    const box = $('histBrush'), win = $('histWin');
    let drag = null;
    const minAt = (e) => { const b = box.getBoundingClientRect(); return Math.min(dur, Math.max(0, (e.clientX - b.left) / b.width * dur)); };
    box.addEventListener('pointerdown', (e) => {
      if (!current) return;
      const m = minAt(e), r = range || { min: 0, max: dur };
      const mode = e.target.classList.contains('l') ? 'l' : e.target.classList.contains('r') ? 'r' : e.target === win ? 'move' : 'new';
      drag = { mode, m0: m, r0: { ...r } };
      box.setPointerCapture(e.pointerId); e.preventDefault(); dragging = true;
    });
    box.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const m = minAt(e), d = drag, minW = Math.max(0.05, dur / 200);
      let { min, max } = d.r0;
      if (d.mode === 'new') { min = Math.min(d.m0, m); max = Math.max(d.m0, m); if (max - min < minW) return; }
      else if (d.mode === 'move') { const w = max - min; min = Math.min(Math.max(0, min + m - d.m0), dur - w); max = min + w; }
      else if (d.mode === 'l') min = Math.min(m, max - minW);
      else max = Math.max(m, min + minW);
      range = (min <= 0.001 && max >= dur - 0.001) ? null : { min, max };
      redrawSoon();
    });
    const end = () => { if (drag) { drag = null; dragging = false; redraw(); } };
    box.addEventListener('pointerup', end); box.addEventListener('pointercancel', end);
    box.addEventListener('dblclick', () => { range = null; redraw(); });
    let due = 0;
    const redrawSoon = () => { if (!due) due = requestAnimationFrame(() => { due = 0; redraw(); }); };
  })();
  $('histZoomReset').onclick = () => { range = null; redraw(); };
  $('histCompare').onchange = (e) => { compare = e.target.value; redraw(); };

  function renderSummary(s) {
    const item = (label, val, unit, sub, tone, ic) => `
      <div class="stat"><span class="badge-circle ${tone}">${app.icon(ic, 18)}</span><span class="lbl">${label}</span>
      <span class="val">${val}${unit ? `<span class="u">${unit}</span>` : ''}</span><span class="sub">${sub || '&nbsp;'}</span></div>`;
    $('histSummary').innerHTML = [
      item('Waterings', s.waterings, '', 'pump OFF -> ON', 'water', 'droplets'),
      item('Total pump ON', s.onTimeS.toFixed(1), 's', s.onMethod.startsWith('firmware') ? 'from PUMP OFF lines' : 'from CSV rows', 'water', 'timer'),
      item('Water used', s.water == null ? '--' : s.water.toFixed(1), s.water == null ? '' : 'mL', 'estimate: flow x time', 'water', 'cloud-rain'),
      item('Moisture min', s.moistMin.toFixed(1), '%', '', 'leaf', 'arrow-down'),
      item('Moisture max', s.moistMax.toFixed(1), '%', '', 'leaf', 'arrow-up'),
      item('Moisture avg', s.moistAvg.toFixed(1), '%', `${s.rows} rows`, 'leaf', 'gauge'),
      item('Duration', (s.durationS / 60).toFixed(1), 'min', `${s.clockStart} - ${s.clockEnd}`, 'teal', 'clock'),
      item('Tank left', s.tankEnd == null ? '--' : s.tankEnd.toFixed(0), s.tankEnd == null ? '' : 'mL', s.tankStart == null ? 'no tank data' : `started at ${s.tankStart.toFixed(0)} mL`, 'slate', 'glass-water'),
    ].join('');
    $('histNote').textContent = `Water volumes are estimates (${s.waterMethod}). Pump ON time: ${s.onMethod}.${current.restarts ? ` The board restarted ${current.restarts} time(s) in this log; time continues across restarts.` : ''}`;
  }

  $('histSample').onclick = async () => load(await (await fetch('assets/logs/test_log.csv')).text(), 'test_log.csv');
  $('histFile').onchange = async (e) => { const f = e.target.files[0]; if (f) await load(await f.text(), f.name); e.target.value = ''; };
  $('histFromLive').onclick = () => {
    if (!app.liveChannel.raw.length) { alert('The Live tab has no recorded data yet. Connect the board or replay a log first.'); return; }
    load(app.liveChannel.logText(), app.liveChannel.kind === 'replay' ? 'replayed session' : 'live session');
  };
  document.querySelectorAll('[data-png]').forEach((b) => {
    b.onclick = () => { if (charts) downloadDataUrl(`${base()}_${b.dataset.png}.png`, charts[b.dataset.png].toPNG()); };
  });
  $('histSumCsv').onclick = () => {
    if (!current) return;
    const s = current.sum;
    const rows = [
      ['item', 'value', 'unit', 'note'],
      ['log file', current.name, '', ''],
      ['data rows', s.rows, '', ''],
      ['duration', (s.durationS / 60).toFixed(2), 'min', `${s.clockStart} to ${s.clockEnd}`],
      ['waterings', s.waterings, '', 'pump OFF->ON transitions'],
      ['total pump ON time', s.onTimeS.toFixed(2), 's', s.onMethod],
      ['estimated water used', s.water == null ? '' : s.water.toFixed(1), 'mL', `ESTIMATE - ${s.waterMethod}`],
      ['moisture min', s.moistMin.toFixed(1), '%', ''],
      ['moisture max', s.moistMax.toFixed(1), '%', ''],
      ['moisture average', s.moistAvg.toFixed(1), '%', ''],
      ['moisture start', s.moistStart.toFixed(1), '%', ''],
      ['moisture end', s.moistEnd.toFixed(1), '%', ''],
      ['tank left start', s.tankStart == null ? '' : s.tankStart.toFixed(1), 'mL', 'estimate'],
      ['tank left end', s.tankEnd == null ? '' : s.tankEnd.toFixed(1), 'mL', 'estimate'],
      ['rows in BLOCKED_TIME', s.blockedRows, '', '12:00-14:00 window'],
    ];
    downloadText(`${base()}_summary.csv`, rows.map((r) => r.map((v) => (/[,"]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v)).join(',')).join('\n') + '\n');
  };
  const base = () => (current ? current.name.replace(/\.[^.]+$/, '').replace(/[^\w-]+/g, '_') : 'log');

  return { show() { if (charts) Object.values(charts).forEach((c) => c.resize()); if (overview) overview.resize(); }, load, setRange(r) { range = r; redraw(); }, setCompare(c) { compare = c; $('histCompare').value = c; redraw(); } };
}
