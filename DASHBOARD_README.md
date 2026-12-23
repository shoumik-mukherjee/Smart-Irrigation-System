# Smart Irrigation - Dashboard

A browser dashboard for the ESP32 smart-irrigation board. It runs fully offline (no internet, no Wi-Fi):
plain HTML/CSS/JavaScript in `dashboard/`, with Three.js, Chart.js, Lucide icons and the two fonts
(Fraunces, Figtree) stored in `dashboard/vendor/`. There is no build step.

## Start it

1. Double-click **`start_dashboard.bat`**. It serves `dashboard/` on `http://localhost:8000` with
   `python -m http.server` and opens Chrome (or Edge). Keep the minimised server window open.
2. To talk to the board: open the **Live** tab, choose **USB board**, click **Connect**, and pick the
   ESP32's port (CP210x, the COM16 board). Close the Arduino Serial Monitor first - only one program can use the port.

Web Serial only works in Chrome/Edge and only from `localhost`, which is why the .bat file runs a
local server instead of opening `index.html` directly.

## Tabs

| Tab | What it does |
|-----|--------------|
| **Simulate** | Runs a JavaScript copy of the firmware control logic (30 % / 50 % hysteresis, 3000 ms max per watering, 60 s soak, no auto watering 12:00-14:00, 10 % per-watering cap, 10 % tank reserve, M,ON / M,OFF / A / R). Speed 1x-600x, pause/reset, sliders for moisture, time of day and light. Always labelled SIMULATION. |
| **Live** | Web Serial at 115200 baud. Sends `T,HH:MM:SS` (laptop time) automatically after connecting and again if the board restarts. Cards for moisture, pump, state, mode, light, tank left, water used this session and clock. Graphs: moisture with the 30/50 % bands and pump-ON periods, and light. Buttons M,ON / M,OFF / A / S. **Download log** saves the exact firmware CSV (header + rows + `#` lines). **Replay a log** plays a saved CSV (e.g. `test_log.csv`) through the same view, labelled REPLAY. |
| **History & Export** | Open a saved log (`#` lines skipped). Graphs of moisture with thresholds, pump events, light and tank level; summary (waterings, pump ON time, estimated water, min/max/avg moisture). PNG per graph and the summary as CSV. |
| **Settings** | Board: tank size (K), refill (R), flow calibration (F test then Q), clock sync (T), status (S). Thresholds are shown read-only, taken from `smart_irrigation.ino` (the firmware does not report them). Simulator settings are editable. Display options: LDR direction, 3D quality. |
| **Events & Alerts** | Timeline of everything (watering, soak, 12-2 pm block, manual, tank, connection), filter by type and source. Alerts: tank low, pump ON longer than 5 s (with a Stop button in Live), sensor jumping to 0 %, connection lost / no data. |
| **How it works** | Animated flowchart of the firmware decisions in their real order (read sensors -> ESP32 -> manual command? -> tank above 10 %? -> 12:00-14:00? -> soil below 30 %? -> MOSFET ON -> pump -> stop at > 50 % or 3 s -> 60 s soak -> read again). The highlighted path follows the active source (Simulate, Live or Replay). Also: block diagram, wiring table, state diagram, hysteresis graph, 24 h timeline with the 12:00-14:00 block. |

**3D digital twin** (Simulate and Live): a bench on a table - steel tumbler tank (cut away so the
12 V pump inside is visible) on the left, terracotta pot with plant and probe in the centre, breadboard
with ESP32, HW-080 board, LDR module, MOSFET module and 12 V adapter on the right. Only the real
connections are wired (red 12 V, black GND, orange 3V3, green GPIO4, purple GPIO15, yellow GPIO23).
While the pump is ON, blue water fills the pipe and falls into the pot with a splash, and the soil
darkens where it lands. The tank level follows `tank_left_ml`, the soil colour follows moisture, and
lighting follows the LDR value and the clock. Hover over a part for a label; drag to rotate and scroll
to zoom; the reset button moves smoothly back to the default view. If the frame rate stays low it
switches to a lighter mode automatically (Settings, 3D quality).

**Presentation mode** (header button or key **P**, **Esc** to leave): the 3D view full screen with
the moisture, pump, mode and tank cards and the current state in large text for a projector.

**Other details:** the sensor cards colour the moisture value by zone (below 30 % dry, 30-50 % ok,
above 50 % wet) and flash briefly when a value changes. Tank level and water used are marked
"estimated". The Light card shows the raw ADC value only, because the LDR is not calibrated.
History has a time-range selector (drag on the strip; double-click for the whole log) and can overlay
pump events, light or tank level on the moisture graph. The 3D view has preset views (tank, pot,
electronics, top), a glow on the pump while it runs, a warning ring when the tank is below 20 %, dry
cracks on the soil, and a pulse on the probe and ESP32 for each new reading. It stops rendering when
the browser tab is hidden or the view is scrolled away.

**Water volumes are estimates.** There is no flow sensor: volume = calibrated flow rate (9.00 mL/s,
estimated from a timed 3 s run) x pump ON time.

## Files

```
dashboard/
  index.html            page skeleton (6 tabs)
  css/                  tokens, base, components, tabs, polish (visual layer)
  js/firmware.js        firmware constants, CSV columns, commands, pins (copied from the .ino)
  js/csv.js             CSV parsing, summary
  js/store.js           data channel (one per source) + event bus
  js/events.js          event/alert detection
  js/sources/           simulator.js, serial.js (Web Serial), replay.js
  js/charts.js          Chart.js wrappers (threshold bands, pump periods, PNG export)
  js/twin/              Three.js scene + models
  js/tabs/              one module per tab
  js/present.js         presentation mode
  js/motion.js          reveal, header shrink, number tweens, control tooltips
  assets/logs/test_log.csv   sample log for Replay / History
  vendor/               three, chart.js, lucide, fonts (+ licences, VERSIONS.txt)
  tests/                sim.test.mjs, csv.test.mjs, smoke.mjs (headless Chrome)
```

## Tests (Node 18+ and Chrome)

```
cd dashboard
node tests/sim.test.mjs      # simulator vs firmware rules, 48 simulated hours
node tests/csv.test.mjs      # parses test_log.csv, checks the summary against the firmware lines
node tests/smoke.mjs         # headless Chrome: every tab at 1366x768 and 1920x1080 (overflow, and a
                             # layout check for overlapping/clipped text and lines crossing text),
                             # motion and reduced-motion checks, tab indicator, connection pill,
                             # flowchart sync, presentation mode (both sizes), 600x simulation,
                             # replay of test_log.csv, History range/compare and export
node tests/smoke.mjs --report-assets ../report_assets   # also re-takes the report screenshots
```

Results of the last run: simulator 11/11, CSV 4/4, browser 58/58, or 60/60 with `--report-assets` (no console errors or warnings,
no external requests).

Frame rate of the 3D view while water flows: 60 fps at 1920x1080 and 1366x768 in Chrome on this
laptop's Intel Arc GPU (high quality, the display refresh limit). The headless test uses software
rendering and runs at about 10 fps, which is not representative.

Motion is restrained (150-400 ms, ease-out, transform/opacity only; the flowchart's moving dashes
use SVG stroke-dashoffset) and switched off when the system asks for reduced motion.

## What still needs the real board

- Connecting over Web Serial (port chooser, 115200 baud) and the automatic clock sync after connecting.
- Whether opening the port resets the ESP32 on this laptop (the dashboard turns DTR/RTS off; if the board
  still restarts, the clock is sent again automatically).
- Manual buttons, K / R / F / Q / S from Settings, and the "connection lost" alert when the cable is pulled.
- The LDR direction (whether a higher raw value means darker); this setting drives the 3D lighting and the simulator.
- The "connecting" and "connected" states of the header indicator, and the flowchart following real board data.
