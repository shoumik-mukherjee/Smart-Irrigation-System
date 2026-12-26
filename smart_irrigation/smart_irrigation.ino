/*
  Smart Irrigation System - final firmware (PBL Sem 3)
  Board : ESP32 DevKit V1 (30-pin), Arduino IDE board "ESP32 Dev Module"

  Pins (final, tested - do not change):
    GPIO4  <- HW-080 soil moisture AO   (ADC2)
    GPIO15 <- LDR module AO             (ADC2, logged only, not used for control)
    GPIO23 -> MOSFET trigger module TRIG (HIGH = pump ON, LOW = pump OFF)

  GPIO4 and GPIO15 are ADC2 pins. ADC2 cannot be read while Wi-Fi is running,
  so this firmware never uses Wi-Fi or Bluetooth.

  Water volume is ESTIMATED as (pump run time x estimated flow rate).
  There is no flow sensor.

  Serial 115200 baud. Every non-CSV line starts with '#'.
  Commands: T,HH:MM:SS  F,<s>  Q,<ml>  K,<ml>  R  M,ON  M,OFF  A  S
*/

#include <Preferences.h>

// ---------------- Pins ----------------
const int PIN_SOIL = 4;
const int PIN_LDR  = 15;
const int PIN_PUMP = 23;

// ---------------- Soil calibration ----------------
const int   SOIL_RAW_DRY = 4095;   // probe in air   -> 0 %
const int   SOIL_RAW_WET = 850;    // probe in water -> 100 %
const int   ADC_SAMPLES  = 20;     // average of 20 samples per reading

// ---------------- Control thresholds ----------------
const float MOISTURE_ON_PCT  = 30.0;  // pump ON below this
const float MOISTURE_OFF_PCT = 50.0;  // pump OFF above this
const unsigned long SOAK_MS  = 60000UL;  // wait after each watering

// No-watering window (local time, seconds of day): 12:00:00 <= t < 14:00:00
const long BLOCK_START_S = 12L * 3600L;
const long BLOCK_END_S   = 14L * 3600L;

// ---------------- Water limits ----------------
// TEST MODE: maximum pump run per watering. Can be raised later
// (e.g. 10000-30000 ms) once the system is used with a real plant/tank.
const unsigned long MAX_PUMP_MS = 3000UL;

const float PER_WATERING_CAP_FRACTION = 0.10;  // max water per watering = 10 % of tank size
const float TANK_RESERVE_FRACTION     = 0.10;  // never pump below 10 % of tank size

const float DEFAULT_TANK_ML = 1000.0;
const int   F_TEST_MIN_S    = 1;
const int   F_TEST_MAX_S    = 10;

// ---------------- Timing ----------------
const unsigned long SENSOR_PERIOD_MS = 200UL;   // sensor read / control period
const unsigned long LOG_PERIOD_MS    = 1000UL;  // one CSV line per second

// ---------------- Types ----------------
enum State   { ST_IDLE, ST_WATERING, ST_SOAKING, ST_BLOCKED_TIME, ST_TANK_LOW };
enum Mode    { MODE_AUTO, MODE_MANUAL_ON, MODE_MANUAL_OFF };
enum RunKind { RUN_NONE, RUN_AUTO, RUN_MANUAL, RUN_TEST };

const char* stateName(State s) {
  switch (s) {
    case ST_IDLE:         return "IDLE";
    case ST_WATERING:     return "WATERING";
    case ST_SOAKING:      return "SOAKING";
    case ST_BLOCKED_TIME: return "BLOCKED_TIME";
    case ST_TANK_LOW:     return "TANK_LOW";
  }
  return "?";
}

const char* modeName(Mode m) {
  switch (m) {
    case MODE_AUTO:       return "AUTO";
    case MODE_MANUAL_ON:  return "MANUAL_ON";
    case MODE_MANUAL_OFF: return "MANUAL_OFF";
  }
  return "?";
}

// ---------------- Globals ----------------
Preferences prefs;

State   state   = ST_IDLE;
Mode    mode    = MODE_AUTO;
RunKind runKind = RUN_NONE;

int   soilRaw     = 0;
float moisturePct = 0.0;
int   lightRaw    = 0;

// Flow / tank (persisted)
float flowMlPerS = 0.0;            // 0 = not calibrated
float tankSizeMl = DEFAULT_TANK_ML;
float tankLeftMl = DEFAULT_TANK_ML;

// Pump run bookkeeping
unsigned long runStartMs    = 0;
unsigned long runLimitMs    = 0;
float         runStartTankMl = 0.0;
float         waterRoundMl  = 0.0;  // water of the current / last run
float         waterTotalMl  = 0.0;  // water since power-up
unsigned long lastTestRunMs = 0;    // actual duration of last F run (for Q)

unsigned long soakStartMs = 0;

// Clock (set over serial)
bool          clockSet       = false;
long          clockBaseSec   = 0;   // seconds of day when T was received
unsigned long clockBaseMs    = 0;   // millis() when T was received

// Timers
unsigned long lastSensorMs = 0;
unsigned long lastLogMs    = 0;

// Serial input buffer
char   cmdBuf[40];
size_t cmdLen = 0;

// ---------------- Helpers ----------------
void pumpWrite(bool on) { digitalWrite(PIN_PUMP, on ? HIGH : LOW); }
bool pumpIsOn()         { return runKind != RUN_NONE; }
bool flowCalibrated()   { return flowMlPerS > 0.0; }
float reserveMl()       { return tankSizeMl * TANK_RESERVE_FRACTION; }
float capMl()           { return tankSizeMl * PER_WATERING_CAP_FRACTION; }

// Tank is "low" only when flow is calibrated (otherwise tank_left is unknown)
bool tankLow() { return flowCalibrated() && tankLeftMl <= reserveMl(); }

int readAdcAvg(int pin) {
  long sum = 0;
  for (int i = 0; i < ADC_SAMPLES; i++) sum += analogRead(pin);
  return (int)(sum / ADC_SAMPLES);
}

float rawToMoisture(int raw) {
  float pct = (float)(SOIL_RAW_DRY - raw) * 100.0 / (float)(SOIL_RAW_DRY - SOIL_RAW_WET);
  if (pct < 0.0)   pct = 0.0;
  if (pct > 100.0) pct = 100.0;
  return pct;
}

long clockNowSec() {
  unsigned long elapsed = (millis() - clockBaseMs) / 1000UL;
  return (long)((clockBaseSec + (long)(elapsed % 86400UL)) % 86400L);
}

void formatClock(char* out, size_t n) {
  if (!clockSet) { snprintf(out, n, "unset"); return; }
  long s = clockNowSec();
  snprintf(out, n, "%02ld:%02ld:%02ld", s / 3600, (s / 60) % 60, s % 60);
}

bool inBlockedWindow() {
  if (!clockSet) return false;   // window ignored until the clock is set
  long s = clockNowSec();
  return s >= BLOCK_START_S && s < BLOCK_END_S;
}

// Run time allowed for one auto/manual watering
unsigned long wateringLimitMs() {
  unsigned long lim = MAX_PUMP_MS;
  if (flowCalibrated()) {
    unsigned long capMs = (unsigned long)(capMl() / flowMlPerS * 1000.0);
    if (capMs < lim) lim = capMs;
  }
  return lim;
}

void saveTankLeft() { prefs.putFloat("left", tankLeftMl); }

// ---------------- Pump run control ----------------
void startRun(RunKind kind, unsigned long limitMs) {
  runKind        = kind;
  runStartMs     = millis();
  runLimitMs     = limitMs;
  runStartTankMl = tankLeftMl;
  waterRoundMl   = 0.0;
  state          = ST_WATERING;
  pumpWrite(true);
}

// Update live water estimate while the pump runs
void updateRunWater() {
  if (!pumpIsOn() || !flowCalibrated()) return;
  unsigned long ms = millis() - runStartMs;
  waterRoundMl = flowMlPerS * (float)ms / 1000.0;
  tankLeftMl   = runStartTankMl - waterRoundMl;
  if (tankLeftMl < 0.0) tankLeftMl = 0.0;
}

// Stop the pump, account the water, save tank_left. Returns the run kind.
RunKind stopRun(const char* reason) {
  pumpWrite(false);
  RunKind kind = runKind;
  unsigned long ms = millis() - runStartMs;
  runKind = RUN_NONE;

  if (flowCalibrated()) {
    waterRoundMl = flowMlPerS * (float)ms / 1000.0;
    tankLeftMl   = runStartTankMl - waterRoundMl;
    if (tankLeftMl < 0.0) tankLeftMl = 0.0;
    waterTotalMl += waterRoundMl;
    saveTankLeft();
  }
  if (kind == RUN_TEST) lastTestRunMs = ms;

  Serial.printf("# PUMP OFF (%s) after %lu ms\n", reason, ms);
  return kind;
}

// Decide the resting state (pump off, not soaking)
void settleState() {
  if (tankLow())                                   state = ST_TANK_LOW;
  else if (mode == MODE_AUTO && inBlockedWindow()) state = ST_BLOCKED_TIME;
  else                                             state = ST_IDLE;
}

void afterRun(RunKind kind) {
  if (kind == RUN_MANUAL && mode == MODE_MANUAL_ON) mode = MODE_AUTO;  // one manual watering, then back to auto
  if (mode == MODE_AUTO) {
    state       = ST_SOAKING;
    soakStartMs = millis();
  } else {
    settleState();
  }
}

// ---------------- State machine ----------------
void controlStep() {
  unsigned long now = millis();

  // ---- Pump running ----
  if (pumpIsOn()) {
    updateRunWater();
    unsigned long ms = now - runStartMs;
    const char* reason = nullptr;

    if (flowCalibrated() && tankLeftMl <= reserveMl())                        reason = "tank reserve reached";
    else if (ms >= runLimitMs)                                                reason = (runKind == RUN_TEST) ? "F test done" : "per-watering limit";
    else if (runKind == RUN_AUTO && moisturePct > MOISTURE_OFF_PCT)           reason = "moisture > 50%";
    else if (runKind == RUN_AUTO && inBlockedWindow())                        reason = "12:00-14:00 no-watering window";

    if (reason) afterRun(stopRun(reason));
    return;
  }

  // ---- Pump off ----
  if (mode == MODE_MANUAL_OFF) { settleState(); return; }

  if (state == ST_SOAKING) {
    if (now - soakStartMs < SOAK_MS) return;
    state = ST_IDLE;   // soak finished, evaluate below
  }

  if (mode != MODE_AUTO) { settleState(); return; }

  if (tankLow())         { state = ST_TANK_LOW;     return; }
  if (inBlockedWindow()) { state = ST_BLOCKED_TIME; return; }

  if (moisturePct < MOISTURE_ON_PCT) {
    startRun(RUN_AUTO, wateringLimitMs());
    Serial.printf("# PUMP ON (auto) moisture %.1f%%, limit %lu ms\n", moisturePct, runLimitMs);
  } else {
    state = ST_IDLE;
  }
}

// ---------------- Output ----------------
void printHeader() {
  Serial.println("time_s,raw_adc,moisture_pct,pump,state,mode,clock,light_raw,water_round_ml,water_total_ml,tank_left_ml");
}

void printCsvLine() {
  char clk[12];
  formatClock(clk, sizeof(clk));
  Serial.printf("%lu,%d,%.1f,%d,%s,%s,%s,%d,",
                millis() / 1000UL, soilRaw, moisturePct, pumpIsOn() ? 1 : 0,
                stateName(state), modeName(mode), clk, lightRaw);
  if (flowCalibrated()) Serial.printf("%.1f,%.1f,%.1f\n", waterRoundMl, waterTotalMl, tankLeftMl);
  else                  Serial.println(",,");
}

void printStatus() {
  char clk[12];
  formatClock(clk, sizeof(clk));
  Serial.printf("# STATUS mode=%s state=%s clock=%s ", modeName(mode), stateName(state), clk);
  if (flowCalibrated()) Serial.printf("flow=%.2f mL/s ", flowMlPerS);
  else                  Serial.print("flow=uncalibrated ");
  Serial.printf("tank_size=%.0f mL ", tankSizeMl);
  if (flowCalibrated()) Serial.printf("tank_left=%.1f mL\n", tankLeftMl);
  else                  Serial.println("tank_left=unknown");
}

// ---------------- Commands ----------------
bool parseNumber(const char* s, float& out) {
  if (*s == '\0') return false;
  char* end;
  out = strtof(s, &end);
  return *end == '\0';
}

void handleCommand(char* cmd) {
  // trim and uppercase
  while (*cmd == ' ') cmd++;
  size_t n = strlen(cmd);
  while (n > 0 && cmd[n - 1] == ' ') cmd[--n] = '\0';
  if (n == 0) return;
  for (size_t i = 0; i < n; i++) cmd[i] = toupper((unsigned char)cmd[i]);

  // T,HH:MM:SS
  if (strncmp(cmd, "T,", 2) == 0) {
    int h, m, s;
    char extra;
    if (sscanf(cmd + 2, "%d:%d:%d%c", &h, &m, &s, &extra) == 3 &&
        h >= 0 && h < 24 && m >= 0 && m < 60 && s >= 0 && s < 60) {
      clockBaseSec = (long)h * 3600L + m * 60L + s;
      clockBaseMs  = millis();
      clockSet     = true;
      Serial.printf("# OK clock set to %02d:%02d:%02d\n", h, m, s);
    } else {
      Serial.println("# ERR use T,HH:MM:SS (24-hour)");
    }
    return;
  }

  // F,<seconds>  - flow calibration run
  if (strncmp(cmd, "F,", 2) == 0) {
    float v;
    if (!parseNumber(cmd + 2, v) || v != (int)v || v < F_TEST_MIN_S || v > F_TEST_MAX_S) {
      Serial.printf("# ERR use F,<seconds> with a whole number %d to %d\n", F_TEST_MIN_S, F_TEST_MAX_S);
      return;
    }
    if (pumpIsOn()) { Serial.println("# ERR pump already running"); return; }
    if (tankLow())  { Serial.println("# ERR tank at reserve - refill and send R first"); return; }
    startRun(RUN_TEST, (unsigned long)v * 1000UL);
    Serial.printf("# OK F test: pump ON for %d s - catch the water, then send Q,<ml>\n", (int)v);
    return;
  }

  // Q,<ml>  - measured volume of the last F run
  if (strncmp(cmd, "Q,", 2) == 0) {
    float ml;
    if (!parseNumber(cmd + 2, ml) || ml <= 0) { Serial.println("# ERR use Q,<ml> with ml > 0"); return; }
    if (pumpIsOn())         { Serial.println("# ERR wait for the pump to stop"); return; }
    if (lastTestRunMs == 0) { Serial.println("# ERR no F run yet - send F,<seconds> first"); return; }
    bool wasCalibrated = flowCalibrated();
    flowMlPerS = ml / ((float)lastTestRunMs / 1000.0);
    prefs.putFloat("flow", flowMlPerS);
    // The F run(s) before the first calibration could not be counted
    if (!wasCalibrated) { tankLeftMl -= ml; if (tankLeftMl < 0) tankLeftMl = 0; saveTankLeft(); }
    Serial.printf("# OK flow = %.2f mL/s (%.1f mL in %lu ms), saved. per-watering run = %lu ms\n",
                  flowMlPerS, ml, lastTestRunMs, wateringLimitMs());
    return;
  }

  // K,<ml>  - tank size
  if (strncmp(cmd, "K,", 2) == 0) {
    float ml;
    if (!parseNumber(cmd + 2, ml) || ml < 50 || ml > 100000) { Serial.println("# ERR use K,<ml> (50 to 100000)"); return; }
    tankSizeMl = ml;
    prefs.putFloat("tank", tankSizeMl);
    if (tankLeftMl > tankSizeMl) { tankLeftMl = tankSizeMl; saveTankLeft(); }
    Serial.printf("# OK tank size = %.0f mL, saved (cap %.0f mL/watering, reserve %.0f mL). Send R after filling.\n",
                  tankSizeMl, capMl(), reserveMl());
    return;
  }

  // R  - tank refilled
  if (strcmp(cmd, "R") == 0) {
    if (pumpIsOn()) runStartTankMl += tankSizeMl - tankLeftMl;   // keep live estimate consistent
    tankLeftMl = tankSizeMl;
    saveTankLeft();
    if (!pumpIsOn() && state == ST_TANK_LOW) settleState();
    Serial.printf("# OK tank refilled: tank_left = %.0f mL, saved\n", tankLeftMl);
    return;
  }

  // M,ON / M,OFF
  if (strcmp(cmd, "M,ON") == 0) {
    if (pumpIsOn()) { Serial.println("# ERR pump already running"); return; }
    if (tankLow())  { Serial.println("# ERR tank at reserve - refill and send R first"); return; }
    mode = MODE_MANUAL_ON;
    startRun(RUN_MANUAL, wateringLimitMs());
    Serial.printf("# OK manual ON, limit %lu ms (returns to AUTO after this watering)\n", runLimitMs);
    return;
  }
  if (strcmp(cmd, "M,OFF") == 0) {
    mode = MODE_MANUAL_OFF;
    if (pumpIsOn()) stopRun("manual OFF");
    settleState();
    Serial.println("# OK manual OFF - pump held off until A");
    return;
  }

  // A  - back to automatic
  if (strcmp(cmd, "A") == 0) {
    mode = MODE_AUTO;
    if (!pumpIsOn() && state != ST_SOAKING) state = ST_IDLE;
    Serial.println("# OK automatic mode");
    return;
  }

  // S  - status
  if (strcmp(cmd, "S") == 0) { printStatus(); return; }

  Serial.printf("# ERR unknown command '%s' (T,HH:MM:SS F,s Q,ml K,ml R M,ON M,OFF A S)\n", cmd);
}

void readSerial() {
  while (Serial.available()) {
    char c = (char)Serial.read();
    if (c == '\n' || c == '\r') {
      cmdBuf[cmdLen] = '\0';
      if (cmdLen > 0) handleCommand(cmdBuf);
      cmdLen = 0;
    } else if (cmdLen < sizeof(cmdBuf) - 1) {
      cmdBuf[cmdLen++] = c;
    }
  }
}

void readSensors() {
  soilRaw     = readAdcAvg(PIN_SOIL);
  moisturePct = rawToMoisture(soilRaw);
  lightRaw    = readAdcAvg(PIN_LDR);
}

// ---------------- Setup / loop ----------------
void setup() {
  // Pump OFF at boot: set level LOW before enabling the output driver
  digitalWrite(PIN_PUMP, LOW);
  pinMode(PIN_PUMP, OUTPUT);

  Serial.begin(115200);

  analogReadResolution(12);
  analogSetPinAttenuation(PIN_SOIL, ADC_11db);
  analogSetPinAttenuation(PIN_LDR, ADC_11db);

  prefs.begin("irrig", false);
  flowMlPerS = prefs.getFloat("flow", 0.0);
  tankSizeMl = prefs.getFloat("tank", DEFAULT_TANK_ML);
  tankLeftMl = prefs.getFloat("left", tankSizeMl);

  unsigned long t0 = millis();
  while (!Serial && millis() - t0 < 2000) { }   // brief wait for USB serial (non-critical)

  Serial.println();
  Serial.println("# Smart Irrigation firmware - ESP32, no Wi-Fi (ADC2 pins in use)");
  Serial.printf("# MAX_PUMP_MS=%lu (TEST MODE), tank=%.0f mL, cap=%.0f mL/watering, reserve=%.0f mL\n",
                MAX_PUMP_MS, tankSizeMl, capMl(), reserveMl());
  if (!flowCalibrated())
    Serial.println("# WARNING flow rate not calibrated: run F,<s> then Q,<ml>. Water columns blank, only MAX_PUMP_MS limits the pump.");
  Serial.println("# Clock unset: send T,HH:MM:SS (12:00-14:00 block ignored until set)");

  readSensors();
  settleState();
  printHeader();
  lastSensorMs = millis();
  lastLogMs    = millis();
}

void loop() {
  readSerial();

  unsigned long now = millis();
  if (now - lastSensorMs >= SENSOR_PERIOD_MS) {
    lastSensorMs = now;
    readSensors();
  }

  controlStep();

  if (now - lastLogMs >= LOG_PERIOD_MS) {
    lastLogMs += LOG_PERIOD_MS;
    printCsvLine();
  }
}
