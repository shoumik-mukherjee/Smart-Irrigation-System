// App start-up: sources, channels, twin, tabs and the tab router.
import { DataChannel, bus } from './store.js';
import { EventDetector } from './events.js';
import { Simulator } from './sources/simulator.js';
import { SerialSource } from './sources/serial.js';
import { ReplaySource } from './sources/replay.js';
import { Twin } from './twin/scene.js';
import { icon, hydrateIcons } from './icons.js';
import { initToasts } from './alerts.js';
import { initSimulate } from './tabs/simulate.js';
import { initLive } from './tabs/live.js';
import { initHistory } from './tabs/history.js';
import { initSettings } from './tabs/settings.js';
import { initEvents } from './tabs/events.js';
import { initHow } from './tabs/how.js';
import { CMD } from './firmware.js';
import { initReveal, initHeaderShrink, initTooltips, reducedMotion } from './motion.js';
import { initPresent } from './present.js';

const prefs = {
  ldrDir: read('ldrDir', 'darker'),
  quality: read('quality', 'auto'),
  set(k, v) { this[k] = v; try { localStorage.setItem(`irrig.${k}`, v); } catch { /* private window */ } },
};
function read(k, d) { try { return localStorage.getItem(`irrig.${k}`) || d; } catch { return d; } }

hydrateIcons();

const simChannel = new DataChannel('sim', { maxRows: 60000 });
const liveChannel = new DataChannel('live');
const sim = new Simulator({}, (line) => simChannel.ingest(line));
sim.ldrDir = prefs.ldrDir;
sim.reset({ moisture: 42, clockSec: 9 * 3600, lightPct: 70 });
const serial = new SerialSource(liveChannel);
const replay = new ReplaySource(liveChannel);
const twin = new Twin();
twin.init();
twin.setQualityMode(prefs.quality);

const app = {
  prefs, sim, simChannel, liveChannel, serial, replay, twin, icon, bus,
  activeTab: null, presenting: null,
  emitConn() { bus.emit('conn'); },
};
app.simEvents = new EventDetector(simChannel, () => 'SIM');
app.liveEvents = new EventDetector(liveChannel, () => (liveChannel.kind === 'replay' ? 'REPLAY' : 'LIVE'));

initToasts({ stopPump: () => serial.send(CMD.manualOff).catch(() => {}) });
const tabs = {
  simulate: initSimulate(app),
  live: initLive(app),
  history: initHistory(app),
  settings: initSettings(app),
  events: initEvents(app),
  how: initHow(app),
};

// twin info chip (fps / quality) + reset-view buttons
twin.onInfo((i) => {
  const txt = twin.quality === 'high' ? '' : `Lighter 3D mode (${twin.quality})`;
  document.querySelectorAll('#simTwinInfo, #liveTwinInfo').forEach((el) => { el.textContent = txt; });
});
// preset camera views (the house button is the reset view)
const markView = (v) => document.querySelectorAll('[data-view]').forEach((x) => x.classList.toggle('on', x.dataset.view === v && v !== 'home'));
document.querySelectorAll('[data-view]').forEach((b) => { b.onclick = () => { twin.goTo(b.dataset.view); markView(b.dataset.view); }; });
twin.controls && twin.controls.addEventListener('start', () => markView(null));

// sliding tab indicator (FLIP: jump to the new place, animate from the old one with transform only)
const nav = document.querySelector('.tabs'), ind = nav.querySelector('.tab-ind');
let indBox = null;
function moveInd(animate) {
  const b = nav.querySelector('button[aria-selected="true"]');
  if (!b || !b.offsetWidth) return;
  const box = { x: b.offsetLeft, y: b.offsetTop, w: b.offsetWidth, h: b.offsetHeight };
  ind.style.width = `${box.w}px`; ind.style.height = `${box.h}px`;
  ind.style.transform = `translate(${box.x}px, ${box.y}px)`;
  nav.classList.add('has-ind');
  if (animate && indBox && !reducedMotion() && ind.animate && (indBox.x !== box.x || indBox.w !== box.w)) {
    ind.animate([{ transform: `translate(${indBox.x}px, ${box.y}px) scaleX(${indBox.w / box.w})` }, { transform: `translate(${box.x}px, ${box.y}px)` }], { duration: 280, easing: 'cubic-bezier(0.22, 0.8, 0.3, 1)' });
  }
  indBox = box;
}
window.addEventListener('resize', () => moveInd(false));
document.fonts && document.fonts.ready.then(() => moveInd(false));

function show(name) {
  if (!tabs[name]) name = 'simulate';
  app.activeTab = name;
  document.querySelectorAll('.tab').forEach((s) => { s.hidden = s.dataset.tab !== name; });
  document.querySelectorAll('.tabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === name)));
  if (name === 'simulate' || name === 'live') tabs[name].show(); else twin.unmount();
  if (name !== 'simulate' && name !== 'live') tabs[name].show();
  if (location.hash !== `#${name}`) history.replaceState(null, '', `#${name}`);
  moveInd(true);
  tabs.live.badge();   // header pill: SIMULATION label on the Simulate tab
}
document.querySelectorAll('.tabs button').forEach((b) => { b.onclick = () => show(b.dataset.tab); });
window.addEventListener('hashchange', () => show(location.hash.slice(1)));
show(location.hash.slice(1) || 'simulate');

const present = initPresent(app, tabs, show);
initReveal();
initTooltips();
initHeaderShrink(document.querySelector('.app-head'));

window.__app = Object.assign(app, { tabs, show, present });   // used by the automated tests (tests/smoke.mjs)
