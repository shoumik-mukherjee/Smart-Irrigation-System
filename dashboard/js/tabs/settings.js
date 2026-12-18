// SETTINGS tab: board settings via firmware commands; simulator settings; display options.
import { FW, CMD } from '../firmware.js';
import { SIM_DEFAULTS } from '../sources/simulator.js';

const SIM_FIELDS = [
  ['on', 'Pump ON below', '%', 1, 0, 99],
  ['off', 'Pump OFF above', '%', 1, 1, 100],
  ['maxPumpMs', 'Max pump time per watering', 'ms', 100, 100, 600000],
  ['soakS', 'Soak time after watering', 's', 1, 0, 3600],
  ['tankMl', 'Tank size', 'mL', 50, 50, 100000],
  ['flowMlS', 'Flow rate', 'mL/s', 0.1, 0.1, 200],
  ['capPct', 'Per-watering cap', '% of tank', 1, 1, 100],
  ['reservePct', 'Tank reserve', '% of tank', 1, 0, 90],
];

export function initSettings(app) {
  const { serial, liveChannel: ch, sim, prefs, twin } = app;
  const $ = (id) => document.getElementById(id);

  // ------------------------------------------------ board
  $('calSec').innerHTML = Array.from({ length: FW.fTestMax }, (_, i) => `<option ${i === 2 ? 'selected' : ''}>${i + 1}</option>`).join('');
  const send = async (cmd, out = $('calReply')) => {
    try { await serial.send(cmd); out.textContent = `sent ${cmd}`; out.classList.remove('err'); }
    catch { out.textContent = 'Not connected - connect the board in the Live tab first.'; out.classList.add('err'); }
  };
  $('btnSetTank').onclick = () => {
    const v = +$('setTank').value;
    if (!(v >= FW.tankMin && v <= FW.tankMax)) { $('calReply').textContent = `Tank size must be ${FW.tankMin} to ${FW.tankMax} mL.`; $('calReply').classList.add('err'); return; }
    send(CMD.tank(Math.round(v)));
  };
  $('btnRefill').onclick = () => send(CMD.refill);
  $('btnClock').onclick = () => send(CMD.clock());
  $('btnStatus').onclick = () => send(CMD.status);
  $('btnCalRun').onclick = () => send(CMD.flowTest(+$('calSec').value));
  $('btnCalSave').onclick = () => {
    const ml = +$('calMl').value;
    if (!(ml > 0)) { $('calReply').textContent = 'Type the measured volume in mL first.'; $('calReply').classList.add('err'); return; }
    send(CMD.flowMl(ml));
  };
  ch.on('hash', (h) => { if (/^# (OK|ERR|PUMP OFF \(F test)/.test(h.line)) { $('calReply').textContent = h.line; $('calReply').classList.toggle('err', h.line.startsWith('# ERR')); } });

  function renderBoard() {
    const live = serial.connected;
    $('setLiveNotice').hidden = live;
    const bs = $('setBoardState');
    if (bs.dataset.on !== (live ? '1' : '0')) { bs.dataset.on = live ? '1' : '0'; bs.querySelector('.txt').textContent = live ? 'connected' : 'not connected'; bs.classList.remove('changed'); void bs.offsetWidth; bs.classList.add('changed'); }
    document.querySelectorAll('[data-needs-live]').forEach((b) => { b.disabled = !live; });
    const st = ch.status, r = ch.latest;
    const kv = (k, v) => `<div><span>${k}</span><b>${v}</b></div>`;
    $('setStatus').innerHTML = st ? [
      kv('Mode', st.mode), kv('State', st.state), kv('Clock', st.clock),
      kv('Flow rate', st.flow != null ? `${st.flow.toFixed(2)} mL/s` : 'not calibrated'),
      kv('Tank size', st.tankSize != null ? `${st.tankSize.toFixed(0)} mL` : '--'),
      kv('Tank left', st.tankLeft != null ? `${st.tankLeft.toFixed(1)} mL` : 'unknown'),
    ].join('') : `<div><span>Board status</span><b>${live ? 'press Read status (S)' : 'not connected'}</b></div>${r ? kv('Last row', `${r.clock}, ${r.moisture_pct.toFixed(1)} %`) : ''}`;
    // Thresholds: from the board only if its firmware reports them; otherwise from the firmware source
    const fromBoard = st && st.reportsLimits;
    const t = fromBoard ? st : { on: FW.on, off: FW.off, maxPumpMs: FW.maxPumpMs, soakS: FW.soakS };
    $('thrSource').textContent = fromBoard ? 'read from the board (S)' : 'from the firmware source, smart_irrigation.ino (read-only)';
    $('setThresholds').innerHTML = [
      kv('Pump ON below', `${t.on} %`), kv('Pump OFF above', `${t.off} %`),
      kv('Max pump time', `${t.maxPumpMs} ms`), kv('Soak time', `${t.soakS} s`),
      kv('Per-watering cap', `${FW.capFrac * 100} % of tank`), kv('Tank reserve', `${FW.reserveFrac * 100} % of tank`),
      kv('No auto watering', '12:00-14:00'), kv('Changeable', 'only by re-flashing'),
    ].join('');
  }
  ch.on('status', renderBoard);
  serial.on('connected', renderBoard); serial.on('disconnected', renderBoard); serial.on('lost', renderBoard);

  // ------------------------------------------------ simulation
  const form = $('simForm');
  const vals = () => ({ ...sim.cfg, capPct: sim.cfg.capFrac * 100, reservePct: sim.cfg.reserveFrac * 100 });
  const renderForm = (v = vals()) => {
    form.innerHTML = SIM_FIELDS.map(([k, label, unit, step, min, max]) =>
      `<label>${label}<span class="unit-input"><input type="number" data-k="${k}" step="${step}" min="${min}" max="${max}" value="${+(+v[k]).toFixed(2)}"><em>${unit}</em></span></label>`).join('');
  };
  $('simApply').onclick = () => {
    const v = {};
    for (const el of form.querySelectorAll('input')) v[el.dataset.k] = +el.value;
    const msg = $('simFormMsg');
    const bad = SIM_FIELDS.find(([k, , , , min, max]) => !(v[k] >= min && v[k] <= max));
    if (bad) { msg.textContent = `${bad[1]} must be between ${bad[4]} and ${bad[5]}.`; msg.classList.add('err'); return; }
    if (v.on >= v.off) { msg.textContent = 'Pump ON threshold must be below the OFF threshold (that gap is the hysteresis).'; msg.classList.add('err'); return; }
    sim.setConfig({ on: v.on, off: v.off, maxPumpMs: v.maxPumpMs, soakS: v.soakS, tankMl: v.tankMl, flowMlS: v.flowMlS, capFrac: v.capPct / 100, reserveFrac: v.reservePct / 100 });
    msg.textContent = `Applied to the simulator: ON < ${v.on} %, OFF > ${v.off} %, max ${v.maxPumpMs} ms, soak ${v.soakS} s, tank ${v.tankMl} mL, ${v.flowMlS} mL/s.`;
    msg.classList.remove('err');
  };
  $('simDefaults').onclick = () => { sim.setConfig({ ...SIM_DEFAULTS }); renderForm(); $('simFormMsg').textContent = 'Firmware defaults restored (30 / 50 %, 3000 ms, 60 s, 1000 mL, 9.00 mL/s, 10 % cap, 10 % reserve).'; };

  // ------------------------------------------------ display
  $('ldrDir').value = prefs.ldrDir;
  $('ldrDir').onchange = (e) => { prefs.set('ldrDir', e.target.value); sim.ldrDir = e.target.value; };
  $('quality').value = prefs.quality;
  $('quality').onchange = (e) => { prefs.set('quality', e.target.value); twin.setQualityMode(e.target.value); };

  renderBoard(); renderForm();
  return { show() { renderBoard(); renderForm(); } };
}
