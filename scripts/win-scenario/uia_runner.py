"""Run inside the test user's interactive Windows venv. No desktop switching."""
import ctypes
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import threading
import time

if sys.platform != "win32" or sys.prefix == sys.base_prefix:
    raise SystemExit("Windows test venv required")

import win32api
import win32process
from pywinauto import Desktop

ROOT = Path(__file__).resolve().parent
config = json.loads((ROOT / "scenario.json").read_text(encoding="utf-8"))
poll = config["poll_ms"] / 1000
desktop = Desktop(backend="uia")
user32 = ctypes.WinDLL("user32", use_last_error=True)
user32.OpenInputDesktop.restype = ctypes.c_void_p
user32.CloseDesktop.argtypes = [ctypes.c_void_p]
user32.GetUserObjectInformationW.argtypes = [
    ctypes.c_void_p, ctypes.c_int, ctypes.c_void_p, ctypes.c_ulong, ctypes.c_void_p
]


def secure():
    handle = user32.OpenInputDesktop(0, False, 0x0001)  # DESKTOP_READOBJECTS
    if not handle:
        return True
    try:
        name = ctypes.create_unicode_buffer(256)
        if not user32.GetUserObjectInformationW(handle, 2, name, ctypes.sizeof(name), None):
            return True
        return name.value.lower() != "default" or bool(
            user32.FindWindowW(None, "User Account Control") or
            user32.FindWindowW(None, "사용자 계정 컨트롤"))
    finally:
        user32.CloseDesktop(handle)


def guard():
    if secure():
        raise PermissionError("uac")


def publish(row):
    line = json.dumps(row, ensure_ascii=True)
    pending = ROOT / (row["id"] + ".tmp")
    pending.write_text(line, encoding="utf-8")
    pending.replace(ROOT / (row["id"] + ".step.json"))
    if sys.stdout:
        try:
            print(line, flush=True)
        except OSError:
            pass  # A scheduled task may have no console.


def safe_text(text):
    # Only known UI labels and diagnostic status words may cross the boundary.
    if text in config["evidence_labels"]:
        return text
    return "<user>"


def identity(window):
    pid = window.process_id()
    try:
        process = win32api.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
        try:
            created = win32process.GetProcessTimes(process)["CreationTime"].timestamp()
        finally:
            process.Close()
    except win32api.error:
        created = None  # Protected or exited. Never infer freshness from a PID alone.
    return pid, created


def fresh(window, state):
    previous = state["snapshot"].get(window.handle)
    if previous is None:
        return True
    current = identity(window)
    return current != previous and current[1] is not None and current[1] > state["started_at"]


def locate(target, state=None, row=None):
    guard()
    windows = desktop.windows(title_re=target["title_re"], visible_only=True)
    if state is not None:
        candidates = [w for w in windows if fresh(w, state)]
        if windows and not candidates:
            row["reason"] = "stale-window"
        else:
            row.pop("reason", None)
        windows = candidates
    if len(windows) != 1:
        return None, None
    win = windows[0]
    selector = {k: target[k] for k in ("control_type", "auto_id", "name") if k in target}
    if not selector:
        return win, win
    controls = [c for c in win.descendants() if not password(c) and all(
        getattr(c.element_info, "automation_id" if k == "auto_id" else k) == v
        for k, v in selector.items())]
    return win, controls[0] if len(controls) == 1 else None


def password(control):
    return bool(control.element_info.element.CurrentIsPassword)


def execute(step, row, state, deadline):
    action = step["action"]
    target = step["target"]
    guard()
    # Inside the first step's watchdog, before any action or launch.
    if "snapshot" not in state:
        state["started_at"] = time.time()
        state["snapshot"] = {w.handle: identity(w) for w in desktop.windows(visible_only=False)}
        guard()
    if step["irreversible"] and step.get("approved") is not True:
        raise ValueError("approval")
    if action == "launch":
        installer = config["installer"]
        # Verify the exact staged executable before starting it. Never use RunAs.
        subprocess.run(["pwsh", "-NoProfile", "-NonInteractive", "-Command",
                        "if ((Get-AuthenticodeSignature -LiteralPath $env:UIA_INSTALLER).Status -ne 'Valid') { exit 1 }"],
                       env=dict(os.environ, UIA_INSTALLER=installer), check=True,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        guard()
        target = step["window"]
        if desktop.windows(title_re=target["title_re"], visible_only=True):
            return False  # stale first-run window
        try:
            os.startfile(installer)
        except OSError as exc:
            if exc.winerror in (740, 1223):  # elevation required or cancelled
                raise PermissionError("uac") from exc
            raise
    if action == "run_cli":
        cli = os.path.expandvars(config["cli"])
        proc = subprocess.Popen([cli, "doctor", "--fix"], stdout=subprocess.PIPE,
                                stderr=subprocess.STDOUT, text=True, errors="replace")
        state["proc"] = proc
        output = proc.communicate()[0].splitlines()
        row.update(rc=proc.returncode, last_line=safe_text(output[-1] if output else ""))
        win, _ = locate(step["window"])
        if win is not None:
            state["window"] = win
        return proc.returncode == step["expect"]["rc"]

    new_only = action in ("wait_window", "expect") and step.get("new_only", True)
    while True:
        win, control = locate(target, state if new_only else None, row)
        if win is not None:
            state["window"] = win
        if control is not None:
            break
        if row.get("reason") == "stale-window" and time.monotonic() >= deadline:
            return False
        time.sleep(poll)
    guard()
    if password(control):
        return False
    info = control.element_info
    row["uia"] = {"name": safe_text(info.name), "type": info.control_type}
    if action == "click":
        control.click_input()
    elif action == "invoke":
        control.invoke()
    elif action == "type":
        control.set_edit_text(step["text"])
    elif action == "expect":
        expect = step["expect"]
        if "value" in expect and control.iface_value.CurrentValue != expect["value"]:
            return False
        if "absent_re" in expect:
            pattern = re.compile(expect["absent_re"], re.I)
            labels = [c.element_info.name for c in control.descendants()
                      if not password(c) and c.is_visible()]
            if not any(labels) or any(pattern.search(label) for label in labels):
                return False
            # A separate WSL setup dialog also counts as a proposal.
            for window in desktop.windows(visible_only=True):
                guard()
                if not password(window) and pattern.search(window.element_info.name):
                    return False
                if window.handle != control.handle and any(
                        pattern.search(c.element_info.name) for c in window.descendants()
                        if not password(c) and c.is_visible()):
                    return False
    elif action not in ("launch", "wait_window"):
        raise ValueError("action")
    return True


def run(step, state):
    started = time.monotonic()
    row = {"id": step["id"]}
    finished = threading.Event()
    lock = threading.RLock()

    def finish(result):
        with lock:
            if finished.is_set():
                return
            finished.set()
            if result == "pass" and time.monotonic() - started >= step["timeout_sec"]:
                result = "timeout"
            if result == "timeout" and row.get("reason") == "stale-window":
                result = "fail"
            if result == "needs-human":
                row.clear()
                row.update(id=step["id"], reason="uac")
            row.update(result=result, ms=round((time.monotonic() - started) * 1000))
            publish(row)

    def watch():
        # Bound blocked UIA/COM calls and notice secure desktop during child waits.
        while not finished.wait(poll):
            if secure():
                result = "needs-human"
            elif time.monotonic() - started >= step["timeout_sec"]:
                result = "timeout"
            else:
                continue
            with lock:
                if finished.is_set():
                    return
                proc = state.get("proc")
                if proc and proc.poll() is None:
                    try:
                        proc.kill()
                    except OSError:
                        pass
                finish(result)
            os._exit(1)

    threading.Thread(target=watch, daemon=True).start()
    try:
        result = "pass" if execute(step, row, state, started + step["timeout_sec"]) else "fail"
    except PermissionError as exc:
        result = "needs-human" if str(exc) == "uac" else "fail"
    except Exception:
        result = "fail"
    if result == "needs-human" or secure():
        result = "needs-human"
    elif row.get("reason") != "stale-window":
        try:
            frame = ROOT / (step["id"] + ".png")
            state["window"].capture_as_image().save(frame, "PNG")
            row["sha256"] = hashlib.sha256(frame.read_bytes()).hexdigest()
        except Exception:
            result = "fail"
    finish("needs-human" if secure() else result)
    return row["result"] == "pass"


state = {}
for step in config["steps"]:
    if not run(step, state):
        break
