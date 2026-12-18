# Automated serial test for smart_irrigation.ino
#
#   python test_firmware.py [COMPORT]        (default COM16)
#
# Resets the ESP32, waits for the CSV header, saves every received line to
# data/test_log.csv (commands sent are added as "# >> CMD" lines), runs steps a-l,
# then sends R (tank refilled). Prints PASS/FAIL per step; data/test_report.txt is
# rewritten after every step, so a stopped test still leaves a report.
#
# Safety (separate thread): if pump=1 for more than 5 s in a row, or no data
# arrives for more than 5 s while the pump is ON, "M,OFF" is sent at once and
# the current step is marked FAIL. "M,OFF" is also sent if the script is aborted.
#
# Console output goes through a printer thread and QuickEdit mode is switched
# off, so clicking in the console window can't pause serial reading or logging.
import os
import queue
import re
import sys
import threading
import time

import serial

PORT = sys.argv[1] if len(sys.argv) > 1 else "COM16"
BAUD = 115200
DATA_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data")   # logs and reports live in data/
os.makedirs(DATA_DIR, exist_ok=True)
LOG_FILE = os.path.join(DATA_DIR, "test_log.csv")
REPORT_FILE = os.path.join(DATA_DIR, "test_report.txt")
HEADER = ("time_s,raw_adc,moisture_pct,pump,state,mode,clock,light_raw,"
          "water_round_ml,water_total_ml,tank_left_ml")
COLS = HEADER.split(",")
PUMP_OFF_RE = r"^# PUMP OFF \((.*)\) after (\d+) ms"
MAX_RUN_MS = 3050          # MAX_PUMP_MS (3000) + loop jitter
SAFETY_S = 5.0

lock = threading.RLock()
write_lock = threading.Lock()
outq = queue.Queue()
rows = []                  # (host_time, row dict)
hashes = []                # (host_time, line)
header_seen = threading.Event()
stop = threading.Event()
safety = {"streak_start": None, "last_row_t": None, "last_pump": 0, "tripped": False}
ser = None
logf = None
results = []
info = {"flow": None, "flow_source": None, "tank_after_R": None, "final_R": None}


# ---------------------------------------------------------------- console
def disable_quickedit():
    if os.name != "nt":
        return
    try:
        import ctypes
        k = ctypes.windll.kernel32
        h = k.GetStdHandle(-10)                    # STD_INPUT_HANDLE
        mode = ctypes.c_uint32()
        if k.GetConsoleMode(h, ctypes.byref(mode)):
            k.SetConsoleMode(h, (mode.value | 0x80) & ~0x40)   # EXTENDED_FLAGS on, QUICK_EDIT off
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
    outq.join()            # let queued output appear first
    return input(prompt)


def pause(msg):
    ask(f"\n{'*' * 70}\n>>> {msg}, then press Enter\n{'*' * 70}\n")
    out("    ...continuing")
    return time.time()


def banner(step, expect):
    out("\n" + "=" * 70)
    out(f"STEP {step}")
    out(f"EXPECT: {expect}")
    out("=" * 70)


# ---------------------------------------------------------------- serial I/O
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


def handle_line(line):
    now = time.time()
    if not header_seen.is_set():
        if line == HEADER:
            header_seen.set()
            log_line(line)
        elif line.startswith("#"):
            out("   " + line)
        return
    log_line(line)
    if line.startswith("#"):
        with lock:
            hashes.append((now, line))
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
        prev = rows[-1][1] if rows else None
        rows.append((now, r))
        safety["last_row_t"] = now
        safety["last_pump"] = r["pump"]
        if r["pump"] == 1:
            if safety["streak_start"] is None:
                safety["streak_start"] = now
        else:
            safety["streak_start"] = None
    if prev is None or (prev["pump"], prev["state"], prev["mode"]) != (r["pump"], r["state"], r["mode"]):
        out(f"   [csv] t={r['time_s']}s clock={r['clock']} moist={r['moisture_pct']}% "
            f"pump={r['pump']} {r['state']} {r['mode']} tank_left={r['tank_left_ml'] or '-'}")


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
            trip = (start is not None and now - start > SAFETY_S) or stale
            if trip and not safety["tripped"]:
                safety["tripped"] = True
                safety["streak_start"] = None
                safety["last_pump"] = 0
            else:
                trip = False
        if trip:
            out("!!! SAFETY: pump ON for more than 5 s (or no data while ON) -> sending M,OFF")
            try:
                send("M,OFF", " (safety)")
            except Exception as e:
                out(f"!!! could not send M,OFF: {e}")
        time.sleep(0.2)


# ---------------------------------------------------------------- helpers
def wait_hash(pattern, since, timeout):
    """First '#' line received after host time `since` matching pattern -> (t, match) or (None, None)."""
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
    """First CSV row received after host time `since` satisfying pred -> (t, row) or (None, None)."""
    end = time.time() + timeout
    while time.time() < end:
        with lock:
            for t, r in rows:
                if t > since and pred(r):
                    return t, r
        time.sleep(0.05)
    return None, None


def rows_between(t0, t1):
    with lock:
        return [r for t, r in rows if t0 < t <= t1]


def clock_s(r):
    try:
        h, m, s = (int(x) for x in r["clock"].split(":"))
        return h * 3600 + m * 60 + s
    except ValueError:
        return None


def fnum(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def record(step, ok, reason):
    if safety["tripped"]:
        ok = False
        reason += " | SAFETY CUT-OFF: M,OFF sent"
        safety["tripped"] = False
    results.append((step, "PASS" if ok else "FAIL", reason))
    out(f"\n[{'PASS' if ok else 'FAIL'}] {step}: {reason}")
    write_report(final=False)


def check_run(t_from, max_wait):
    """Wait for '# PUMP OFF' after a run started -> (ok, reason, off_t)."""
    t_off, m = wait_hash(PUMP_OFF_RE, t_from, max_wait)
    if not t_off:
        return False, "no '# PUMP OFF' line", None
    ms = int(m.group(2))
    return ms <= MAX_RUN_MS, f"pump OFF after {ms} ms ({m.group(1)})", t_off


# ---------------------------------------------------------------- steps
def step_a():
    banner("a: send S", "a '# STATUS' line (mode, state, clock, flow, tank)")
    t = time.time()
    send("S")
    t1, m = wait_hash(r"^# STATUS.*", t, 3)
    if t1:
        mf = re.search(r"flow=([\d.]+) mL/s", m.group(0))
        if mf:
            info["flow"] = float(mf.group(1))
            info["flow_source"] = "saved in ESP32 flash (F/Q skipped)"
    record("a. S -> status", bool(t1), m.group(0) if t1 else "no '# STATUS' line within 3 s")


def step_b():
    banner("b: send T,10:00:00", "'# OK clock set', clock column 10:00:xx and counting up")
    t = time.time()
    send("T,10:00:00")
    ta, _ = wait_hash(r"^# OK clock set to 10:00:00", t, 3)
    t1, r1 = wait_row(lambda r: r["clock"].startswith("10:00:"), t, 3)
    if not (ta and t1):
        record("b. T,10:00:00 -> clock", False, "no ack or no row with clock 10:00:xx")
        return
    t2, r2 = wait_row(lambda r: clock_s(r) is not None and clock_s(r) > clock_s(r1), t1, 3)
    record("b. T,10:00:00 -> clock", bool(t2),
           f"clock {r1['clock']} -> {r2['clock']} (advancing)" if t2 else f"clock stuck at {r1['clock']}")


def step_c():
    banner("c: send M,OFF", "mode MANUAL_OFF, pump 0")
    t = time.time()
    send("M,OFF")
    ta, _ = wait_hash(r"^# OK manual OFF", t, 3)
    t1, r = wait_row(lambda r: True, ta or t, 3)
    ok = bool(ta and t1 and r["mode"] == "MANUAL_OFF" and r["pump"] == 0)
    record("c. M,OFF", ok, f"mode={r['mode']} pump={r['pump']}" if t1 else "no ack/row")


def step_d():
    if info["flow"]:
        banner("d: flow calibration", f"SKIPPED - board already has a saved flow rate ({info['flow']:.2f} mL/s)")
        record("d. flow calibration", True, f"skipped F/Q: saved flow rate {info['flow']:.2f} mL/s reported by S")
        return
    banner("d: F,3 then Q,<ml>", "pump ON exactly 3 s, then '# OK flow = ... mL/s'")
    pause("PUT AN EMPTY MEASURING CUP UNDER THE PUMP OUTLET (PUMP RUNS 3 s)")
    t = time.time()
    send("F,3")
    ta, m = wait_hash(r"^# (OK F test|ERR.*)", t, 3)
    if not ta or "ERR" in m.group(0):
        record("d. flow calibration", False, m.group(0) if ta else "no ack for F,3")
        return
    ton, _ = wait_row(lambda r: r["pump"] == 1, t, 3)
    t_off, mo = wait_hash(PUMP_OFF_RE, t, 6)
    run_ok = bool(ton and t_off and mo.group(1) == "F test done" and 2900 <= int(mo.group(2)) <= 3100)
    run_txt = f"F run {mo.group(2)} ms ({mo.group(1)})" if t_off else "no '# PUMP OFF' after F,3"
    while True:
        s = ask("\n>>> TYPE THE VOLUME IN THE CUP IN mL (e.g. 27), then press Enter: ").strip()
        try:
            ml = float(s)
            if ml > 0:
                break
        except ValueError:
            pass
        out("    Please enter a number greater than 0.")
    t = time.time()
    send(f"Q,{s}")
    tq, mq = wait_hash(r"^# (OK flow = ([\d.]+) mL/s.*|ERR.*)", t, 3)
    if tq and mq.group(2):
        info["flow"] = float(mq.group(2))
        info["flow_source"] = f"measured now ({ml:g} mL in 3 s)"
        record("d. flow calibration", run_ok, f"{run_txt}; {ml:g} mL -> flow {info['flow']:.2f} mL/s")
    else:
        record("d. flow calibration", False, f"{run_txt}; Q reply: {mq.group(0) if tq else 'none'}")


def step_e():
    banner("e: send K,1000 then R", "tank size 1000 mL saved; tank_left_ml = 1000.0 after R")
    t = time.time()
    send("K,1000")
    tk, _ = wait_hash(r"^# OK tank size = 1000", t, 3)
    t = time.time()
    send("R")
    tr, _ = wait_hash(r"^# OK tank refilled", t, 3)
    t1, r = wait_row(lambda r: True, tr or t, 3)
    left = fnum(r["tank_left_ml"]) if t1 else None
    info["tank_after_R"] = left
    record("e. K,1000 + R", bool(tk and tr and left == 1000.0),
           f"tank_left_ml = {left} (R sets tank_left = tank size)" if t1 else "no ack/row")


def step_f():
    banner("f: send A", "mode AUTO (probe is in water, so state IDLE, pump 0)")
    t = time.time()
    send("A")
    ta, _ = wait_hash(r"^# OK automatic mode", t, 3)
    t1, r = wait_row(lambda r: True, ta or t, 3)
    record("f. A -> AUTO", bool(ta and t1 and r["mode"] == "AUTO"),
           f"mode={r['mode']} state={r['state']} pump={r['pump']}" if t1 else "no ack/row")
    return t


def step_g(t_A):
    banner("g: probe in AIR -> automatic watering",
           "WATERING + pump 1 within 3 s, pump 0 after at most 3 s, then SOAKING; "
           "water_round_ml > 0 and tank_left_ml goes down")
    t_enter = pause("TAKE PROBE OUT (AIR)")
    note = ""
    ton, _ = wait_row(lambda r: r["pump"] == 1 and r["state"] == "WATERING", t_A,
                      max(0.5, t_enter + 3.5 - time.time()))
    if not ton:
        record("g. probe in AIR -> auto watering", False, "no WATERING / pump=1 within 3 s")
        return
    if ton < t_enter:
        note = " (watering started before Enter - probe was already dry)"
    ok_run, run_txt, t_off = check_run(ton - 1.5, 5)
    if not t_off:
        record("g. probe in AIR -> auto watering", False, run_txt)
        return
    on_rows = [r for r in rows_between(ton - 0.01, t_off + 0.5) if r["pump"] == 1]
    ts, _ = wait_row(lambda r: r["state"] == "SOAKING" and r["pump"] == 0, t_off, 3)
    tw, r_w = wait_row(lambda r: (fnum(r["water_round_ml"]) or 0) > 0, t_off, 3)
    water_ok = bool(tw and fnum(r_w["tank_left_ml"]) is not None and fnum(r_w["tank_left_ml"]) < 1000.0)
    ans = ask("\n>>> DID THE PUMP ACTUALLY RUN? type y or n, then press Enter: ").strip().lower()
    ok = ok_run and bool(ts) and water_ok and len(on_rows) <= 4 and ans.startswith("y")
    reason = (f"{run_txt}; pump=1 in {len(on_rows)} CSV rows; then {'SOAKING' if ts else 'no SOAKING'}; "
              + (f"water_round_ml={r_w['water_round_ml']} tank_left_ml={r_w['tank_left_ml']}" if tw
                 else "water columns did not update")
              + f"; pump ran (you): {ans or '?'}" + note)
    record("g. probe in AIR -> auto watering", ok, reason)


def step_h():
    banner("h: probe in WATER -> IDLE",
           "SOAKING continues until its 60 s are over, then IDLE with pump 0 (no watering)")
    pause("PUT PROBE IN WATER")
    t = time.time()
    out("   ...waiting for the soak to end (up to ~60 s)...")
    t_idle, r = wait_row(lambda r: r["state"] == "IDLE" and r["pump"] == 0, t, 140)
    seen = rows_between(t, t_idle or time.time())
    extra = sum(1 for a, b in zip(seen, seen[1:]) if a["pump"] == 0 and b["pump"] == 1)
    note = f"; {extra} extra watering(s) before the probe was wet" if extra else ""
    record("h. probe in WATER -> IDLE after soak", bool(t_idle),
           (f"state IDLE, pump 0, moisture {r['moisture_pct']}%" + note) if t_idle
           else "never reached IDLE with pump 0 within 140 s")


def step_i():
    banner("i: 12:00-14:00 no-watering window (T,11:59:50)",
           "pump 0 from 12:00:00 onward and BLOCKED_TIME for at least 15 s "
           "(a watering just before 12:00 shows SOAKING first, up to 60 s)")
    pause("TAKE PROBE OUT (AIR)")
    t = time.time()
    send("T,11:59:50")
    ta, _ = wait_hash(r"^# OK clock set to 11:59:50", t, 3)
    if not ta:
        record("i. 12:00-14:00 block", False, "no ack for T,11:59:50")
        return
    out("   ...watching from 12:00:00 until BLOCKED_TIME has lasted 15 s (can take ~90 s)...")
    end = time.time() + 110
    streak, pump_bad, saw_soak, first_block = 0, False, False, None
    idx_seen = 0
    while time.time() < end and streak < 16:
        new = rows_between(ta, time.time())
        for r in new[idx_seen:]:
            cs = clock_s(r)
            if cs is None or cs < 12 * 3600:
                continue
            if r["pump"] == 1:
                pump_bad = True
            if r["state"] == "BLOCKED_TIME" and r["pump"] == 0:
                streak += 1
                first_block = first_block or r["clock"]
            else:
                if r["state"] == "SOAKING":
                    saw_soak = True
                streak = 0
        idx_seen = len(new)
        if pump_bad:
            break
        time.sleep(0.2)
    ok = streak >= 16 and not pump_bad
    reason = (f"BLOCKED_TIME from {first_block} for {streak - 1} s with pump 0"
              if streak else "no BLOCKED_TIME rows")
    if saw_soak:
        reason += " (SOAKING shown first: a watering just before 12:00 was finishing its 60 s soak)"
    if pump_bad:
        reason = "pump=1 at or after 12:00:00; " + reason
    record("i. 12:00-14:00 block", ok, reason)


def step_j():
    banner("j: send M,ON inside the block", "pump 1 even though clock is 12:xx, pump 0 again within 3 s")
    t = time.time()
    with lock:
        last = rows[-1][1] if rows else None
    send("M,ON")
    ta, m = wait_hash(r"^# (OK manual ON.*|ERR.*)", t, 3)
    if not ta or "ERR" in m.group(0):
        record("j. M,ON inside block", False, m.group(0) if ta else "no ack")
        return
    ton, r_on = wait_row(lambda r: r["pump"] == 1, t, 2.5)
    ok_run, run_txt, t_off = check_run(t, 5)
    in_block = r_on is not None and clock_s(r_on) is not None and 12 * 3600 <= clock_s(r_on) < 14 * 3600
    t0, _ = wait_row(lambda r: r["pump"] == 0, t_off or t, 3)
    ok = bool(ton and in_block and ok_run and t0)
    record("j. M,ON inside block", ok,
           (f"pump 1 at clock {r_on['clock']} (state before: {last['state'] if last else '?'}); {run_txt}"
            if ton else "pump never ON"))


def step_k():
    banner("k: send T,14:00:05 then A",
           "mode AUTO, state WATERING or SOAKING (never BLOCKED_TIME); "
           "probe is in air, so auto watering starts once any soak ends")
    t = time.time()
    send("T,14:00:05")
    tt, _ = wait_hash(r"^# OK clock set to 14:00:05", t, 3)
    t = time.time()
    send("A")
    ta, _ = wait_hash(r"^# OK automatic mode", t, 3)
    time.sleep(5)
    seen = rows_between(ta or t, time.time())
    states = sorted({r["state"] for r in seen})
    ok = bool(tt and ta and seen and all(r["state"] in ("WATERING", "SOAKING") and r["mode"] == "AUTO"
                                          for r in seen))
    reason = f"states after A: {', '.join(states) or 'none'} (no BLOCKED_TIME)"
    if ok and not any(r["state"] == "WATERING" for r in seen):
        out("   ...waiting up to 70 s for the soak to end and auto watering to start...")
        tw, rw = wait_row(lambda r: r["state"] == "WATERING" and r["pump"] == 1, t, 70)
        reason += f"; auto watering started at {rw['clock']}" if tw else "; no new watering seen within 70 s"
        if tw:
            check_run(tw - 1.5, 5)
            time.sleep(1.5)
    record("k. T,14:00:05 + A -> auto allowed", ok, reason)


def step_l():
    banner("l: send M,OFF", "mode MANUAL_OFF, pump 0 (pump stays off)")
    t = time.time()
    send("M,OFF")
    ta, _ = wait_hash(r"^# OK manual OFF", t, 3)
    t1, r = wait_row(lambda r: True, ta or t, 3)
    ok = bool(ta and t1 and r["mode"] == "MANUAL_OFF" and r["pump"] == 0)
    record("l. final M,OFF", ok, f"mode={r['mode']} pump={r['pump']}" if t1 else "no ack/row")


def final_refill():
    banner("after test: send R", "tank_left_ml = 1000.0")
    t = time.time()
    send("R")
    tr, m = wait_hash(r"^# OK tank refilled.*", t, 3)
    t1, r = wait_row(lambda r: True, tr or t, 3)
    info["final_R"] = r["tank_left_ml"] if t1 else None
    out(f"   R reply: {m.group(0) if tr else 'none'}; tank_left_ml = {info['final_R']}")


# ---------------------------------------------------------------- report
def write_report(final):
    with lock:
        last = rows[-1][1] if rows else {}
        res = list(results)
    lines = ["TEST REPORT" + ("" if final else " (IN PROGRESS / INCOMPLETE)"), "=" * 100]
    w = max([len(s) for s, _, _ in res] + [10])
    for step, r, reason in res:
        lines.append(f"{step:<{w}}  {r:<4}  {reason}")
    lines.append("-" * 100)
    passed = sum(1 for _, r, _ in res if r == "PASS")
    lines.append(f"{passed}/{len(res)} steps passed")
    lines.append(f"Flow rate          : {info['flow']:.2f} mL/s - {info['flow_source']}" if info["flow"] else
                 "Flow rate          : (not calibrated)")
    lines.append(f"tank_left after R  : {info['tank_after_R']} mL (step e)")
    lines.append(f"Last tank_left_ml  : {last.get('tank_left_ml') or '-'} mL"
                 + (f" (after final R: {info['final_R']} mL)" if info["final_R"] else ""))
    lines.append(f"Log                : {LOG_FILE}")
    text = "\n".join(lines)
    with open(REPORT_FILE, "w", encoding="utf-8") as f:
        f.write(text + "\n")
    return text


# ---------------------------------------------------------------- main
def main():
    global ser, logf
    disable_quickedit()
    threading.Thread(target=printer, daemon=True).start()
    out(f"Smart Irrigation firmware test on {PORT}")
    pause("PUT PROBE IN WATER (so the board does not water when it resets)")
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
    threading.Thread(target=watchdog, daemon=True).start()

    out(f"Opened {PORT}. Resetting ESP32 and waiting for the CSV header...")
    ser.rts = True          # EN low -> reset (DTR stays released so it boots normally)
    time.sleep(0.15)
    ser.rts = False
    if not header_seen.wait(15):
        out("No CSV header received within 15 s - check the board and port.")
        stop.set()
        ser.close()
        logf.close()
        return
    out("Header received. Starting tests.")
    time.sleep(1.5)

    finished = False
    try:
        step_a()
        step_b()
        step_c()
        step_d()
        step_e()
        t_A = step_f()
        step_g(t_A)
        step_h()
        step_i()
        step_j()
        step_k()
        step_l()
        final_refill()
        finished = True
    except KeyboardInterrupt:
        out("\nAborted by user.")
    finally:
        if not finished:
            try:
                send("M,OFF", " (abort)")
            except Exception:
                pass
        time.sleep(1.5)
        stop.set()
        time.sleep(0.3)
        out("\n" + write_report(final=finished))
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
