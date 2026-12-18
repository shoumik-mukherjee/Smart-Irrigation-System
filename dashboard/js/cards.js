// The eight big readable cards used by Simulate and Live.
import { icon } from './icons.js';
import { FW } from './firmware.js';
import { tweenNumber } from './motion.js';

const STATE_TEXT = {
  IDLE: 'waiting - soil is moist enough',
  WATERING: 'pump running',
  SOAKING: 'water soaking in before next check',
  BLOCKED_TIME: '12:00-14:00: no automatic watering',
  TANK_LOW: 'tank at reserve - refill, then R',
};
const MODE_TEXT = { AUTO: 'automatic control', MANUAL_ON: 'one manual watering', MANUAL_OFF: 'held off until AUTO' };

const DEFS = [
  { id: 'moist', label: 'Soil moisture', icon: 'droplets', tone: 'leaf' },
  { id: 'pump', label: 'Pump', icon: 'zap', tone: 'muted' },
  { id: 'state', label: 'State', icon: 'workflow', tone: 'slate' },
  { id: 'mode', label: 'Mode', icon: 'bot', tone: 'bark' },
  { id: 'light', label: 'Light (LDR)', icon: 'sun', tone: 'ochre' },
  { id: 'tank', label: 'Tank level', icon: 'glass-water', tone: 'water', est: true },
  { id: 'used', label: 'Water used', icon: 'cloud-rain', tone: 'water', est: true },
  { id: 'clock', label: 'Clock', icon: 'clock', tone: 'teal' },
];

export class Cards {
  constructor(el) {
    this.el = el;
    el.innerHTML = DEFS.map((d) => `
      <div class="stat" data-card="${d.id}">
        <span class="badge-circle ${d.tone}">${icon(d.icon, 19)}</span>
        <span class="lbl">${d.label}${d.est ? '<em class="est">estimated</em>' : ''}</span>
        <span class="val">--</span>
        <span class="sub">&nbsp;</span>
        ${d.id === 'moist' || d.id === 'tank' ? '<span class="bar"><span></span></span>' : ''}
      </div>`).join('');
    this.c = Object.fromEntries(DEFS.map((d) => [d.id, el.querySelector(`[data-card="${d.id}"]`)]));
  }

  set(id, val, unit, sub, cls) {
    const c = this.c[id];
    const v = c.querySelector('.val');
    const str = String(val), num = /^-?\d+(\.\d+)?$/.test(str) ? parseFloat(str) : NaN;
    const write = (txt) => { v.innerHTML = unit ? `${txt}<span class="u">${unit}</span>` : txt; };
    if (!Number.isNaN(num) && v.dataset.unit === (unit || '') && v.dataset.num !== undefined) {
      tweenNumber(v, parseFloat(v.dataset.num), num, (str.split('.')[1] || '').length, write);   // numbers ease to new values
    } else {
      if (v.dataset.word !== undefined && v.dataset.word !== str && Number.isNaN(num)) { v.classList.remove('flash'); void v.offsetWidth; v.classList.add('flash'); }
      tweenNumber(v, NaN, 0, 0, () => {}); write(str);
    }
    if (Number.isNaN(num)) { delete v.dataset.num; v.dataset.word = str; } else { v.dataset.num = str; delete v.dataset.word; }
    v.dataset.unit = unit || '';
    v.classList.toggle('long', str.length > 6);
    c.querySelector('.sub').textContent = sub || ' ';
    // brief highlight when the shown value changes (at most every 1.2 s per card)
    const now = performance.now();
    if (c.dataset.last !== undefined && c.dataset.last !== str && str !== '--' && now - (+c.dataset.tickAt || 0) > 1200) {
      c.dataset.tickAt = now; c.classList.remove('tick'); void c.offsetWidth;
    }
    c.dataset.last = str;
    const ticking = now - (+c.dataset.tickAt || -1e9) < 700;
    if (cls !== undefined) c.className = `stat ${cls}${ticking ? ' tick' : ''}`;
    else c.classList.toggle('tick', ticking);
  }

  empty(msg = 'no data') {
    for (const id of Object.keys(this.c)) this.set(id, '--', '', msg, 'dim');
    this.bar('moist', 0); this.bar('tank', 0);
  }

  bar(id, frac, color) {
    const b = this.c[id].querySelector('.bar > span');
    if (b) { b.style.transform = `scaleX(${Math.max(0, Math.min(1, frac))})`; if (color) b.style.background = color; }
  }

  update(r, ctx = {}) {
    if (!r) { this.empty(ctx.emptyMsg); return; }
    const on = ctx.on ?? FW.on, off = ctx.off ?? FW.off;
    const m = r.moisture_pct;
    const zone = m < on ? `below ${on} % - dry` : m > off ? `above ${off} % - wet` : `between ${on} and ${off} %`;
    this.set('moist', m.toFixed(1), '%', `${zone} - raw ${r.raw_adc}`, `stat zone-${m < on ? 'dry' : m > off ? 'wet' : 'ok'}`);
    this.bar('moist', m / 100, m < on ? 'var(--terracotta)' : m > off ? 'var(--sage-700)' : 'var(--ochre)');

    const pumpOn = r.pump === 1;
    this.set('pump', pumpOn ? 'ON' : 'OFF', '', pumpOn ? 'GPIO23 HIGH - water flowing' : 'GPIO23 LOW', pumpOn ? 'stat pump-on' : 'stat');
    this.c.pump.querySelector('.badge-circle').className = `badge-circle ${pumpOn ? 'water' : 'muted'}`;

    this.set('state', r.state.replace('_', ' '), '', STATE_TEXT[r.state] || '', 'stat');
    this.set('mode', r.mode.replace('_', ' '), '', MODE_TEXT[r.mode] || '', 'stat');

    // raw ADC only: the LDR is not calibrated, so no % is shown
    this.set('light', String(r.light_raw), 'raw', 'ADC 0-4095, not calibrated - logged only', 'stat');

    const size = ctx.tankSize || FW.tankMl;
    if (r.tank_left_ml == null) {
      this.set('tank', '--', '', 'flow not calibrated (F, Q)', 'stat dim'); this.bar('tank', 0);
    } else {
      const low = r.tank_left_ml < size * 0.2;
      this.set('tank', r.tank_left_ml.toFixed(0), 'mL', `of ${size.toFixed(0)} mL${low ? ' - getting low' : ''} (flow x time)`, low ? 'stat low' : 'stat');
      this.bar('tank', r.tank_left_ml / size, r.tank_left_ml <= size * FW.reserveFrac ? 'var(--terracotta)' : 'var(--water)');
    }
    if (r.water_total_ml == null) this.set('used', '--', '', 'flow not calibrated', 'stat dim');
    else this.set('used', (ctx.sessionWater ?? 0).toFixed(1), 'mL', `this session (${r.water_round_ml.toFixed(1)} mL last round)`, 'stat');

    this.set('clock', r.clock === 'unset' ? 'unset' : r.clock, '', r.clock === 'unset' ? 'send T,HH:MM:SS (Sync clock)' : `board time - t = ${r.time_s} s`, r.clock === 'unset' ? 'stat dim' : 'stat');
  }
}
