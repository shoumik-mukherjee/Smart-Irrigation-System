// Browser smoke test with the installed Chrome (headless) over the DevTools protocol.
//   node tests/smoke.mjs [--report-assets <dir>]
// Serves dashboard/ with python http.server, loads every tab at 1366x768 and 1920x1080,
// collects console errors, takes screenshots, runs the simulator at 600x, replays
// test_log.csv through Live and loads it in History.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { parseLog, summarize } from '../js/csv.js';
import { LAYOUT_JS } from './layout_check.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const shots = join(here, 'screens');
const reportIdx = process.argv.indexOf('--report-assets');
const reportDir = reportIdx > 0 ? resolve(process.argv[reportIdx + 1]) : null;
const compareDir = reportDir ? join(reportDir, 'compare') : null;
const PORT = 8765, DBG = 9333;
const CHROME = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' - ' + detail : ''}`); };

mkdirSync(shots, { recursive: true });
if (reportDir) mkdirSync(reportDir, { recursive: true });

// ------------------------------------------------ server + chrome
const server = spawn('python', ['-m', 'http.server', String(PORT), '--bind', '127.0.0.1'], { cwd: root, stdio: 'ignore' });
const profile = join(tmpdir(), `irrig-chrome-${Date.now()}`);
const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${DBG}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
  '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--hide-scrollbars', '--window-size=1920,1080', 'about:blank',
], { stdio: 'ignore' });

async function cdpConnect() {
  try { await fetch(`http://127.0.0.1:${DBG}/json/version`); throw new Error(`port ${DBG} is already in use by another Chrome - close it first`); } catch (e) { if (e.message.startsWith('port')) throw e; }
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(`http://127.0.0.1:${DBG}/json/list`); const l = await r.json(); const p = l.find((t) => t.type === 'page'); if (p) return p.webSocketDebuggerUrl; } catch { /* starting */ }
    await sleep(200);
  }
  throw new Error('Chrome did not start');
}
const ws = new WebSocket(await cdpConnect());
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let id = 0; const pending = new Map(); const consoleErrors = [];
ws.addEventListener('message', (m) => {
  const msg = JSON.parse(m.data);
  if (msg.id && pending.has(msg.id)) { const { res, rej } = pending.get(msg.id); pending.delete(msg.id); msg.error ? rej(new Error(msg.error.message)) : res(msg.result); }
  if (msg.method === 'Page.javascriptDialogOpening') { consoleErrors.push(`dialog: ${msg.params.message}`); send('Page.handleJavaScriptDialog', { accept: true }); }
  if (msg.method === 'Runtime.exceptionThrown') consoleErrors.push(`exception: ${msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text}`);
  if (msg.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(msg.params.type)) consoleErrors.push(`console.${msg.params.type}: ${msg.params.args.map((a) => a.value ?? a.description).join(' ')}`);
  if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') consoleErrors.push(`log: ${msg.params.entry.text} ${msg.params.entry.url || ''}`);
});
const send = (method, params = {}) => new Promise((res, rej) => {
  const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params }));
  setTimeout(() => { if (pending.has(i)) { pending.delete(i); rej(new Error(`timeout: ${method} ${(params.expression || '').slice(0, 60)}`)); } }, 60000);
});
const evaluate = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
};
const shot = async (file, clipSel) => {
  let params = { format: 'png' };
  if (clipSel) {
    const b = await evaluate(`(() => { const e = document.querySelector(${JSON.stringify(clipSel)}); e.scrollIntoView({block:'start'}); const r = e.getBoundingClientRect(); return {x:r.x+scrollX, y:r.y+scrollY, w:r.width, h:r.height}; })()`);
    await sleep(400);
    params = { format: 'png', captureBeyondViewport: true, clip: { x: b.x - 8, y: b.y - 8, width: b.w + 22, height: b.h + 22, scale: 1 } };
  }
  const { data } = await send('Page.captureScreenshot', params);
  writeFileSync(file, Buffer.from(data, 'base64'));
};

const setSize = (w, h) => send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });

try {
  await send('Runtime.enable'); await send('Log.enable'); await send('Page.enable');
  await setSize(1920, 1080);
  for (let i = 0; i < 50; i++) { try { if ((await fetch(`http://127.0.0.1:${PORT}/index.html`)).ok) break; } catch { /* starting */ } await sleep(200); }
  await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/index.html#simulate` });
  for (let i = 0; i < 80 && !(await evaluate('!!window.__app').catch(() => false)); i++) await sleep(250);   // wait for the app to boot
  await sleep(800);
  await evaluate('document.fonts.ready.then(() => true)');
  check('page loads, app object exists', await evaluate('!!window.__app'));
  check('offline: no external URLs requested', await evaluate(`performance.getEntriesByType('resource').every(e => e.name.startsWith('http://127.0.0.1:${PORT}/'))`),
    await evaluate(`performance.getEntriesByType('resource').filter(e => !e.name.startsWith('http://127.0.0.1:${PORT}/')).map(e => e.name).join(', ') || 'all local'`));
  check('fonts loaded (Fraunces + Figtree)', await evaluate(`document.fonts.check('600 16px Fraunces') && document.fonts.check('400 16px Figtree')`));
  check('WebGL renderer created', await evaluate('!!__app.twin.renderer && !!__app.twin.renderer.getContext()'));

  // ---------------- simulator at 600x for 12 s: check rules on everything it printed
  await evaluate(`(() => { const a = __app; a.simLines = []; a.simChannel.on('hash', h => a.simLines.push({l: h.line, clock: a.sim.clockSec()})); a.sim.setClock(11*3600+30*60); a.sim.setMoisture(29); a.tabs.simulate.setSpeed(600); a.tabs.simulate.setRunning(true); a.show('settings'); return true; })()`);   // 3D view unmounted: this checks the logic, not rendering speed
  await sleep(12000);
  const simRes = await evaluate(`(() => {
    const a = __app, L = a.simLines, rows = a.simChannel.rows;
    const ons = L.filter(x => x.l.startsWith('# PUMP ON (auto)')), offs = L.filter(x => x.l.startsWith('# PUMP OFF'));
    const badOn = ons.filter(x => +/moisture ([\\d.]+)%/.exec(x.l)[1] >= 30.05 || (x.clock >= 43200 && x.clock < 50400));
    const badOff = offs.filter(x => +/after (\\d+) ms/.exec(x.l)[1] > 3000);
    return { simHours: (rows[rows.length-1].t - rows[0].t)/3600, ons: ons.length, offs: offs.length, badOn: badOn.length, badOff: badOff.length,
      soak: rows.some(r => r.state === 'SOAKING'), blocked: rows.some(r => r.state === 'BLOCKED_TIME') };
  })()`);
  check('simulator ran at 600x', simRes.simHours > 1.5, `${simRes.simHours.toFixed(1)} simulated hours in 12 s`);
  check('sim: auto watering only below 30 % and never 12:00-14:00', simRes.ons > 0 && simRes.badOn === 0, `${simRes.ons} waterings, ${simRes.badOn} violations`);
  check('sim: every run stopped at <= 3000 ms', simRes.badOff === 0, `${simRes.offs} stops checked`);
  check('sim: SOAKING state reached after watering', simRes.soak);
  check('sim: BLOCKED_TIME state reached at 12:00', simRes.blocked);

  // reserve check in the browser simulator
  const reserve = await evaluate(`(() => { const s = __app.sim; __app.tabs.simulate.setRunning(false); s.setClock(9*3600); s.command('A'); s.tankLeft = 105; s.setMoisture(10); s.advance(70000); s.advance(70000);
    const lines = __app.simChannel.hashes.slice(-12).map(h => h.line); return { state: s.state, left: s.tankLeft, stop: lines.some(l => l.includes('tank reserve reached')) }; })()`);
  check('sim: stops at the 10 % tank reserve, then TANK_LOW', reserve.stop && reserve.state === 'TANK_LOW', `tank_left ${reserve.left.toFixed(1)} mL, state ${reserve.state}`);

  // ---------------- motion layer (normal motion), then reduced motion for stable layout checks + screenshots
  check('motion: cards and graphs set up for scroll reveal', await evaluate(`document.querySelectorAll('.will-reveal').length > 10`));
  const headIs = async (want) => { for (let i = 0; i < 40; i++) { if ((await evaluate(`document.querySelector('.app-head').classList.contains('compact')`)) === want) return true; await sleep(100); } return false; };
  await evaluate(`__app.show('how'); window.scrollTo(0, 400); true`);
  const compact = await headIs(true);
  await evaluate(`window.scrollTo(0, 0); true`);
  check('motion: header shrinks on scroll and returns at the top', compact && (await headIs(false)));
  check('motion: only transform/opacity are animated in the CSS (plus SVG flow dashes)', await evaluate(`(() => { const bad = []; for (const sh of document.styleSheets) { let rules; try { rules = sh.cssRules; } catch { continue; } const walk = (rs) => { for (const r of rs) { if (r.cssRules) walk(r.cssRules); if (r.type === 7) for (const k of r.cssRules) for (const p of k.style) if (!['opacity', 'transform'].includes(p) && !(r.name.startsWith('fc-') && p === 'stroke-dashoffset')) bad.push(r.name + ':' + p); if (r.style && r.style.transitionProperty) for (const p of r.style.transitionProperty.split(',')) if (!['opacity', 'transform', 'none', ''].includes(p.trim())) bad.push(r.selectorText + ':' + p.trim()); } }; walk(rules); } return bad.length === 0 || bad; })()`) === true);
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  check('motion: prefers-reduced-motion shows everything with no animation', await evaluate(`(() => { const e = document.querySelector('.will-reveal:not(.revealed)') || document.querySelector('.will-reveal'); return getComputedStyle(e).opacity === '1' && getComputedStyle(document.querySelector('.tab:not([hidden])')).animationName === 'none'; })()`));

  check('motion: flowchart particles paused under reduced motion', await evaluate(`(async () => { __app.show('how'); await new Promise(r => setTimeout(r, 400)); return document.querySelector('svg.fc').animationsPaused(); })()`));

  // ---------------- navigation: sliding tab indicator + connection pill labels
  const ind = await evaluate(`(() => { __app.show('history'); const b = document.querySelector('.tabs button[aria-selected="true"]'), i = document.querySelector('.tab-ind'); const bb = b.getBoundingClientRect(), ib = i.getBoundingClientRect(); return { ok: Math.abs(bb.left - ib.left) < 2 && Math.abs(bb.width - ib.width) < 2, has: document.querySelector('.tabs').classList.contains('has-ind') }; })()`);
  check('navigation: indicator sits under the selected tab', ind.ok && ind.has);
  const pill = await evaluate(`(() => { __app.show('simulate'); const p = document.getElementById('connPill'); const a = p.dataset.state + ' / ' + p.textContent.trim(); __app.show('live'); const b = p.dataset.state + ' / ' + p.textContent.trim(); return [a, b]; })()`);
  check('connection pill: SIMULATION on Simulate, not connected on Live', pill[0].startsWith('sim') && /Simulation/.test(pill[0]) && pill[1].startsWith('off'), pill.join(' | '));

  // ---------------- How it works: flowchart follows the simulator state
  const fc = async (setup) => evaluate(`(async () => { const a = __app, s = a.sim; a.tabs.simulate.setRunning(false); ${setup}; s.advance(1500); a.show('how'); await new Promise(r => setTimeout(r, 600));
    const act = document.querySelector('svg.fc .fc-node.active'); return { active: act && act.dataset.node, state: a.simChannel.latest.state, pump: a.simChannel.latest.pump, edges: [...document.querySelectorAll('svg.fc .fc-edge.on')].map(e => e.dataset.edge).join(','), src: document.getElementById('fcSrc').textContent.trim() }; })()`);
  let f = await fc(`s.reset({ moisture: 45, clockSec: 9*3600, lightPct: 60 }); s.command('A')`);
  check('flowchart: IDLE path lit (soil not below 30 %)', f.active === 'idle' && f.edges.includes('e_s_no') && f.src.includes('SIMULATION'), JSON.stringify(f));
  f = await fc(`s.reset({ moisture: 20, clockSec: 9*3600, lightPct: 60 })`);
  check('flowchart: dry soil -> MOSFET ON -> pump waters', f.active === 'pump' && f.pump === 1 && f.edges.includes('e_s_yes') && f.edges.includes('e_mos'), JSON.stringify(f));
  f = await fc(`s.reset({ moisture: 20, clockSec: 12*3600+600, lightPct: 60 })`);
  check('flowchart: 12:00-14:00 -> BLOCKED_TIME branch', f.active === 'blocked' && f.state === 'BLOCKED_TIME' && f.edges.includes('e_b_yes'), JSON.stringify(f));
  f = await fc(`s.reset({ moisture: 45, clockSec: 9*3600, lightPct: 60 }); s.command('M,OFF')`);
  check('flowchart: M,OFF -> hold branch', f.active === 'hold' && f.edges.includes('e_m_off'), JSON.stringify(f));
  await evaluate(`__app.sim.command('A'); true`);

  // ---------------- presentation mode (P to open, Esc to close)
  await evaluate(`__app.show('simulate'); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', bubbles: true })); true`);
  await sleep(1200);
  const pres = await evaluate(`(() => { const p = document.getElementById('present'); return { open: !p.hidden, canvas: !!document.querySelector('#presentTwin canvas'), cards: [...document.querySelectorAll('#presentCards .stat')].filter(c => getComputedStyle(c).display !== 'none').length, state: document.getElementById('presentState').textContent, src: document.getElementById('presentSrc').textContent }; })()`);
  check('presentation mode: P opens full-screen twin with key cards and state', pres.open && pres.canvas && pres.cards === 4 && pres.state.length > 2 && pres.src.startsWith('SIMULATION'), JSON.stringify(pres));
  for (const [w, h] of [[1366, 768], [1920, 1080]]) {
    await setSize(w, h); await sleep(900);
    await shot(join(shots, `${w}x${h}_presentation.png`));
    const layout = await evaluate(LAYOUT_JS);
    check(`${w}x${h} presentation: no overlapping or clipped text`, layout.length === 0, layout.length ? layout.slice(0, 6).join(' | ') : 'clean');
  }
  await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true`);
  await sleep(500);
  check('presentation mode: Esc closes it and the twin returns to the tab', await evaluate(`document.getElementById('present').hidden && !!document.querySelector('#simTwin canvas') && !__app.presenting`));
  await setSize(1920, 1080);

  // ---------------- screenshots of each tab at both sizes
  await evaluate(`(() => { const a = __app; a.simChannel.clear(); a.sim.reset({ moisture: 42, clockSec: 10*3600+5*60, lightPct: 75 }); a.tabs.simulate.setSpeed(30); a.tabs.simulate.setRunning(true); return true; })()`);
  await sleep(5000);
  for (const [w, h] of [[1366, 768], [1920, 1080]]) {
    await setSize(w, h);
    for (const tab of ['simulate', 'live', 'history', 'settings', 'events', 'how']) {
      await evaluate(`__app.show('${tab}'); window.scrollTo(0,0); true`);
      await sleep(tab === 'simulate' || tab === 'live' ? 1500 : 700);
      await evaluate(`document.querySelectorAll('.will-reveal').forEach(e => e.classList.add('revealed')); true`);
      await sleep(500);   // let reveal / tab / tween animations finish before the screenshot
      await shot(join(shots, `${w}x${h}_${tab}.png`));
      const overflow = await evaluate('document.documentElement.scrollWidth > window.innerWidth + 1');
      check(`${w}x${h} ${tab}: no horizontal overflow`, !overflow);
      const layout = await evaluate(LAYOUT_JS);
      check(`${w}x${h} ${tab}: no overlapping, clipped or crossed text`, layout.length === 0, layout.length ? `${layout.length}: ${layout.slice(0, 8).join(' | ')}` : 'clean');
    }
  }

  // ---------------- replay test_log.csv through Live
  await setSize(1920, 1080);
  await evaluate(`document.getElementById('evClear').click(); __app.show('live'); __app.tabs.live.startReplaySample(60).then(() => true)`);
  await sleep(6500);
  const expect = parseLog(readFileSync(join(root, 'assets/logs/test_log.csv'), 'utf8'));
  await evaluate(`(() => { if (__app.replay.playing || __app.replay.i < __app.replay.lines.length) __app.replay.finishNow(); return true; })()`);
  await sleep(800);
  const rep = await evaluate(`(() => { const c = __app.liveChannel; const ev = __app.tabs.events.events.filter(e => e.source === 'REPLAY');
    return { rows: c.rows.length, kind: c.kind, last: c.latest, badge: document.getElementById('liveBadge').textContent.trim(),
      pumpEvents: ev.filter(e => e.title === 'Watering started').length, starts: ev.filter(e => e.title === 'Watering started').map(e => e.id + '@' + e.t + ' ' + e.clock + ' ' + e.detail.slice(0, 18)).join('; '), blockEv: ev.filter(e => e.type === 'block').length,
      card: document.querySelector('#liveCards [data-card="moist"] .val').textContent, raw: c.raw.length }; })()`);
  check('replay: every CSV row of test_log.csv went through Live', rep.rows === expect.rows.length, `${rep.rows} / ${expect.rows.length} rows`);
  check('replay: clearly labelled REPLAY', rep.kind === 'replay' && rep.badge.includes('REPLAY'), rep.badge);
  check('replay: cards show the last row', rep.card.startsWith(expect.rows[expect.rows.length - 1].moisture_pct.toFixed(1)), rep.card);
  check('replay: events detected (4 waterings, 12-2 pm block)', rep.pumpEvents === 4 && rep.blockEv >= 1, `${rep.pumpEvents} watering starts, ${rep.blockEv} block events [${rep.starts}]`);
  const dl = await evaluate('__app.liveChannel.logText()');
  const dlParsed = parseLog(dl);
  check('"Download log" text has the firmware header and the same rows', dl.split('\n')[0] === 'time_s,raw_adc,moisture_pct,pump,state,mode,clock,light_raw,water_round_ml,water_total_ml,tank_left_ml' && dlParsed.rows.length === expect.rows.length);
  writeFileSync(join(here, 'replay_download_check.csv'), dl);

  // ---------------- history with test_log.csv
  await evaluate(`__app.show('history'); true`);
  await evaluate(`fetch('assets/logs/test_log.csv').then(r => r.text()).then(t => __app.tabs.history.load(t, 'test_log.csv')).then(() => true)`);
  await sleep(800);
  const sum = summarize(expect.rows, expect.hashes);
  const hist = await evaluate(`[...document.querySelectorAll('#histSummary .stat')].map(s => s.querySelector('.lbl').textContent + '=' + s.querySelector('.val').textContent)`);
  check('history: summary matches the log (waterings, ON time, water)', hist.includes(`Waterings=${sum.waterings}`) && hist.some((x) => x.startsWith(`Total pump ON=${sum.onTimeS.toFixed(1)}`)), hist.join(' | '));
  const zoom = await evaluate(`(async () => { const h = __app.tabs.history; h.setRange({ min: 2, max: 6 }); h.setCompare('light'); await new Promise(r => setTimeout(r, 400)); const c = Chart.getChart('histMoist'); const out = { min: c.scales.x.min, max: c.scales.x.max, sets: c.data.datasets.length, y2: !!c.scales.y2, info: document.getElementById('histRangeInfo').textContent };
    h.setCompare('pump'); h.setRange(null); return out; })()`);
  check('history: time-range selector zooms every graph; light overlaid on moisture', zoom.min === 2 && zoom.max === 6 && zoom.sets === 2 && zoom.y2, JSON.stringify(zoom));
  const png = await evaluate(`document.getElementById('histMoist') && Chart.getChart('histMoist').toBase64Image().length`);
  check('history: graph exports as PNG', png > 5000, `${png} bytes (base64)`);

  check('no console errors or warnings', consoleErrors.length === 0, consoleErrors.slice(0, 6).join(' || '));

  // ---------------- screenshots for the report (1920x1080)
  if (reportDir) {
    await setSize(1920, 1080);
    // clean state for the report: no replay pill, no toasts, full-quality 3D, events from this run only
    await evaluate(`(() => { const a = __app; a.replay.stop(); document.querySelector('.conn-bar .seg-btn[data-src="usb"]').click(); a.twin.setQualityMode('high');
      const st = document.createElement('style'); st.textContent = '.toasts{display:none!important}'; document.head.appendChild(st);
      document.getElementById('evClear').click(); return true; })()`);
    await sleep(600);
    const prepSim = async (moist, pumpWanted) => {
      await evaluate(`(() => { const a = __app; a.show('simulate'); window.scrollTo(0,0); a.simChannel.clear(); a.sim.reset({ moisture: ${moist}, clockSec: 10*3600+30*60, lightPct: 80 }); a.tabs.simulate.setSpeed(1); a.tabs.simulate.setRunning(true); a.twin.resetView(); return true; })()`);
      await sleep(pumpWanted ? 1300 : 2500);
    };
    await prepSim(44, false);
    await shot(join(reportDir, 'dashboard_simulate_pump_off.png'));
    await prepSim(24, true);
    // freeze simulated time the moment the pump turns ON (checked in the page, every animation frame)
    await evaluate(`new Promise((res) => { const t0 = performance.now(); const f = () => { if (__app.sim.pumpOn() && __app.simChannel.latest && __app.simChannel.latest.pump === 1) { __app.tabs.simulate.setRunning(false); res(true); } else if (performance.now() - t0 > 15000) res(false); else requestAnimationFrame(f); }; f(); })`);
    await sleep(8000);   // the 3D view keeps running: water fills the pipe and falls into the pot (about 1 frame/s here)
    const fps = await evaluate(`(async () => { const t = __app.twin; t.fps.frames = 0; t.fps.time = 0; await new Promise(r => setTimeout(r, 4500)); return { fps: t.fpsLast, stream: t.vis.stream, quality: t.quality }; })()`);
    console.log(`fps during water flow (software WebGL in this test): ${fps.fps.toFixed(1)} at quality ${fps.quality}, stream ${fps.stream.toFixed(2)}`);
    writeFileSync(join(here, 'fps_headless.json'), JSON.stringify(fps));
    const on = await evaluate(`__app.sim.pumpOn() && document.querySelector('#simCards [data-card="pump"] .val').textContent === 'ON' ? 1 : 0`);
    await shot(join(reportDir, 'dashboard_simulate_pump_on.png'));
    check('report shot: simulate with pump ON', on === 1);
    await evaluate(`__app.tabs.simulate.setRunning(false); true`);
    // live replay paused in the middle of a watering
    // pause the replay on the first pump-ON row after row 100 (hook runs inside the page, row by row)
    await evaluate(`(async () => { const a = __app; a.show('live'); window.scrollTo(0,0); const off = a.liveChannel.on('row', (r) => { if (r.pump === 1 && a.liveChannel.rows.length > 100) { a.replay.pause(); off(); } }); await a.tabs.live.startReplaySample(20); return true; })()`);
    for (let i = 0; i < 400 && (await evaluate('__app.replay.playing')); i++) await sleep(50);
    await sleep(6000);   // let the 3D water reach the pot (software rendering in the test is about 1 frame per second)
    await shot(join(reportDir, 'dashboard_live_replay.png'));
    check('report shot: live replay paused during a watering', await evaluate('!__app.replay.playing && __app.liveChannel.latest.pump === 1 && __app.liveChannel.rows.length > 100'));
    await evaluate('__app.replay.finishNow(); true');
    await evaluate(`__app.show('history'); window.scrollTo(0,0); true`); await sleep(800);
    await shot(join(reportDir, 'dashboard_history.png'));
    await evaluate(`__app.show('events'); window.scrollTo(0,0); true`); await sleep(900);
    await shot(join(reportDir, 'dashboard_events.png'));
    await evaluate(`__app.show('how'); window.scrollTo(0,0); document.querySelector('.app-head').style.position = 'static'; true`); await sleep(800);
    await shot(join(reportDir, 'dashboard_how_block_diagram.png'), '#howBlock');
    await shot(join(reportDir, 'dashboard_how_hysteresis.png'), '#howHyst');
    if (compareDir) await shot(join(compareDir, 'after_how_flowchart.png'), '#howFlow');
    await evaluate(`window.scrollTo(0,0); document.querySelector('.app-head').style.position = ''; true`);
    console.log(`report screenshots saved to ${reportDir}`);
  }
} catch (e) {
  check('test script ran to the end', false, e.message);
} finally {
  ws.close();
  for (const pr of [chrome, server]) { try { spawn('taskkill', ['/T', '/F', '/PID', String(pr.pid)], { stdio: 'ignore' }); } catch { pr.kill(); } }
  await sleep(500);
  try { rmSync(profile, { recursive: true, force: true }); } catch { /* chrome may still hold files */ }
  const failed = results.filter((r) => !r.ok).length;
  writeFileSync(join(here, 'smoke_results.json'), JSON.stringify({ when: new Date().toISOString(), results, consoleErrors }, null, 2));
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
}
