# Real-life plant-pot test for smart_irrigation.ino
#
#   python real_test.py [COMPORT]        (default COM16)
#
# Logs every received line to data/real_test_log.csv, detects watering rounds
# (real_test_rounds.csv), runs the demo checks, asks three questions and
# writes real_test_report.txt. Water volumes are ESTIMATES (flow x pump time).
#
# Safety (own thread): pump=1 for more than 5 s in a row, or no data for more
# than 5 s while the pump is ON -> M,OFF and the test stops.
# Tank: tank_left < 200 mL -> M,OFF, refill prompt, then R and A.
import csv
import os
import queue
import re
import sys
import threading
import time

import serial

# Optional settings (defaults = the normal real-life test):
#   --prefix NAME        files NAME_log.csv, NAME_rounds.csv, NAME_report.txt (default real_test)
#   --rounds N           end the automatic phase after N rounds (default 12)
#   --thresholds ON,OFF  firmware thresholds, used for report/hints (default 30,50)
#   --end-above P        end when moisture > P % (after the current round's soak);
#                        replaces the "15 min IDLE above OFF %" end condition
#   --no-demo            skip demo checks, questions and the photo reminder
args = sys.argv[1:]


def opt(name, default=None, flag=False):
    if name not in args:
        return default
    i = args.index(name)
    if flag:
        args.pop(i)
        return True
    val = args[i + 1]
    del args[i:i + 2]
    return val


PREFIX = opt("--prefix", "real_test")
MAX_ROUNDS = int(opt("--rounds", "12"))
DRY_PCT, WET_PCT = (float(x) for x in opt("--thresholds", "30,50").split(","))
END_ABOVE = opt("--end-above")
END_ABOVE = float(END_ABOVE) if END_ABOVE is not None else None
NO_DEMO = opt("--no-demo", False, flag=True)
PORT = args[0] if args else "COM16"

BAUD = 115200
DATA_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data")   # logs and reports live in data/
os.makedirs(DATA_DIR, exist_ok=True)
LOG_FILE = os.path.join(DATA_DIR, f"{PREFIX}_log.csv")
ROUNDS_FILE = os.path.join(DATA_DIR, f"{PREFIX}_rounds.csv")
REPORT_FILE = os.path.join(DATA_DIR, f"{PREFIX}_report.txt")
HEADER = ("time_s,raw_adc,moisture_pct,pump,state,mode,clock,light_raw,"
          "water_round_ml,water_total_ml,tank_left_ml")
COLS = HEADER.split(",")
SAFETY_S = 5.0
TANK_REFILL_ML = 200.0
WET_HOLD_S = 15 * 60
SOAK_S = 60

lock = threading.RLock()
write_lock = threading.Lock()
outq = queue.Queue()
rows = []                       # (host_time, row)
hashes = []                     # (host_time, line)
header_seen = threading.Event()
stop = threading.Event()
quiet = threading.Event()       # pauses the 5 s live status during prompts
safety = {"streak_start": None, "last_row_t": None, "last_pump": 0, "tripped": False}
ser = None
logf = None

tracking = threading.Event()    # round detection active (automatic phase only)
rounds = []                     # completed rounds (dicts)
cur = None                      # round in progress
ROUND_FIELDS = ["round", "clock_start", "moisture_before_pct", "pump_on_s", "water_ml",
                "moisture_end_soak_pct", "tank_left_ml"]
rep = {"start": time.strftime("%Y-%m-%d %H:%M:%S"), "end": None, "status": None, "flow": None,
       "end_reason": None, "demo": [], "answers": [], "refills": 0, "notes": [],
       "auto_t0": None, "auto_t1": None, "demo_water_ms": 0}


# ---------------------------------------------------------------- console
def disable_quickedit():
    if os.name != "nt":
        return
    try:
        import ctypes
        k = ctypes.windll.kernel32
        h = k.GetStdHandle(-10)
        mode = ctypes.c_uint32()
        if k.GetConsoleMode(h, ctypes.byref(mode)):
            k.SetConsoleMode(h, (mode.value | 0x80) & ~0x40)
    except Exception:
        pass


def out(msg=""):
    outq.put(msg)


def printer():
    while True:
        msg = outq.get()
        print(msg, flush=True)
        outq.task_done()


def ask(prompt):
    quiet.set()
    outq.join()
    try:
        return input(prompt)
    finally:
        quiet.clear()


def pause(msg):
    ask(f"\n{'*' * 72}\n>>> {msg}\n{'*' * 72}\n")
    out("    ...continuing")


def banner(title):
    out("\n" + "=" * 72)
    out(title)
    out("=" * 72)


# ---------------------------------------------------------------- serial
def log_line(line):
    with lock:
        if logf and not logf.closed:
            logf.write(line + "\n")
            logf.flush()


def send(cmd, note=""):
    log_line(f"# >> {cmd}{note}")
    with write_lock:
        ser.write((cmd + "\n").encode())
        ser.flush()
    out(f"   >> {cmd}{note}")


def fnum(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def clock_s(r):
    try:
        h, m, s = (int(x) for x in r["clock"].split(":"))
        return h * 3600 + m * 60 + s
    except (ValueError, KeyError):
        return None


# ---- round detection (runs in the reader thread, in serial order)
def finalize_round():
    global cur
    c = cur
    cur = None
    if c is None:
        return
    row = {
        "round": len(rounds) + 1,
        "clock_start": c.get("clock_start") or "?",
        "moisture_before_pct": c.get("moist_before"),
        "pump_on_s": round(c["ms"] / 1000.0, 2) if c.get("ms") is not None else None,
        "water_ml": c.get("water"),
        "moisture_end_soak_pct": c.get("moist_end"),
        "tank_left_ml": c.get("tank_left"),
    }
    rounds.append(row)
    with open(ROUNDS_FILE, "a", newline="", encoding="utf-8") as f:
        csv.DictWriter(f, fieldnames=ROUND_FIELDS).writerow(row)
    out(f"   ROUND {row['round']:>2} | start {row['clock_start']} | before {row['moisture_before_pct']}% | "
        f"ON {row['pump_on_s']} s | water {row['water_ml']} mL | end of soak "
        f"{row['moisture_end_soak_pct']}% | tank_left {row['tank_left_ml']} mL")


def track_hash(line):
    global cur
    if not tracking.is_set():
        return
    m = re.match(r"^# PUMP ON \((\w+)\) moisture ([\d.]+)%", line)
    if m:
        if cur is not None:
            finalize_round()
        cur = {"moist_before": float(m.group(2)), "phase": "watering"}
        return
    m = re.match(r"^# PUMP OFF \((.*)\) after (\d+) ms", line)
    if m and cur is not None:
        cur["ms"] = int(m.group(2))
        cur["reason"] = m.group(1)


def track_row(r):
    global cur
    if not tracking.is_set():
        return
    if r["pump"] == 1:
        if cur is None:                                 # missed the '# PUMP ON' line
            prev = rows[-2][1]["moisture_pct"] if len(rows) > 1 else None
            cur = {"moist_before": prev, "phase": "watering"}
        cur.setdefault("clock_start", r["clock"])
        return
    if cur is None:
        return
    if cur["phase"] == "watering":
        cur["phase"] = "soaking"
        cur["off_t"] = time.time()
        cur["water"] = fnum(r["water_round_ml"])
        cur["tank_left"] = fnum(r["tank_left_ml"])
        cur["moist_end"] = r["moisture_pct"]
        if r["state"] != "SOAKING":
            finalize_round()
        return
    if r["state"] == "SOAKING":
        cur["moist_end"] = r["moisture_pct"]
    else:
        finalize_round()


def handle_line(line):
    now = time.time()
    if not header_seen.is_set():
        if line == HEADER:
            header_seen.set()
            log_line(line)
        return
    log_line(line)
    if line.startswith("#"):
        with lock:
            hashes.append((now, line))
            track_hash(line)
        out("   " + line)
        return
    parts = line.split(",")
    if len(parts) != len(COLS) or not parts[0].isdigit():
        return
    r = dict(zip(COLS, parts))
    try:
        r["pump"] = int(r["pump"])
        r["moisture_pct"] = float(r["moisture_pct"])
    except ValueError:
        return
    with lock:
        rows.append((now, r))
        safety["last_row_t"] = now
        safety["last_pump"] = r["pump"]
        if r["pump"] == 1:
            if safety["streak_start"] is None:
                safety["streak_start"] = now
        else:
            safety["streak_start"] = None
        track_row(r)


def reader():
    buf = b""
    while not stop.is_set():
        try:
            data = ser.read(256)
        except serial.SerialException as e:
            out(f"Serial error: {e}")
            stop.set()
            break
        if data:
            buf += data
            while b"\n" in buf:
                raw, buf = buf.split(b"\n", 1)
                line = raw.decode("utf-8", "replace").strip()
                if line:
                    handle_line(line)


def watchdog():
    while not stop.is_set():
        now = time.time()
        with lock:
            start = safety["streak_start"]
            stale = (safety["last_pump"] == 1 and safety["last_row_t"] is not None
                     and now - safety["last_row_t"] > SAFETY_S)
            trip = ((start is not None and now - start > SAFETY_S) or stale) and not safety["tripped"]
            if trip:
                safety["tripped"] = True
                safety["streak_start"] = None
                safety["last_pump"] = 0
        if trip:
            try:
                send("M,OFF", " (SAFETY)")
            except Exception as e:
                out(f"!!! could not send M,OFF: {e}")
            out("\n" + "!" * 72)
            out("!!! SAFETY STOP: pump was ON for more than 5 s (or data stopped while ON).")
            out("!!! M,OFF sent. The test is stopping. Check the pump and wiring.")
            out("!" * 72)
        time.sleep(0.2)


def live_status():
    while not stop.is_set():
        time.sleep(5)
        if quiet.is_set():
            continue
        r = last_row()
        if r:
            out(f"[{time.strftime('%H:%M:%S')}] clock {r['clock']} | moisture {r['moisture_pct']:5.1f}% | "
                f"{r['state']:<12} | pump {r['pump']} | tank_left {r['tank_left_ml'] or '-'} mL "
                f"| rounds {len(rounds)}")


# ---------------------------------------------------------------- helpers
def last_row():
    with lock:
        return rows[-1][1] if rows else None


def wait_hash(pattern, since, timeout):
    end = time.time() + timeout
    while time.time() < end:
        with lock:
            for t, line in hashes:
                if t > since:
                    m = re.search(pattern, line)
                    if m:
                        return t, m
        time.sleep(0.05)
    return None, None


def wait_row(pred, since, timeout):
    end = time.time() + timeout
    while time.time() < end:
        with lock:
            for t, r in rows:
                if t > since and pred(r):
                    return t, r
        time.sleep(0.05)
    return None, None


def cmd(c, ack, timeout=3, note=""):
    t = time.time()
    send(c, note)
    ta, m = wait_hash(ack, t, timeout)
    if not ta:
        out(f"   (no reply matching '{ack}' to {c})")
    return ta, m


def pc_time():
    return time.strftime("%H:%M:%S")


# ---------------------------------------------------------------- phases
def setup():
    banner("SETUP")
    cmd("M,OFF", r"^# OK manual OFF")
    cmd(f"T,{pc_time()}", r"^# OK clock set")
    cmd("K,1000", r"^# OK tank size")
    cmd("R", r"^# OK tank refilled")
    ta, m = cmd("S", r"^# STATUS.*")
    rep["status"] = m.group(0) if ta else "(no status line)"
    mf = re.search(r"flow=([\d.]+) mL/s", rep["status"])
    rep["flow"] = float(mf.group(1)) if mf else None
    out("\nSTATUS: " + rep["status"])
    if not rep["flow"]:
        out("!!! Flow rate is NOT calibrated - water columns will be blank. "
            "Calibrate with F/Q (see FIRMWARE_README.md) for volume estimates.")
    pause("CHECK: probe in pot soil, outlet taped over the soil, pump underwater in a full 1 L bottle,\n"
          ">>> 12V adapter plugged in. Press Enter to start.")


def refill():
    rep["refills"] += 1
    send("M,OFF", " (tank_left below 200 mL)")
    pause("REFILL BOTTLE TO 1 L, press Enter")
    cmd("R", r"^# OK tank refilled")
    ta, _ = cmd("A", r"^# OK automatic mode")
    wait_row(lambda r: True, ta or time.time(), 3)     # fresh row, so the old low value isn't re-used


def read_q(state):
    """Non-blocking check for 'q' + Enter (Windows console)."""
    if os.name != "nt":
        return False
    import msvcrt
    while msvcrt.kbhit():
        ch = msvcrt.getwch()
        msvcrt.putwch("\n" if ch == "\r" else ch)
        if ch in "\r\n":
            typed, state["buf"] = state["buf"].strip().lower(), ""
            if typed == "q":
                return True
        elif ch == "\b":
            state["buf"] = state["buf"][:-1]
        else:
            state["buf"] += ch
    return False


def auto_phase():
    banner("AUTOMATIC PHASE  (type q and Enter at any time to end it)")
    with open(ROUNDS_FILE, "w", newline="", encoding="utf-8") as f:
        csv.DictWriter(f, fieldnames=ROUND_FIELDS).writeheader()
    tracking.set()
    ta, _ = cmd("A", r"^# OK automatic mode")
    rep["auto_t0"] = ta or time.time()
    wet_since, mid_since, mid_hint, above_seen = None, None, False, False
    keys = {"buf": ""}
    if END_ABOVE is not None:
        out(f"   End conditions: {MAX_ROUNDS} rounds, moisture above {END_ABOVE:g} %, or q + Enter. "
            f"Firmware waters below {DRY_PCT:g} % and stops above {WET_PCT:g} %.")
    last_seen = 0
    while True:
        if safety["tripped"]:
            rep["end_reason"] = "SAFETY STOP (pump ON > 5 s or data stopped while ON)"
            break
        if stop.is_set():
            rep["end_reason"] = "serial connection lost"
            break
        if read_q(keys):
            rep["end_reason"] = "stopped by you (q)"
            break
        with lock:
            new = rows[last_seen:]
            last_seen = len(rows)
            soaking_round = cur is not None and cur.get("phase") == "soaking"
            off_t = cur.get("off_t") if cur else None
            n_done = len(rounds)
        for t, r in new:
            if END_ABOVE is not None and r["moisture_pct"] > END_ABOVE and not above_seen:
                above_seen = True
                out(f"   moisture {r['moisture_pct']}% > {END_ABOVE:g} % - ending after the current round's soak")
            if r["state"] == "IDLE" and r["moisture_pct"] > WET_PCT:
                wet_since = wet_since or t
            else:
                wet_since = None
            if r["state"] == "IDLE" and DRY_PCT <= r["moisture_pct"] <= WET_PCT:
                mid_since = mid_since or t
            else:
                mid_since, mid_hint = None, False
        r = last_row()
        now = time.time()
        # tank low
        if r and fnum(r["tank_left_ml"]) is not None and fnum(r["tank_left_ml"]) < TANK_REFILL_ML:
            refill()
            continue
        # moisture above END_ABOVE: end once no round is running (or its soak is about to end)
        if above_seen and (cur is None or (soaking_round and off_t and now - off_t > SOAK_S - 3)):
            rep["end_reason"] = f"moisture went above {END_ABOVE:g} %"
            break
        # 15 min IDLE and wet (normal test only)
        if END_ABOVE is None and wet_since and now - wet_since >= WET_HOLD_S:
            rep["end_reason"] = f"IDLE with moisture above {WET_PCT:g} % for 15 minutes"
            break
        # 12 rounds: end just before the 12th soak finishes, so no 13th round starts
        if n_done >= MAX_ROUNDS or (n_done == MAX_ROUNDS - 1 and soaking_round and off_t
                                     and now - off_t > SOAK_S - 3):
            rep["end_reason"] = f"{MAX_ROUNDS} watering rounds reached"
            break
        if mid_since and not mid_hint and now - mid_since > 300:
            mid_hint = True
            out(f"   NOTE: moisture has stayed between {DRY_PCT:g} % and {WET_PCT:g} % for 5 min. The firmware "
                f"only waters below {DRY_PCT:g} %, so it may not go higher. Type q + Enter to end the automatic phase.")
        time.sleep(0.2)
    send("M,OFF", " (end of automatic phase)")
    time.sleep(1.5)                     # let the last soak row finalize the round
    with lock:
        tracking.clear()
        if cur is not None and cur.get("phase") == "soaking":
            finalize_round()
    rep["auto_t1"] = time.time()
    out(f"\nAutomatic phase ended: {rep['end_reason']}. Rounds: {len(rounds)}")


def demo_block():
    banner("DEMO 1: 12:00-14:00 no-watering window")
    pause("PULL THE PROBE OUT OF THE SOIL (AIR), press Enter.")
    cmd("M,OFF", r"^# OK manual OFF")
    ta, _ = cmd("T,11:59:30", r"^# OK clock set to 11:59:30")
    out("   pump held OFF until the clock passes 12:00:00 (about 30 s), then automatic mode ...")
    t12, _ = wait_row(lambda r: (clock_s(r) or 0) >= 12 * 3600, ta or time.time(), 40)
    tA, _ = cmd("A", r"^# OK automatic mode")
    out("   watching for 20 s: expect BLOCKED_TIME and pump 0 although the probe is dry ...")
    time.sleep(21)
    with lock:
        seen = [r for t, r in rows if tA and t > tA]
    blocked = [r for r in seen if r["state"] == "BLOCKED_TIME" and r["pump"] == 0]
    ok = bool(t12 and tA and len(seen) >= 19 and len(blocked) == len(seen))
    detail = (f"{len(blocked)}/{len(seen)} rows BLOCKED_TIME with pump 0 "
              f"(clock {seen[0]['clock']} - {seen[-1]['clock']}), moisture {seen[-1]['moisture_pct']}%"
              if seen else "no rows")
    rep["demo"].append(("12:00-14:00 block (20 s, probe in air)", "PASS" if ok else "FAIL", detail))
    out(f"   [{'PASS' if ok else 'FAIL'}] {detail}")
    cmd("M,OFF", r"^# OK manual OFF")
    cmd(f"T,{pc_time()}", r"^# OK clock set")


def demo_manual():
    banner("DEMO 2: manual pump ON")
    pause("WATCH THE OUTLET, press Enter.")
    t = time.time()
    ta, m = cmd("M,ON", r"^# (OK manual ON.*|ERR.*)")
    time.sleep(5)
    toff, mo = wait_hash(r"^# PUMP OFF \((.*)\) after (\d+) ms", t, 0.5)
    send("M,OFF", " (after manual demo, before soak ends)")
    ran = bool(wait_row(lambda r: r["pump"] == 1, t, 0.1)[0])
    ms = int(mo.group(2)) if toff else None
    if ms:
        rep["demo_water_ms"] += ms
    ans = ask("\n>>> Did water come out? (y/n): ").strip().lower()
    cmd("M,OFF", r"^# OK manual OFF")
    ok = bool(ta and "ERR" not in m.group(0) and ran and ms and ms <= 3050 and ans.startswith("y"))
    detail = (f"firmware: pump ON {'yes' if ran else 'no'}, OFF after {ms} ms; water seen (you): {ans or '?'}")
    rep["demo"].append(("Manual M,ON", "PASS" if ok else "FAIL", detail))
    out(f"   [{'PASS' if ok else 'FAIL'}] {detail}")


def demo_end():
    banner("DEMO 3: finish")
    pause("PUT THE PROBE BACK INTO THE POT SOIL, press Enter.")
    cmd("M,OFF", r"^# OK manual OFF")


def questions():
    banner("QUESTIONS")
    qs = ["1. Did water pool on top, drain out of the bottom, or soak in evenly?",
          "2. Roughly how much water is left in the bottle (mL)?",
          "3. Any leaks, loose wires, or anything unusual?"]
    for q in qs:
        a = ask(f"\n>>> {q}\n    your answer: ").strip()
        rep["answers"].append((q, a or "(no answer)"))


# ---------------------------------------------------------------- report
def write_report():
    rep["end"] = time.strftime("%Y-%m-%d %H:%M:%S")
    flow = rep["flow"]
    with lock:
        auto = [(t, r) for t, r in rows
                if rep["auto_t0"] and t >= rep["auto_t0"] and (rep["auto_t1"] is None or t <= rep["auto_t1"])]
    L = ["REAL-LIFE PLANT POT TEST - REPORT", "=" * 90,
         "NOTE: all water volumes are ESTIMATES = pump ON time x estimated flow rate.",
         "      There is no flow sensor.", "",
         f"Start time            : {rep['start']}",
         f"End time              : {rep['end']}",
         f"Board status at setup : {rep['status']}",
         f"Flow rate used        : {flow:.2f} mL/s" if flow else "Flow rate used        : NOT CALIBRATED",
         f"Automatic phase ended : {rep['end_reason']}",
         f"Watering rounds       : {len(rounds)}",
         f"Bottle refills        : {rep['refills']}"]
    if rep["end_reason"] and rep["end_reason"].startswith(f"{MAX_ROUNDS} watering"):
        last = auto[-1][1]["moisture_pct"] if auto else None
        if last is None or last <= WET_PCT:
            L.append(f"!! {MAX_ROUNDS} rounds reached WITHOUT moisture getting above {WET_PCT:g} % (last {last} %).")
    ms_total = sum((r["pump_on_s"] or 0) for r in rounds)
    if flow:
        L.append(f"Water used, automatic : {ms_total * flow:.1f} mL (estimate: {ms_total:.2f} s x {flow:.2f} mL/s)")
        demo_s = rep["demo_water_ms"] / 1000.0
        L.append(f"Water used, demo M,ON : {demo_s * flow:.1f} mL (estimate: {demo_s:.2f} s)")
        L.append(f"Water used, total     : {(ms_total + demo_s) * flow:.1f} mL (estimate)")
    else:
        L.append(f"Pump ON time, auto    : {ms_total:.2f} s (no volume: flow not calibrated)")
    if auto:
        L.append(f"Moisture at start     : {auto[0][1]['moisture_pct']} % (clock {auto[0][1]['clock']})")
        L.append(f"Moisture at end       : {auto[-1][1]['moisture_pct']} % (clock {auto[-1][1]['clock']})")
        t_dry = next((t for t, r in auto if r["moisture_pct"] < DRY_PCT), None)
        t_wet = next((t for t, r in auto if t_dry and t > t_dry and r["moisture_pct"] > WET_PCT), None)
        span = f"Below {DRY_PCT:g} % -> above {WET_PCT:g} %"
        if t_dry is None:
            L.append(f"{span}: not applicable (moisture never went below {DRY_PCT:g} %)")
        elif t_wet is None:
            L.append(f"{span}: NOT reached during the automatic phase")
        else:
            d = t_wet - t_dry
            L.append(f"{span}: {int(d // 60)} min {int(d % 60)} s")
    L += ["", "WATERING ROUNDS (also in real_test_rounds.csv)",
          f"{'#':>3} {'start':>9} {'before %':>9} {'ON s':>6} {'water mL':>9} {'end soak %':>11} {'tank_left':>10}"]
    for r in rounds:
        L.append(f"{r['round']:>3} {r['clock_start']:>9} {str(r['moisture_before_pct']):>9} "
                 f"{str(r['pump_on_s']):>6} {str(r['water_ml']):>9} {str(r['moisture_end_soak_pct']):>11} "
                 f"{str(r['tank_left_ml']):>10}")
    L += ["", "DEMO CHECKS"]
    for name, res, det in rep["demo"] or [("(demo checks not run)", "-", "")]:
        L.append(f"  {name:<40} {res:<5} {det}")
    L += ["", "YOUR ANSWERS"]
    for q, a in rep["answers"] or [("(questions not asked)", "")]:
        L.append(f"  {q}\n     -> {a}")
    for n in rep["notes"]:
        L.append(n)
    L.append(f"\nFiles: {LOG_FILE}, {ROUNDS_FILE}, {REPORT_FILE}")
    text = "\n".join(L)
    with open(REPORT_FILE, "w", encoding="utf-8") as f:
        f.write(text + "\n")
    return text


# ---------------------------------------------------------------- main
def main():
    global ser, logf
    disable_quickedit()
    threading.Thread(target=printer, daemon=True).start()
    out(f"Smart Irrigation real-life test on {PORT}")
    try:
        ser = serial.Serial()
        ser.port, ser.baudrate, ser.timeout = PORT, BAUD, 0.2
        ser.dtr = False
        ser.rts = False
        ser.open()
    except serial.SerialException as e:
        out(f"Could not open {PORT}: {e}")
        out("If the port is busy, close the Arduino IDE Serial Monitor and run again.")
        return
    logf = open(LOG_FILE, "w", encoding="utf-8")
    threading.Thread(target=reader, daemon=True).start()

    out("Resetting ESP32 and waiting for the CSV header (M,OFF is sent during boot so the pump stays off)...")
    ser.rts = True
    time.sleep(0.15)
    ser.rts = False
    t0 = time.time()
    while not header_seen.is_set() and time.time() - t0 < 15:
        with write_lock:
            ser.write(b"\nM,OFF\n")         # queued in the ESP32 RX buffer, handled before the first control step
        time.sleep(0.1)
    if not header_seen.is_set():
        out("No CSV header received within 15 s - check the board and port.")
        stop.set()
        ser.close()
        logf.close()
        return
    out("Header received.")
    threading.Thread(target=watchdog, daemon=True).start()
    threading.Thread(target=live_status, daemon=True).start()
    time.sleep(1.0)

    try:
        setup()
        auto_phase()
        if NO_DEMO:
            rep["notes"].append(f"Demo checks and questions skipped (--no-demo). "
                                f"Thresholds for this run: water below {DRY_PCT:g} %, stop above {WET_PCT:g} %.")
        elif not safety["tripped"] and not stop.is_set():
            demo_block()
            demo_manual()
            demo_end()
            questions()
        else:
            out("Demo checks skipped because the test was stopped.")
            rep["notes"].append(f"Demo checks skipped: {rep['end_reason']}")
            questions()
    except KeyboardInterrupt:
        out("\nAborted by user (Ctrl+C).")
        rep["notes"].append("Test aborted with Ctrl+C.")
    finally:
        try:
            send("M,OFF", " (end of test)")
        except Exception:
            pass
        time.sleep(1.5)
        quiet.set()
        stop.set()
        time.sleep(0.3)
        out("\n" + write_report())
        if not NO_DEMO:
            out("\n" + "#" * 72)
            out("REMINDER: UNPLUG THE 12V ADAPTER now.")
            out("Take these photos: (1) whole setup, (2) wiring close-up from above, (3) probe in soil,")
            out("                   (4) pump in bottle, (5) pump watering.")
            out("#" * 72)
        outq.join()
        ser.close()
        logf.close()


if __name__ == "__main__":
    try:
        main()
    except Exception:
        import traceback
        traceback.print_exc()
    try:
        outq.join()
        input("\nPress Enter to close this window... ")
    except EOFError:
        pass
