// Turns a channel's rows and '#' lines into timeline events and alerts.
import { bus } from './store.js';
import { FW, clockToSec } from './firmware.js';

export const EVENT_TYPES = {
  water: { label: 'Watering', icon: 'droplets', tone: 'water' },
  soak: { label: 'Soak', icon: 'hourglass', tone: 'sage' },
  block: { label: '12-2 pm block', icon: 'ban', tone: 'ochre' },
  manual: { label: 'Manual', icon: 'hand', tone: 'bark' },
  tank: { label: 'Tank', icon: 'glass-water', tone: 'slate' },
  conn: { label: 'Connection', icon: 'usb', tone: 'slate' },
  clock: { label: 'Clock', icon: 'clock', tone: 'sage' },
  alert: { label: 'Alert', icon: 'triangle-alert', tone: 'terracotta' },
  info: { label: 'Info', icon: 'info', tone: 'sage' },
};

export const ALERT_KINDS = {
  tankLow: 'Tank low',
  pumpLong: 'Pump ON longer than 5 s',
  sensorZero: 'Sensor jumped to 0 %',
  connLost: 'Connection lost',
};

let seq = 0;

export class EventDetector {
  // label(): 'SIM' | 'LIVE' | 'REPLAY'
  constructor(channel, label) {
    this.ch = channel;
    this.label = label;
    this.reset();
    channel.on('row', (r, prev) => this.onRow(r, prev));
    channel.on('hash', (h) => this.onHash(h));
    channel.on('clear', () => this.reset());
    channel.on('header', (n) => { if (n > 1) this.add('conn', 'ESP32 restarted', 'CSV header received again: the board was reset (clock and M,OFF are lost after a reset).'); });
  }

  reset() {
    this.pumpStartT = null; this.pumpAlerted = false; this.lowAlerted = false; this.ignoreZeroUntil = -1; this.autoOnPending = false; this.blockOn = false;
  }

  add(type, title, detail = '', extra = {}) {
    const r = this.ch.latest;
    const ev = { id: ++seq, source: this.label(), type, title, detail, clock: r ? r.clock : '', t: r ? r.t : 0, at: new Date(), ...extra };
    bus.emit('event', ev);
    return ev;
  }

  alert(kind, title, detail, opts = {}) {
    const ev = this.add('alert', title, detail, { alertKind: kind, severity: opts.severity || 'warn' });
    bus.emit('alert', { ...ev, actions: opts.actions || [] });
  }

  onRow(r, p) {
    if (!p) return;
    // pump on/off
    if (r.pump === 1 && p.pump !== 1) {
      this.pumpStartT = p.t; this.pumpAlerted = false;
      // the firmware prints '# PUMP ON' only for automatic waterings; log manual / F-test runs here
      if (!this.autoOnPending) this.add('water', 'Watering started', `${r.mode === 'MANUAL_ON' ? 'manual (M,ON)' : 'pump test or manual run'} - moisture ${r.moisture_pct.toFixed(1)} %`);
      this.autoOnPending = false;
    }
    if (r.pump !== 1 && p.pump === 1) {
      this.pumpStartT = null;
      if (r.water_round_ml != null) this.add('water', 'Watering finished', `estimated ${r.water_round_ml.toFixed(1)} mL this round (flow x time), tank left ${r.tank_left_ml != null ? r.tank_left_ml.toFixed(0) + ' mL' : 'unknown'}`);
    }
    if (r.pump === 1 && this.pumpStartT != null && !this.pumpAlerted && r.t - this.pumpStartT > 5) {
      this.pumpAlerted = true;
      this.alert('pumpLong', ALERT_KINDS.pumpLong, `The pump has been ON for more than 5 s (limit in firmware: ${FW.maxPumpMs} ms). Check the MOSFET module.`, { severity: 'critical', actions: ['stop'] });
    }
    // states
    if (r.state !== p.state) {
      if (r.state === 'SOAKING') this.add('soak', 'Soak started', `${FW.soakS} s wait before the next check`);
      if (p.state === 'SOAKING' && r.state !== 'WATERING') this.add('soak', 'Soak finished', `moisture ${r.moisture_pct.toFixed(1)} %`);
      if (r.state === 'TANK_LOW') {
        this.add('tank', 'Tank at reserve', 'state TANK_LOW - refill the bottle and press Refill (R)');
        this.alert('tankLow', ALERT_KINDS.tankLow, `Estimated tank level ${r.tank_left_ml != null ? r.tank_left_ml.toFixed(0) + ' mL' : ''} is at the 10 % reserve. Watering is stopped until you refill and send R.`, { severity: 'critical' });
      }
    }
    // 12:00-14:00 window: 'active' when the board first reports BLOCKED_TIME, 'ended' when the clock leaves the window
    const cs = clockToSec(r.clock), inWin = cs != null && cs >= FW.blockStart && cs < FW.blockEnd;
    if (r.state === 'BLOCKED_TIME' && !this.blockOn) { this.blockOn = true; this.add('block', 'No-watering window active', `12:00-14:00 - automatic watering paused (clock ${r.clock})`); }
    if (this.blockOn && !inWin) { this.blockOn = false; this.add('block', 'No-watering window ended', `clock ${r.clock}`); }
    // early tank warning (20 % of tank size, before the 10 % reserve)
    const size = this.ch.status && this.ch.status.tankSize ? this.ch.status.tankSize : FW.tankMl;
    if (r.tank_left_ml != null && r.tank_left_ml < 0.2 * size && r.state !== 'TANK_LOW' && !this.lowAlerted) {
      this.lowAlerted = true;
      this.alert('tankLow', 'Tank getting low', `About ${r.tank_left_ml.toFixed(0)} mL left (estimate). Refill soon.`);
    }
    if (r.tank_left_ml != null && r.tank_left_ml >= 0.2 * size) this.lowAlerted = false;
    // modes
    if (r.mode !== p.mode) this.add('manual', `Mode ${r.mode.replace('_', ' ')}`, { AUTO: 'automatic control', MANUAL_ON: 'one manual watering', MANUAL_OFF: 'pump held off until A' }[r.mode] || '');
    // sensor jump to 0
    if (p.moisture_pct >= 15 && r.moisture_pct <= 1 && r.t - p.t <= 2 && r.t > this.ignoreZeroUntil) {
      this.alert('sensorZero', ALERT_KINDS.sensorZero, `Moisture fell from ${p.moisture_pct.toFixed(1)} % to ${r.moisture_pct.toFixed(1)} % in ${Math.max(1, r.t - p.t)} s - probe out of the soil or a loose wire?`);
    }
  }

  onHash(h) {
    const l = h.line;
    let m;
    if ((m = /^# PUMP ON \((\w+)\) moisture ([\d.]+)%, limit (\d+) ms/.exec(l))) { this.autoOnPending = true; this.add('water', 'Watering started', `${m[1]} - moisture ${m[2]} %, limit ${m[3]} ms`); }
    else if ((m = /^# PUMP OFF \((.*)\) after (\d+) ms/.exec(l))) this.add('water', 'Pump OFF', `${m[1]} after ${m[2]} ms`);
    else if (/^# OK tank refilled/.test(l)) this.add('tank', 'Tank refilled', l.slice(2));
    else if (/^# OK tank size/.test(l)) this.add('tank', 'Tank size set', l.slice(2));
    else if (/^# OK manual ON/.test(l)) { this.autoOnPending = true; this.add('water', 'Watering started', `manual (M,ON) - ${l.slice(5)}`); }
    else if (/^# OK manual OFF/.test(l)) this.add('manual', 'Manual pump OFF', l.slice(2));
    else if (/^# OK automatic mode/.test(l)) this.add('manual', 'Back to automatic', '');
    else if ((m = /^# OK clock set to (.*)/.exec(l))) this.add('clock', 'Clock set', m[1]);
    else if (/^# OK flow =/.test(l)) this.add('tank', 'Flow calibrated', l.slice(2));
    else if (/^# OK F test/.test(l)) this.add('tank', 'Flow test run', l.slice(2));
    else if (/^# ERR/.test(l)) this.add('info', 'Board replied with an error', l.slice(2));
    else if (/^# SIM soil moisture set/.test(l)) this.ignoreZeroUntil = (this.ch.latest ? this.ch.latest.t : 0) + 3;
  }
}
