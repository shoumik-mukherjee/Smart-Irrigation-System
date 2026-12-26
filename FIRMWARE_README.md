# Smart Irrigation – Firmware README

Firmware: `smart_irrigation/smart_irrigation.ino`
Board: **ESP32 DevKit V1 (30-pin)**. In Arduino IDE, select **"ESP32 Dev Module"**. Serial: **115200 baud**.

> **Water volume is estimated, not measured.** There is no flow sensor. Every volume
> (`water_round_ml`, `water_total_ml`, `tank_left_ml`) is calculated as
> **pump run time × estimated flow rate**, where you measure the flow rate once with the
> `F` and `Q` commands. If the tank level, tubing or pump voltage changes, calibrate again.

---

## 1. Pin map

| ESP32 pin | Connected to | Notes |
|---|---|---|
| GPIO4  | HW-080 soil moisture sensor **AO** | ADC2, average of 20 samples, 12-bit, ADC_11db |
| GPIO15 | LDR module (4-pin) **AO** | ADC2, logged as `light_raw` only. Not used for control |
| GPIO23 | Dual-MOSFET trigger module **TRIG** | HIGH = pump ON, LOW = pump OFF |
| 3V3    | VCC of soil sensor and LDR module | |
| GND    | GND of sensors, MOSFET module and the 12 V adapter (−) | common ground |

## 2. Wiring summary

- Both sensors get power from the ESP32 **3V3** pin. All grounds are connected together.
- The pump runs from its **own 12 V adapter** through the MOSFET module. The 12 V supply goes to the module's input. The pump connects to the module's output. The ESP32 drives only the TRIG input.
- GPIO4 and GPIO15 are **ADC2** pins. ADC2 can't be read while Wi-Fi is on, so the firmware **never uses Wi-Fi**.
- At boot the firmware writes GPIO23 LOW *before* setting it as an output, so the pump stays OFF during start-up.

## 3. Control logic

| Rule | Value |
|---|---|
| Pump ON (auto) | moisture < 30 % |
| Pump OFF (auto) | moisture > 50 %, **or** per-watering limit reached, **or** tank reserve reached, **or** 12:00 reached |
| Soak after each watering | 60 s, then check again |
| No-watering window | 12:00–14:00 local time. Auto watering never starts, and a running auto watering stops at 12:00. Ignored until the clock is set |
| Per-watering limit | the shorter of `MAX_PUMP_MS` (**3000 ms, TEST MODE**) and (10 % of tank size ÷ flow rate) |
| Tank reserve | 10 % of tank size. At or below this the state is `TANK_LOW` and the pump won't run. A running pump stops immediately |
| Before flow calibration | only `MAX_PUMP_MS` limits a watering. Water columns are blank, and the tank reserve can't be checked |

Soil calibration: raw 4095 (probe in air) = 0 %, raw 850 (probe in water) = 100 %. Values between are linear and clipped to 0–100 %.

Settings you can change in the code (all near the top of the `.ino`): `MAX_PUMP_MS`, `PER_WATERING_CAP_FRACTION`, `TANK_RESERVE_FRACTION`, `SOAK_MS`, `MOISTURE_ON_PCT`, `MOISTURE_OFF_PCT`.
To leave test mode, raise `MAX_PUMP_MS`. The 10 %-of-tank cap still applies.

Flow rate, tank size and tank_left are saved in ESP32 flash (Preferences). They survive a restart or re-upload. The clock and `water_total_ml` don't survive and start again at power-up.

## 4. Serial commands

Type a command in the Serial Monitor (set line ending to **Newline** or **Both NL & CR**). Commands aren't case-sensitive. Every command gets one reply line starting with `#`. An unknown command gets a `# ERR ...` line.

| Command | Action |
|---|---|
| `T,HH:MM:SS` | Set the clock (24-hour), e.g. `T,09:30:00`. The ESP32 keeps time with `millis()` after that |
| `F,<s>` | Flow test: run the pump for exactly `<s>` seconds (whole number 1–10). Not limited by `MAX_PUMP_MS`, but still stops at the tank reserve |
| `Q,<ml>` | Enter the volume (mL) caught during the last `F` run. The firmware computes and saves the flow rate (mL/s) |
| `K,<ml>` | Set tank size in mL (e.g. `K,500`, `K,1000`) and save it. Default is 1000 |
| `R` | Tank refilled: tank_left = tank size (saved) |
| `M,ON` | Manual watering now, even during 12:00–14:00. Still limited by the per-watering limit and the tank reserve. Moisture is not checked. After this one watering the mode returns to `AUTO` and a 60 s soak starts |
| `M,OFF` | Pump OFF at once and held OFF until `A` |
| `A` | Back to automatic mode |
| `S` | Print one `# STATUS` line: mode, state, clock, flow rate, tank size, tank_left |

Other `#` lines the firmware prints on its own: start-up information, the "flow not calibrated" warning (once at start-up), and `# PUMP ON ...` / `# PUMP OFF (reason) ...` events.

## 5. CSV output (one line per second)

```
time_s,raw_adc,moisture_pct,pump,state,mode,clock,light_raw,water_round_ml,water_total_ml,tank_left_ml
```

| Column | Meaning |
|---|---|
| `time_s` | seconds since ESP32 power-up |
| `raw_adc` | soil sensor raw ADC (0–4095, average of 20) |
| `moisture_pct` | soil moisture in % (1 decimal) |
| `pump` | 1 = ON, 0 = OFF |
| `state` | `IDLE` / `WATERING` / `SOAKING` / `BLOCKED_TIME` / `TANK_LOW` |
| `mode` | `AUTO` / `MANUAL_ON` / `MANUAL_OFF` |
| `clock` | `HH:MM:SS`, or `unset` |
| `light_raw` | LDR raw ADC (0–4095, average of 20), logged only |
| `water_round_ml` | estimated water of the current/last pump run |
| `water_total_ml` | estimated water pumped since power-up |
| `tank_left_ml` | estimated water left in the tank |

The last three columns are blank until the flow rate has been calibrated.
The first four columns must keep these exact names because `plot_results.py` uses them.

---

## 6. Step-by-step test procedure

Upload `smart_irrigation.ino` (board "ESP32 Dev Module"). Open the Serial Monitor at **115200** with line ending **Newline**.

### (a) Set the clock
1. Read the time on your laptop.
2. Send, e.g., `T,10:15:00`. Reply: `# OK clock set to 10:15:00`.
3. The `clock` column now counts up. Send `S` to check.

### (b) Calibrate the flow with F and Q
1. Send `M,OFF` so automatic watering doesn't start during calibration.
2. Fill the tank and put the pump outlet into an empty **measuring cup**.
3. Send `F,5`. The pump runs exactly 5 s.
4. Read the volume in the cup, e.g. 42 mL, and send `Q,42`.
   Reply: `# OK flow = 8.40 mL/s ... saved`.
5. Optional: repeat 2–3 times and use the last result. Each `Q` uses the most recent `F` run.
6. The flow rate is now saved and the water columns show values. The startup warning won't appear again.

### (c) Set the tank size and refill
1. Send `K,1000` for a 1 L tank or `K,500` for a 0.5 L tank. The reply shows the per-watering cap and reserve.
2. Fill the tank and send `R`. tank_left = tank size.
3. Send `S` to confirm. Send `R` again after every refill.

### (d) Test automatic mode
1. Send `A` (mode = AUTO). Put the probe in **dry soil or air**. When moisture is < 30 % → `# PUMP ON (auto)`, state `WATERING`.
2. The pump stops at the per-watering limit (3 s in test mode) or when moisture > 50 %. The state becomes `SOAKING` for 60 s.
3. After the soak, if moisture is still < 30 % it waters again. Otherwise the state is `IDLE`.
4. Put the probe in **wet soil/water** (> 50 %). The pump stays OFF.
5. Check that `tank_left_ml` goes down after each run. When it reaches 10 % of the tank size, the state becomes `TANK_LOW` and the pump won't run. Send `R` after refilling.
6. Manual override: `M,ON` runs one limited watering. `M,OFF` holds the pump off. `A` returns to auto.

### (e) Test the 12:00–14:00 block
1. Keep the probe dry (< 30 %) and mode `AUTO`.
2. Send `T,11:59:30`. The pump may water normally for the next 30 s.
3. At `12:00:00` a running auto watering stops (`# PUMP OFF (12:00-14:00 no-watering window)`). The state shows `BLOCKED_TIME` (after any 60 s soak) and auto watering doesn't start.
4. Send `M,ON`. The manual watering still works inside the window.
5. Send `T,14:00:00`. Auto watering resumes based on soil moisture.
6. Set the real time again with `T,HH:MM:SS`.

### (f) Make the graph
1. Log a run in Serial Monitor. Select all the output and copy it into a text file called `log.csv` in the same folder as `plot_results.py`. Header and `#` lines can stay. They are ignored.
2. Install the libraries once: `pip install pandas matplotlib`.
3. Run `python plot_results.py` (or `python plot_results.py mylog.csv`). Without `log.csv` it plots the bench-test log `data/test_log.csv`.
4. Output: `measured_moisture.png` (moisture vs time with dashed 30 % and 50 % lines, pump state underneath). The console shows the number of pump ON events and the total pump ON time.

Turn **off** "Show timestamp" in the Serial Monitor before copying, so the lines start with the CSV data.

## Automated tests (need the board on USB)

- `python test_firmware.py COM16` - 12-step bench test; writes `data/test_log.csv` and `data/test_report.txt`.
- `python real_test.py` - real plant-pot test; writes `data/real_test_log.csv`, `data/real_test_rounds.csv` and `data/real_test_report.txt`.

Both need `pip install pyserial`. Running them again overwrites the files in `data/`.
