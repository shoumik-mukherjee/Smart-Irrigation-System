# Smart Irrigation System (ESP32, soil-moisture controlled)

A low-cost automatic watering system for one plant pot, built as a PBL project (RVCE, ECE, 3rd semester).
An ESP32 reads a resistive soil-moisture probe and switches a 12 V pump through a dual-MOSFET module
when the soil is dry. It stops when the soil is wet or after a safety time limit, and it estimates the
water used. A laptop sets the clock over USB and receives one CSV line per second. An offline browser
dashboard (with a 3D digital twin) shows the data, replays logs and simulates the control logic.

![Dashboard - Simulate tab with the pump ON](report_assets/dashboard_simulate_pump_on.png)

## Hardware

- ESP32 DevKit V1 (30-pin), powered and logged over USB
- HW-080 resistive soil-moisture sensor (probe + comparator board), 3.3 V
- LDR light-sensor module (4-pin), 3.3 V. Its value is logged only and not used for control.
- Dual-MOSFET trigger module, switching the pump
- 12 V DC submersible pump with its own 12 V adapter
- Steel tumbler used as a 1 L water tank, tube to the pot, breadboard and jumper wires

### Pin map

| ESP32 pin | Connected to | Notes |
|---|---|---|
| GPIO4  | HW-080 soil sensor AO | ADC2, average of 20 samples, 12-bit |
| GPIO15 | LDR module AO | ADC2, logged as `light_raw` only |
| GPIO23 | MOSFET module TRIG | HIGH = pump ON; written LOW before it becomes an output (pump OFF at boot) |
| 3V3 | VCC of soil sensor and LDR module | |
| GND | sensors, MOSFET module, 12 V adapter (-) | common ground |
| (12 V adapter) | MOSFET module VIN+ / VIN-, OUT+ / OUT- to the pump | pump supply only |

GPIO4 and GPIO15 are ADC2 pins, which cannot be read while Wi-Fi is on, so the firmware does not use Wi-Fi.

## Control logic

- Soil calibration: raw 4095 in dry air = 0 %, raw about 850 in water = 100 %.
- **Pump ON below 30 %, OFF above 50 %.** The gap (hysteresis) stops the pump from switching rapidly around one value.
- **3 s maximum per watering** (test mode), and at most 10 % of the tank per watering.
- **60 s soak** after every watering, so the probe sees the water before the next decision.
- **No automatic watering 12:00-14:00.** The clock comes from the laptop (`T,HH:MM:SS`). A watering that is still running at 12:00 stops.
- **10 % tank reserve.** The tank level is estimated (calibrated flow rate x pump time). Automatic watering stops at the reserve (state `TANK_LOW`) until the tank is refilled and `R` is sent.
- Serial commands (115200 baud): `M,ON` (one manual watering, still limited), `M,OFF` (hold OFF), `A` (automatic), `S` (status), `T` (clock), `F`/`Q` (flow calibration), `K` (tank size), `R` (refilled).
- States: `IDLE`, `WATERING`, `SOAKING`, `BLOCKED_TIME`, `TANK_LOW`.

**Water volumes are estimates.** There is no flow sensor. The flow rate is estimated (9.00 mL/s, from about 27 mL in a timed 3 s run), so one 3 s watering is about 27 mL.

Full details: [FIRMWARE_README.md](FIRMWARE_README.md).

## Flash the firmware

1. Install the Arduino IDE and the **esp32** board package (Boards Manager). No extra libraries are needed; `Preferences.h` comes with the ESP32 core.
2. Open `smart_irrigation/smart_irrigation.ino`, select the board **ESP32 Dev Module** and the ESP32's COM port, then click Upload.
3. Open the Serial Monitor at **115200** baud with line ending **Newline**. Send `T,HH:MM:SS` to set the clock (the dashboard does this automatically).

## Run the dashboard

Double-click `start_dashboard.bat` (Windows; needs Python). It serves `dashboard/` on `http://localhost:8000` and opens Chrome or Edge. The dashboard works fully offline, because all libraries and fonts are in `dashboard/vendor/`.

- **Simulate:** the firmware logic running in the browser at 1x-600x, always labelled SIMULATION.
- **Live:** connects to the board over Web Serial (Chrome/Edge). **Replay a log** plays `test_log.csv` through the same view.
- **History & Export:** graphs, summary, time-range selector, PNG/CSV export.
- **Settings**, **Events & Alerts**, and **How it works** (an animated flowchart that follows the active source).
- Presentation mode: press **P**.

Details: [DASHBOARD_README.md](DASHBOARD_README.md).

## Test results

| Test | Result |
|---|---|
| Bench test (`test_firmware.py`, board on USB, log in `data/`) | All 12 bench steps passed (step g confirmed by visual check). |
| Real plant-pot test (`real_test.py`, log in `data/`) | The moist soil read 70.3-72.9 % and the pump correctly stayed OFF. The later sudden drop to 28.4 % and the 0.0 % reading (raw 4095, as in air) came from the probe losing contact with the soil, not from drying, and the test was stopped. A natural dry-down cycle from above 50 % to below 30 % was not observed within the test period. |
| Dashboard simulator vs firmware rules (`node dashboard/tests/sim.test.mjs`) | 11/11 |
| CSV parsing and summary (`node dashboard/tests/csv.test.mjs`) | 4/4 |
| Browser smoke test, headless Chrome (`node dashboard/tests/smoke.mjs`) | 58/58 (60/60 with `--report-assets`, which adds the two report-screenshot checks); no console errors, no external requests |

Note on step g: `data/test_report.txt` is the unedited script output. It shows step g as FAIL because the probe was already dry and watering had started before the operator pressed Enter. The 3000 ms watering itself is recorded in the same line and in `data/test_log.csv`, and it was confirmed visually.

Plot the bench-test log: `python plot_results.py` (needs pandas and matplotlib). Without a `log.csv` it reads `data/test_log.csv` and saves `measured_moisture.png`.

## Folder structure

```
smart_irrigation/smart_irrigation.ino   ESP32 firmware
plot_results.py                         plot moisture + pump state from a log
test_firmware.py                        automated 12-step bench test over USB (pyserial)
real_test.py                            real plant-pot test over USB (pyserial)
data/                                   test_log.csv, test_report.txt, real_test_log.csv, real_test_rounds.csv
dashboard/                              offline browser dashboard (HTML/CSS/JS, vendor libraries, tests/)
start_dashboard.bat                     starts a local server and opens the dashboard
report_assets/                          figures and dashboard screenshots (compare/: before/after)
docs/                                   final report, poster and presentation (+ PDFs)
FIRMWARE_README.md, DASHBOARD_README.md
```
