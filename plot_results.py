# Plot measured soil moisture and pump state from the ESP32 serial log.
#
# 1. Copy the Serial Monitor output into log.csv (lines starting with '#' are ignored)
# 2. Run:  python plot_results.py            (reads log.csv, or data/test_log.csv if there is no log.csv)
#    or :  python plot_results.py mylog.csv
#
# Saves measured_moisture.png and prints the number of pump ON events and
# the total pump ON time. Needs pandas and matplotlib only.
import io
import sys

import matplotlib.pyplot as plt
import pandas as pd

import os

HERE = os.path.dirname(os.path.abspath(__file__))
if len(sys.argv) > 1:
    path = sys.argv[1]
elif os.path.exists("log.csv"):
    path = "log.csv"
else:
    path = os.path.join(HERE, "data", "test_log.csv")   # the bench-test log in this repository

# Keep only CSV lines: drop '#' lines, blank lines and repeated headers (after an ESP32 reset)
header, rows = None, []
with open(path, encoding="utf-8", errors="replace") as f:
    for line in f:
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("time_s,"):
            header = header or line
            continue
        rows.append(line)

if header is None:
    sys.exit(f"No CSV header (time_s,...) found in {path}")

df = pd.read_csv(io.StringIO("\n".join([header] + rows)), on_bad_lines="skip")
for col in ["time_s", "raw_adc", "moisture_pct", "pump"]:
    df[col] = pd.to_numeric(df[col], errors="coerce")
df = df.dropna(subset=["time_s", "moisture_pct", "pump"]).reset_index(drop=True)
if df.empty:
    sys.exit("No data rows found")
df["pump"] = df["pump"].astype(int)

t = df["time_s"] / 60.0

fig, (a1, a2) = plt.subplots(2, 1, figsize=(9, 4.8), sharex=True,
                             gridspec_kw={"height_ratios": [3, 1]})
a1.plot(t, df["moisture_pct"], color="#1F3864", lw=2, label="soil moisture")
a1.axhline(30, color="#2E7D32", ls="--", label="pump ON below 30 %")
a1.axhline(50, color="#C62828", ls="--", label="pump OFF above 50 %")
a1.set_ylabel("Moisture (%)")
a1.set_ylim(0, 100)
a1.set_title("Measured soil moisture and pump state", fontweight="bold", color="#1F3864")
a1.legend(loc="upper right", fontsize=9)
a1.grid(alpha=0.3)

a2.fill_between(t, df["pump"], step="post", color="#2E7D32", alpha=0.6)
a2.set_ylim(0, 1.1)
a2.set_yticks([0, 1])
a2.set_yticklabels(["OFF", "ON"])
a2.set_ylabel("Pump")
a2.set_xlabel("Time (min)")

fig.tight_layout()
fig.savefig("measured_moisture.png", dpi=220)
print("Saved measured_moisture.png")

# Pump ON events = OFF->ON transitions (count a run already ON in the first row too)
pump = df["pump"]
events = int(((pump == 1) & (pump.shift(fill_value=0) == 0)).sum())

# Pump ON time = time until the next sample, summed over rows where the pump is ON
dt = df["time_s"].shift(-1) - df["time_s"]
step = dt[dt > 0].median() if (dt > 0).any() else 1.0
dt = dt.where((dt > 0) & (dt <= 5 * step), step)   # last row / gaps / resets -> typical step
on_time = float((dt * pump).sum())

print("Pump ON events:", events)
print(f"Total pump ON time: {on_time:.1f} s (1 CSV line per second, so +/- 1 s per event)")
