// SIMULATE tab: runs the firmware logic (Simulator) at 1x - 600x.
import { Cards } from '../cards.js';
import { TimeChart } from '../charts.js';
import { fmtClock } from '../firmware.js';

const SPEED_MAX = 600;
const sliderToSpeed = (v) => Math.max(1, Math.round(Math.pow(SPEED_MAX, v / 100)));
const speedToSlider = (s) => Math.round(Math.log(s) / Math.log(SPEED_MAX) * 100);

export function initSimulate(app) {
  const { sim, simChannel: ch, twin, prefs } = app;
  const $ = (id) => document.getElementById(id);
  const cards = new Cards($('simCards'));
  const moistChart = new TimeChart($('simMoistChart'), 'moisture');
  const lightChart = new TimeChart($('simLightChart'), 'light');
  let speed = 60, running = true, last = performance.now(), chartDue = 0, dragging = null;

  const msg = (t) => { const m = $('simRunMsg'); m.textContent = t; m.classList.remove('flash'); void m.offsetWidth; m.classList.add('flash'); };
  const perSec = (x) => { const sec = x; return sec < 60 ? `${sec} simulated s per second` : sec < 3600 ? `${+(sec / 60).toFixed(1)} simulated min per second` : `${+(sec / 3600).toFixed(2)} simulated h per second`; };
  // live readout: value, meaning, filled track, preset ticks
  const showSpeed = (announce) => {
    const v = $('simSpeedVal');
    if (v.textContent !== `${speed}x`) { v.textContent = `${speed}x`; v.classList.remove('flash'); void v.offsetWidth; v.classList.add('flash'); }
    $('simSpeedSub').textContent = perSec(speed);
    $('simSpeed').style.setProperty('--fill', `${$('simSpeed').value}%`);
    document.querySelectorAll('.speed-ticks button').forEach((b) => b.classList.toggle('on', +b.dataset.speed === speed));
    if (announce) msg(`Speed set to ${speed}x - ${perSec(speed)}.`);
  };
  $('simSpeed').value = speedToSlider(speed);
  $('simSpeed').oninput = (e) => { speed = sliderToSpeed(+e.target.value); showSpeed(false); };
  $('simSpeed').onchange = () => showSpeed(true);
  document.querySelectorAll('.speed-ticks button').forEach((b) => { b.onclick = () => { speed = +b.dataset.speed; $('simSpeed').value = speedToSlider(speed); showSpeed(true); }; });

  const setPlay = (announce) => {
    const btn = $('simPlay');
    btn.innerHTML = running ? `${app.icon('pause', 18)}<span>Pause</span>` : `${app.icon('play', 18)}<span>Run</span>`;
    btn.classList.remove('swap'); void btn.offsetWidth; btn.classList.add('swap');
    const st = $('simRunState');
    st.dataset.on = running ? '1' : '0'; st.querySelector('.txt').textContent = running ? 'Running' : 'Paused';
    st.classList.remove('changed'); void st.offsetWidth; st.classList.add('changed');
    if (announce) msg(running ? `Running at ${speed}x.` : 'Paused - simulated time is frozen. Press Run to continue.');
  };
  $('simPlay').onclick = () => { running = !running; last = performance.now(); setPlay(true); };
  $('simReset').onclick = () => { ch.clear(); sim.reset({ moisture: 42, clockSec: 9 * 3600, lightPct: 70 }); syncSliders(true); msg('Simulator reset: 42 % moisture, 09:00, tank full, AUTO mode.'); };
  ch.on('row', () => { if (app.activeTab === 'simulate') twin.pulse(); });

  for (const [id, fn] of [['simMoist', (v) => sim.setMoisture(v)], ['simTime', (v) => sim.setClock(v * 60)], ['simLight', (v) => sim.setLight(v)]]) {
    const el = $(id);
    el.addEventListener('pointerdown', () => { dragging = id; });
    el.addEventListener('pointerup', () => { dragging = null; });
    el.addEventListener('change', () => { dragging = null; });
    el.addEventListener('input', () => { fn(+el.value); syncSliders(true); });
  }

  const reply = $('simReply');
  ch.on('header', () => { reply.textContent = 'Simulator (re)started - firmware replies appear here.'; reply.classList.remove('err'); });
  ch.on('hash', (h) => { if (/^# (OK|ERR|STATUS|PUMP)/.test(h.line)) { reply.textContent = h.line; reply.classList.toggle('err', h.line.startsWith('# ERR')); } });
  document.querySelectorAll('[data-sim-cmd]').forEach((b) => { b.onclick = () => sim.command(b.dataset.simCmd); });

  function syncSliders(force) {
    if (force || dragging !== 'simMoist') { $('simMoist').value = Math.round(sim.soil); }
    if (force || dragging !== 'simTime') { $('simTime').value = Math.floor(sim.clockSec() / 60); }
    if (force || dragging !== 'simLight') { $('simLight').value = Math.round(sim.lightPct); }
    $('simMoistVal').textContent = `${sim.sensorPct.toFixed(1)} %`;
    $('simTimeVal').textContent = fmtClock(sim.clockSec()).slice(0, 5);
    $('simLightVal').textContent = `${Math.round(sim.lightPct)} %`;
  }

  // one animation loop: advance the simulator, refresh cards/twin often and charts a few times per second
  function loop(now) {
    const dt = Math.min(1000, now - last);   // slow frames still advance the full time (up to 1 s)
    last = now;
    if (running) sim.advance(dt * speed);
    if (app.activeTab === 'simulate') {
      const r = ch.latest;
      cards.update(r, { sessionWater: sim.waterTotal, tankSize: sim.cfg.tankMl, ldrDir: prefs.ldrDir, on: sim.cfg.on, off: sim.cfg.off });
      if (r) twin.set({ pump: r.pump, moisture: r.moisture_pct, tankFrac: sim.tankLeft / sim.cfg.tankMl, light: sim.lightPct / 100, clockSec: sim.clockSec(), hasData: true });
      syncSliders(false);
      if (now > chartDue) {
        chartDue = now + 300;
        const win = Math.max(1800, Math.min(6 * 3600, speed * 120));
        moistChart.update(ch.rows, { window: win, on: sim.cfg.on, off: sim.cfg.off });
        lightChart.update(ch.rows, { window: win });
        $('simChartInfo').textContent = `last ${win >= 3600 ? (win / 3600).toFixed(1) + ' h' : Math.round(win / 60) + ' min'} of simulated time`;
      }
    }
    requestAnimationFrame(loop);
  }
  setPlay(false);
  showSpeed(false);
  syncSliders(true);
  requestAnimationFrame(loop);

  return {
    show() { twin.mount($('simTwin')); },
    get speed() { return speed; },
    setSpeed(s) { speed = s; $('simSpeed').value = speedToSlider(s); showSpeed(false); },
    setRunning(v) { if (v === running) return; running = v; last = performance.now(); setPlay(false); },
    get running() { return running; },
  };
}
