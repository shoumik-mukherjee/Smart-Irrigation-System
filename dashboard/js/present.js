// Presentation mode (button or P, Esc to leave): full-screen 3D view with the key cards and the
// current state in large text for a projector. Shows the source of the tab it was opened from.
import { Cards } from './cards.js';
import { FW } from './firmware.js';

const STATE_WORDS = { IDLE: 'Waiting - soil moist enough', WATERING: 'Watering', SOAKING: 'Soaking (60 s)', BLOCKED_TIME: 'No watering 12:00-14:00', TANK_LOW: 'Tank at reserve - refill' };

export function initPresent(app, tabs, show) {
  const $ = (id) => document.getElementById(id);
  const el = $('present');
  const cards = new Cards($('presentCards'));
  cards.empty();
  let timer = 0, wentFull = false;

  function source() {
    if (app.activeTab === 'live' || app.activeTab === 'simulate') return app.activeTab;
    return app.liveChannel.latest ? 'live' : 'simulate';
  }

  function refresh() {
    const src = app.presenting;
    if (!src) return;
    const live = src === 'live';
    const ch = live ? app.liveChannel : app.simChannel;
    const r = ch.latest;
    const kind = live ? (ch.kind === 'replay' ? 'REPLAY - recorded log' : 'LIVE - ESP32 over USB') : 'SIMULATION - not real data';
    $('presentSrc').textContent = kind;
    const ctx = live
      ? { sessionWater: ch.sessionWater, tankSize: ch.status && ch.status.tankSize ? ch.status.tankSize : FW.tankMl, emptyMsg: 'no data yet' }
      : { sessionWater: app.sim.waterTotal, tankSize: app.sim.cfg.tankMl, on: app.sim.cfg.on, off: app.sim.cfg.off };
    cards.update(r, ctx);
    const st = $('presentState');
    const txt = r ? (r.pump === 1 ? 'Pump ON - watering' : STATE_WORDS[r.state] || r.state) : 'No data yet';
    if (st.textContent !== txt) st.textContent = txt;
    st.classList.toggle('pump', !!(r && r.pump === 1));
  }

  async function enter() {
    if (app.presenting) return;
    const src = source();
    if (app.activeTab !== src) show(src);
    app.presenting = src;
    el.hidden = false;
    document.body.classList.add('presenting');
    app.twin.mount($('presentTwin'));
    app.twin.goTo('home');
    refresh();
    timer = setInterval(refresh, 200);
    tabs.live.badge();
    wentFull = false;
    try { if (el.requestFullscreen && !document.fullscreenElement) { await el.requestFullscreen(); wentFull = true; } } catch { /* not allowed (e.g. headless) - the overlay still fills the window */ }
    $('presentExit').focus({ preventScroll: true });
  }

  function exit() {
    if (!app.presenting) return;
    const src = app.presenting;
    app.presenting = null;
    clearInterval(timer);
    el.hidden = true;
    document.body.classList.remove('presenting');
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    tabs[src].show();
    app.twin.goTo('home');
    tabs.live.badge();
    $('btnPresent').focus({ preventScroll: true });
  }

  $('btnPresent').onclick = enter;
  $('presentExit').onclick = exit;
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && app.presenting) { e.preventDefault(); exit(); return; }
    if ((e.key === 'p' || e.key === 'P') && !e.ctrlKey && !e.metaKey && !e.altKey && !(e.target.closest && e.target.closest('input, select, textarea, [contenteditable]'))) {
      e.preventDefault(); app.presenting ? exit() : enter();
    }
  });
  document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && wentFull && app.presenting) exit(); });
  return { enter, exit, get on() { return !!app.presenting; } };
}
