// Facts about smart_irrigation.ino that the dashboard relies on.
// Source of truth: smart_irrigation/smart_irrigation.ino and FIRMWARE_README.md.

export const COLS = [
  'time_s', 'raw_adc', 'moisture_pct', 'pump', 'state', 'mode', 'clock',
  'light_raw', 'water_round_ml', 'water_total_ml', 'tank_left_ml',
];
export const HEADER = COLS.join(',');

export const STATES = ['IDLE', 'WATERING', 'SOAKING', 'BLOCKED_TIME', 'TANK_LOW'];
export const MODES = ['AUTO', 'MANUAL_ON', 'MANUAL_OFF'];

// Firmware constants (used when the board does not report them, and as simulator defaults)
export const FW = {
  on: 30,                 // MOISTURE_ON_PCT   - pump ON below this
  off: 50,                // MOISTURE_OFF_PCT  - pump OFF above this
  maxPumpMs: 3000,        // MAX_PUMP_MS       - TEST MODE per-watering limit
  soakS: 60,              // SOAK_MS / 1000
  capFrac: 0.10,          // PER_WATERING_CAP_FRACTION
  reserveFrac: 0.10,      // TANK_RESERVE_FRACTION
  blockStart: 12 * 3600,  // no-watering window 12:00:00 <= t < 14:00:00
  blockEnd: 14 * 3600,
  tankMl: 1000,           // DEFAULT_TANK_ML
  flowMlS: 9.0,           // estimated with F,3 / Q,27 on our pump
  soilRawDry: 4095,
  soilRawWet: 850,
  fTestMin: 1,
  fTestMax: 10,
  tankMin: 50,
  tankMax: 100000,
};

export const PINS = [
  { pin: 'GPIO4', dir: 'in', part: 'HW-080 soil moisture sensor', signal: 'AO', note: 'ADC2, 20-sample average, 12-bit, 11 dB' },
  { pin: 'GPIO15', dir: 'in', part: 'LDR module (4-pin)', signal: 'AO', note: 'ADC2, logged only (light_raw)' },
  { pin: 'GPIO23', dir: 'out', part: 'Dual-MOSFET trigger module', signal: 'TRIG', note: 'HIGH = pump ON, LOW = pump OFF; LOW at boot' },
  { pin: '3V3', dir: 'pwr', part: 'Soil sensor + LDR module', signal: 'VCC', note: 'sensors run from 3.3 V' },
  { pin: 'GND', dir: 'pwr', part: 'Sensors, MOSFET module, 12 V adapter (-)', signal: 'GND', note: 'common ground' },
  { pin: '12 V', dir: 'pwr', part: 'Pump via MOSFET module', signal: 'VIN', note: 'separate 12 V adapter' },
];

// Serial commands (FIRMWARE_README.md section 4)
export const CMD = {
  clock: (d = new Date()) => `T,${fmtClock(d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds())}`,
  flowTest: (s) => `F,${s}`,
  flowMl: (ml) => `Q,${ml}`,
  tank: (ml) => `K,${ml}`,
  refill: 'R',
  manualOn: 'M,ON',
  manualOff: 'M,OFF',
  auto: 'A',
  status: 'S',
};

export function fmtClock(sec) {
  sec = ((Math.floor(sec) % 86400) + 86400) % 86400;
  const h = Math.floor(sec / 3600), m = Math.floor(sec / 60) % 60, s = sec % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function clockToSec(clock) {
  const m = /^(\d{1,2}):(\d{2}):(\d{2})$/.exec(clock || '');
  return m ? (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]) : null;
}

// "# STATUS mode=AUTO state=IDLE clock=10:00:00 flow=9.00 mL/s tank_size=1000 mL tank_left=973.0 mL
//   [on=30 off=50 max_pump_ms=3000 soak_s=60]"   (bracketed part: firmware with the S extension)
export function parseStatus(line) {
  if (!/^# STATUS /.test(line)) return null;
  const get = (k) => { const m = new RegExp(`\\b${k}=([^\\s]+)`).exec(line); return m ? m[1] : null; };
  const num = (v) => (v == null || isNaN(parseFloat(v)) ? null : parseFloat(v));
  const st = {
    mode: get('mode'), state: get('state'), clock: get('clock'),
    flow: num(get('flow')), tankSize: num(get('tank_size')), tankLeft: num(get('tank_left')),
    on: num(get('on')), off: num(get('off')), maxPumpMs: num(get('max_pump_ms')), soakS: num(get('soak_s')),
  };
  st.reportsLimits = st.on != null && st.off != null && st.maxPumpMs != null && st.soakS != null;
  return st;
}

// LDR module: which way the raw value moves with light is not known until checked on the bench
// (Settings -> "LDR reading"). Both directions map 50..4050 raw onto 0..100 %.
export function lightPct(raw, dir = 'darker') {
  if (raw == null) return 0;
  const f = Math.min(1, Math.max(0, (raw - 50) / 4000));
  return (dir === 'brighter' ? f : 1 - f) * 100;
}
export function lightRaw(pct, dir = 'darker') {
  const l = Math.min(1, Math.max(0, pct / 100));
  return Math.round(50 + (dir === 'brighter' ? l : 1 - l) * 4000);
}

export const USB_NAMES = {
  '10c4:ea60': 'Silicon Labs CP210x',
  '1a86:7523': 'WCH CH340',
  '1a86:55d4': 'WCH CH9102',
  '0403:6001': 'FTDI FT232',
  '303a:1001': 'Espressif USB JTAG/serial',
};
