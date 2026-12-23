// Simulator: a JavaScript port of the control logic in smart_irrigation.ino
// (controlStep / startRun / stopRun / afterRun / settleState / handleCommand),
// plus a simple soil model. It emits exactly the text lines the firmware would
// print, so the dashboard treats it like any other source. DEMO ONLY.
import { FW, HEADER, fmtClock, lightRaw } from '../firmware.js';
import { rowToCsv } from '../csv.js';

const TICK_MS = 50;          // firmware loops much faster; run stops are clamped to the exact limit
const SENSOR_MS = 200;       // SENSOR_PERIOD_MS
const LOG_MS = 1000;         // LOG_PERIOD_MS
const LIMIT_EPS_MS = 0.001;   // float rounding can leave a run a hair short of its limit; without this advance() could never finish

export const SIM_DEFAULTS = {
  on: FW.on, off: FW.off, maxPumpMs: FW.maxPumpMs, soakS: FW.soakS,
  tankMl: FW.tankMl, flowMlS: FW.flowMlS, capFrac: FW.capFrac, reserveFrac: FW.reserveFrac,
  dryPctPerHour: 6,          // soil drying at 1x with full light (halved in the dark)
  pctPerMl: 0.22,            // moisture gained per mL soaked into the pot
  soakTauS: 8,               // surface water soaks in with this time constant
};

export class Simulator {
  constructor(cfg = {}, onLine = () => {}) {
    this.cfg = { ...SIM_DEFAULTS, ...cfg };
    this.onLine = onLine;
    this.reset();
  }

  // ---------------------------------------------------------------- set-up
  reset({ moisture = 42, clockSec = 9 * 3600, lightPct = 70, emit = true } = {}) {
    this.ms = 0;
    this.mode = 'AUTO';
    this.state = 'IDLE';
    this.runKind = null;          // 'auto' | 'manual' | 'test'
    this.runStartMs = 0; this.runLimitMs = 0; this.runStartTank = 0;
    this.waterRound = 0; this.waterTotal = 0; this.lastTestRunMs = 0;
    this.soakStartMs = 0;
    this.clockBaseSec = clockSec; this.clockBaseMs = 0;
    this.soil = moisture;          // true soil moisture (%)
    this.surface = 0;              // mL of water on the surface, not yet soaked in
    this.lightPct = lightPct;
    this.tankLeft = this.cfg.tankMl;
    this.sensorPct = 0; this.raw = 0; this.lightRaw = 0;
    this.lastSensorMs = -SENSOR_MS; this.nextLogMs = LOG_MS;
    this.ldrDir = this.ldrDir || 'darker';
    this.readSensors();
    if (emit) {
      this.emit('# Smart Irrigation SIMULATOR - same control logic as smart_irrigation.ino (not real data)');
      this.emit(`# MAX_PUMP_MS=${this.cfg.maxPumpMs}, tank=${this.cfg.tankMl.toFixed(0)} mL, cap=${this.capMl().toFixed(0)} mL/watering, reserve=${this.reserveMl().toFixed(0)} mL`);
      this.emit(HEADER);
    }
    this.settleState();
  }

  setConfig(cfg) {
    const oldTank = this.cfg.tankMl;
    this.cfg = { ...this.cfg, ...cfg };
    if (this.cfg.tankMl !== oldTank && this.tankLeft > this.cfg.tankMl) this.tankLeft = this.cfg.tankMl;
  }

  emit(line) { this.onLine(line); }

  // ---------------------------------------------------------------- helpers (as firmware)
  capMl() { return this.cfg.tankMl * this.cfg.capFrac; }
  reserveMl() { return this.cfg.tankMl * this.cfg.reserveFrac; }
  flow() { return this.cfg.flowMlS; }
  flowCalibrated() { return this.flow() > 0; }
  tankLow() { return this.flowCalibrated() && this.tankLeft <= this.reserveMl(); }
  pumpOn() { return this.runKind != null; }
  clockSec() { return ((this.clockBaseSec + Math.floor((this.ms - this.clockBaseMs) / 1000)) % 86400 + 86400) % 86400; }
  inBlockedWindow() { const s = this.clockSec(); return s >= FW.blockStart && s < FW.blockEnd; }
  wateringLimitMs() {
    let lim = this.cfg.maxPumpMs;
    if (this.flowCalibrated()) lim = Math.min(lim, Math.floor(this.capMl() / this.flow() * 1000));
    return lim;
  }

  readSensors() {
    const span = FW.soilRawDry - FW.soilRawWet;
    this.raw = Math.round(FW.soilRawDry - (this.soil / 100) * span);
    let pct = (FW.soilRawDry - this.raw) * 100 / span;
    this.sensorPct = Math.min(100, Math.max(0, pct));
    // LDR module: direction follows the dashboard setting (default: higher raw = darker)
    this.lightRaw = lightRaw(this.lightPct, this.ldrDir);
  }

  // ---------------------------------------------------------------- pump run control
  startRun(kind, limitMs) {
    this.runKind = kind; this.runStartMs = this.ms; this.runLimitMs = limitMs;
    this.runStartTank = this.tankLeft; this.waterRound = 0; this.state = 'WATERING';
  }

  stopRun(reason) {
    const kind = this.runKind;
    const ms = this.ms - this.runStartMs;
    this.runKind = null;
    if (this.flowCalibrated()) {
      this.waterRound = this.flow() * ms / 1000;
      this.tankLeft = Math.max(0, this.runStartTank - this.waterRound);
      this.waterTotal += this.waterRound;
    }
    if (kind === 'test') this.lastTestRunMs = ms;
    this.emit(`# PUMP OFF (${reason}) after ${ms} ms`);
    return kind;
  }

  settleState() {
    if (this.tankLow()) this.state = 'TANK_LOW';
    else if (this.mode === 'AUTO' && this.inBlockedWindow()) this.state = 'BLOCKED_TIME';
    else this.state = 'IDLE';
  }

  afterRun(kind) {
    if (kind === 'manual' && this.mode === 'MANUAL_ON') this.mode = 'AUTO';
    if (this.mode === 'AUTO') { this.state = 'SOAKING'; this.soakStartMs = this.ms; } else this.settleState();
  }

  controlStep() {
    if (this.pumpOn()) {
      const ms = this.ms - this.runStartMs;
      if (this.flowCalibrated()) {
        this.waterRound = this.flow() * ms / 1000;
        this.tankLeft = Math.max(0, this.runStartTank - this.waterRound);
      }
      let reason = null;
      if (this.flowCalibrated() && this.tankLeft <= this.reserveMl()) reason = 'tank reserve reached';
      else if (ms >= this.runLimitMs - LIMIT_EPS_MS) reason = this.runKind === 'test' ? 'F test done' : 'per-watering limit';
      else if (this.runKind === 'auto' && this.sensorPct > this.cfg.off) reason = `moisture > ${this.cfg.off}%`;
      else if (this.runKind === 'auto' && this.inBlockedWindow()) reason = '12:00-14:00 no-watering window';
      if (reason) this.afterRun(this.stopRun(reason));
      return;
    }
    if (this.mode === 'MANUAL_OFF') { this.settleState(); return; }
    if (this.state === 'SOAKING') {
      if (this.ms - this.soakStartMs < this.cfg.soakS * 1000) return;
      this.state = 'IDLE';
    }
    if (this.mode !== 'AUTO') { this.settleState(); return; }
    if (this.tankLow()) { this.state = 'TANK_LOW'; return; }
    if (this.inBlockedWindow()) { this.state = 'BLOCKED_TIME'; return; }
    if (this.sensorPct < this.cfg.on) {
      this.startRun('auto', this.wateringLimitMs());
      this.emit(`# PUMP ON (auto) moisture ${this.sensorPct.toFixed(1)}%, limit ${this.runLimitMs} ms`);
    } else this.state = 'IDLE';
  }

  // ---------------------------------------------------------------- soil model
  physics(dtS) {
    if (this.pumpOn()) this.surface += this.flow() * dtS;               // water lands on the soil
    const soaked = this.surface * (1 - Math.exp(-dtS / this.cfg.soakTauS));
    this.surface -= soaked;
    const lightF = 0.5 + 0.5 * Math.min(1, Math.max(0, this.lightPct / 100));
    const dry = (this.cfg.dryPctPerHour / 3600) * lightF * dtS * (this.soil < 8 ? this.soil / 8 : 1);
    this.soil = Math.min(100, Math.max(0, this.soil + soaked * this.cfg.pctPerMl - dry));
  }

  // ---------------------------------------------------------------- time
  advance(simMs) {
    const end = this.ms + simMs;
    while (this.ms < end) {
      let dt = Math.min(TICK_MS, end - this.ms);
      if (this.pumpOn()) {                       // land exactly on the run limit, like the firmware (3000 ms)
        const left = this.runLimitMs - (this.ms - this.runStartMs);
        if (left > 0) dt = Math.min(dt, left);
      }
      this.physics(dt / 1000);
      this.ms += dt;
      if (this.ms - this.lastSensorMs >= SENSOR_MS) { this.lastSensorMs = this.ms; this.readSensors(); }
      this.controlStep();
      if (this.ms >= this.nextLogMs) { this.nextLogMs += LOG_MS; this.emit(this.csvLine()); }
    }
  }

  csvLine() {
    const cal = this.flowCalibrated();
    return rowToCsv({
      time_s: Math.floor(this.ms / 1000), raw_adc: this.raw, moisture_pct: Math.round(this.sensorPct * 10) / 10,
      pump: this.pumpOn() ? 1 : 0, state: this.state, mode: this.mode, clock: fmtClock(this.clockSec()),
      light_raw: this.lightRaw,
      water_round_ml: cal ? this.waterRound : null, water_total_ml: cal ? this.waterTotal : null,
      tank_left_ml: cal ? this.tankLeft : null,
    });
  }

  // ---------------------------------------------------------------- demo controls (not firmware commands)
  setMoisture(pct) { this.soil = Math.min(100, Math.max(0, pct)); this.surface = 0; this.readSensors(); this.emit(`# SIM soil moisture set to ${pct.toFixed(0)}% by slider`); }
  setClock(sec) { this.clockBaseSec = sec; this.clockBaseMs = this.ms; }
  setLight(pct) { this.lightPct = pct; this.readSensors(); }

  // ---------------------------------------------------------------- serial commands (same text as firmware)
  command(input) {
    const cmd = input.trim().toUpperCase();
    if (!cmd) return;
    this.emit(`# >> ${cmd}`);
    let m;
    if ((m = /^T,(\d+):(\d+):(\d+)$/.exec(cmd))) {
      const [h, mi, s] = [+m[1], +m[2], +m[3]];
      if (h < 24 && mi < 60 && s < 60) { this.setClock(h * 3600 + mi * 60 + s); this.emit(`# OK clock set to ${fmtClock(h * 3600 + mi * 60 + s)}`); }
      else this.emit('# ERR use T,HH:MM:SS (24-hour)');
      return;
    }
    if (cmd.startsWith('F,')) {
      const v = Number(cmd.slice(2));
      if (!Number.isInteger(v) || v < FW.fTestMin || v > FW.fTestMax) { this.emit(`# ERR use F,<seconds> with a whole number ${FW.fTestMin} to ${FW.fTestMax}`); return; }
      if (this.pumpOn()) { this.emit('# ERR pump already running'); return; }
      if (this.tankLow()) { this.emit('# ERR tank at reserve - refill and send R first'); return; }
      this.startRun('test', v * 1000);
      this.emit(`# OK F test: pump ON for ${v} s - catch the water, then send Q,<ml>`);
      return;
    }
    if (cmd.startsWith('Q,')) {
      const ml = Number(cmd.slice(2));
      if (!(ml > 0)) { this.emit('# ERR use Q,<ml> with ml > 0'); return; }
      if (this.pumpOn()) { this.emit('# ERR wait for the pump to stop'); return; }
      if (!this.lastTestRunMs) { this.emit('# ERR no F run yet - send F,<seconds> first'); return; }
      this.cfg.flowMlS = ml / (this.lastTestRunMs / 1000);
      this.emit(`# OK flow = ${this.cfg.flowMlS.toFixed(2)} mL/s (${ml.toFixed(1)} mL in ${this.lastTestRunMs} ms), saved. per-watering run = ${this.wateringLimitMs()} ms`);
      return;
    }
    if (cmd.startsWith('K,')) {
      const ml = Number(cmd.slice(2));
      if (!(ml >= FW.tankMin && ml <= FW.tankMax)) { this.emit('# ERR use K,<ml> (50 to 100000)'); return; }
      this.cfg.tankMl = ml;
      if (this.tankLeft > ml) this.tankLeft = ml;
      this.emit(`# OK tank size = ${ml.toFixed(0)} mL, saved (cap ${this.capMl().toFixed(0)} mL/watering, reserve ${this.reserveMl().toFixed(0)} mL). Send R after filling.`);
      return;
    }
    if (cmd === 'R') {
      if (this.pumpOn()) this.runStartTank += this.cfg.tankMl - this.tankLeft;
      this.tankLeft = this.cfg.tankMl;
      if (!this.pumpOn() && this.state === 'TANK_LOW') this.settleState();
      this.emit(`# OK tank refilled: tank_left = ${this.tankLeft.toFixed(0)} mL, saved`);
      return;
    }
    if (cmd === 'M,ON') {
      if (this.pumpOn()) { this.emit('# ERR pump already running'); return; }
      if (this.tankLow()) { this.emit('# ERR tank at reserve - refill and send R first'); return; }
      this.mode = 'MANUAL_ON';
      this.startRun('manual', this.wateringLimitMs());
      this.emit(`# OK manual ON, limit ${this.runLimitMs} ms (returns to AUTO after this watering)`);
      return;
    }
    if (cmd === 'M,OFF') {
      this.mode = 'MANUAL_OFF';
      if (this.pumpOn()) this.stopRun('manual OFF');
      this.settleState();
      this.emit('# OK manual OFF - pump held off until A');
      return;
    }
    if (cmd === 'A') {
      this.mode = 'AUTO';
      if (!this.pumpOn() && this.state !== 'SOAKING') this.state = 'IDLE';
      this.emit('# OK automatic mode');
      return;
    }
    if (cmd === 'S') {
      const c = this.cfg;
      this.emit(`# STATUS mode=${this.mode} state=${this.state} clock=${fmtClock(this.clockSec())} flow=${c.flowMlS.toFixed(2)} mL/s ` +
        `tank_size=${c.tankMl.toFixed(0)} mL tank_left=${this.tankLeft.toFixed(1)} mL on=${c.on} off=${c.off} max_pump_ms=${c.maxPumpMs} soak_s=${c.soakS}`);
      return;
    }
    this.emit(`# ERR unknown command '${cmd}' (T,HH:MM:SS F,s Q,ml K,ml R M,ON M,OFF A S)`);
  }
}
