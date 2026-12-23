"""Run inside the test user's interactive Windows venv. No desktop switching."""
import ntpath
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
import winreg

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
user32.GetAncestor.argtypes = [ctypes.c_void_p, ctypes.c_uint]
user32.GetAncestor.restype = ctypes.c_void_p
user32.GetForegroundWindow.restype = ctypes.c_void_p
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
    try:
        pid = window.process_id()
        process = win32api.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
        try:
            created = win32process.GetProcessTimes(process)["CreationTime"].timestamp()
        finally:
            process.Close()
    except Exception:
        return None, None  # Protected or exited. Never infer freshness from a PID alone.
    return pid, created


def fresh(window, state):
    previous = state["snapshot"].get(window.handle)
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


UNINSTALL = r"Software\Microsoft\Windows\CurrentVersion\Uninstall"


def uninstall_entry(pattern):
    """(found, DisplayVersion) of the first Uninstall entry whose key name or DisplayName matches.
    HKCU and HKLM, each in the 64- and 32-bit registry views (x64 emulation on ARM64 included)."""
    for hive in (winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE):
        for view in (winreg.KEY_WOW64_64KEY, winreg.KEY_WOW64_32KEY):
            try:
                root = winreg.OpenKey(hive, UNINSTALL, 0, winreg.KEY_READ | view)
            except OSError:
                continue
            with root:
                index = 0
                while True:
                    try:
                        name = winreg.EnumKey(root, index)
                    except OSError:
                        break
                    index += 1
                    try:
                        with winreg.OpenKey(root, name, 0, winreg.KEY_READ | view) as key:
                            values = {}
                            for value in ("DisplayName", "DisplayVersion"):
                                try:
                                    values[value] = winreg.QueryValueEx(key, value)[0]
                                except OSError:
                                    pass
                    except OSError:
                        continue
                    shown = values.get("DisplayName")
                    if pattern.search(name) or isinstance(shown, str) and pattern.search(shown):
                        version = values.get("DisplayVersion")
                        return True, version if isinstance(version, str) else None
    return False, None


def version3(text):
    parts = re.findall(r"\d+", text or "")
    return ".".join(parts[:3]) if len(parts) >= 3 else None


def installer_version(installer):
    # electron-builder stamps the app version into the NSIS installer's FileVersion.
    try:
        info = win32api.GetFileVersionInfo(installer, "\\")
    except Exception:
        return None
    ms, ls = info["FileVersionMS"], info["FileVersionLS"]
    return "%d.%d.%d" % (ms >> 16, ms & 0xFFFF, ls >> 16)


def mtime(path):
    try:
        return os.path.getmtime(path)
    except OSError:
        return None


def installer_running(installer, folder):
    """True while a process with the installer's image name, outside the install folder, is alive
    (NSIS hands off to a child copy; the installed app may share the name, so its folder is excluded)."""
    base = ntpath.basename(installer).lower()
    inside = ntpath.normcase(ntpath.normpath(folder)) + "\\"
    for pid in win32process.EnumProcesses():
        try:
            handle = win32api.OpenProcess(0x0410, False, pid)  # QUERY_INFORMATION | VM_READ
            try:
                image = win32process.GetModuleFileNameEx(handle, 0)
            finally:
                handle.Close()
        except Exception:
            continue
        path = ntpath.normcase(ntpath.normpath(image))
        if ntpath.basename(path) == base and not path.startswith(inside):
            return True
    return False


def install_probe(spec, folder, exe, before, expected, began_at):
    found, version = uninstall_entry(re.compile(spec["uninstall_display_re"]))
    stamp = mtime(exe)
    # Fresh = this run wrote it: the expected version newly registered, or the installed exe rewritten after launch.
    # A trace left by an earlier install (same version already registered, older exe) never counts.
    fresh = (expected is not None and version3(version) == expected and before["version"] != expected) or \
        (stamp is not None and stamp > began_at and stamp != before["mtime"])
    return {"dir": os.path.isdir(folder), "key": found, "version": version, "fresh": bool(fresh),
            "busy": installer_running(config["installer"], folder)}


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
        # Windows PowerShell 5.1 (always present) - pwsh 7 is not on a stock PC (WIN-SCENARIO-RUNNER-PS51).
        ps51 = ntpath.join(os.environ.get("SystemRoot") or r"C:\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
        env = {k: v for k, v in os.environ.items() if k.upper() != "PSMODULEPATH"}  # a pwsh 7 parent's modules break 5.1
        subprocess.run([ps51, "-NoProfile", "-NonInteractive", "-Command",
                        "if ((Get-AuthenticodeSignature -LiteralPath $env:UIA_INSTALLER).Status -ne 'Valid') { exit 1 }"],
                       env=dict(env, UIA_INSTALLER=installer), check=True,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        guard()
        target = step["window"]
        if desktop.windows(title_re=target["title_re"], visible_only=True):
            return False  # stale first-run window
        # WIN-INSTALL-PROBE-WAIT: a GUI installer returns at once from a shell launch (os.startfile ·
        # PowerShell `& exe` leaves a stale $LASTEXITCODE). Wait for the installer process itself.
        spec = config["install"]
        folder = os.path.expandvars(spec["dir"])
        exe = ntpath.join(folder, spec["exe"])
        expected = installer_version(installer)
        # Snapshot before launch: an earlier install's folder, key or exe must not pass for this one.
        found, version = uninstall_entry(re.compile(spec["uninstall_display_re"]))
        before = {"version": version3(version) if found else None, "mtime": mtime(exe)}
        began, began_at = time.monotonic(), time.time()
        try:
            proc = subprocess.Popen([installer, *spec["args"]])
        except OSError as exc:
            if getattr(exc, "winerror", None) in (740, 1223):  # elevation required or cancelled
                raise PermissionError("uac") from exc
            raise
        state["proc"] = proc
        def record(rc, probe, reason=None):
            row["install"] = dict(rc=rc, dir=probe["dir"], key=probe["key"], fresh=probe["fresh"],
                                  busy=probe["busy"], ms=round((time.monotonic() - began) * 1000))
            if reason:
                row["reason"] = reason
        try:
            rc = proc.wait(timeout=max(0, deadline - time.monotonic()))
        except subprocess.TimeoutExpired:
            proc.kill()
            record(None, dict(dir=False, key=False, fresh=False, busy=True), "install-rc")
            return False
        state.pop("proc", None)
        if rc != 0:
            record(rc, install_probe(spec, folder, exe, before, expected, began_at), "install-rc")
            return False
        # The parent may exit before its child copy finishes: poll until done or the step deadline.
        while True:
            probe = install_probe(spec, folder, exe, before, expected, began_at)
            missing = [k for k, ok in (("dir", probe["dir"]), ("key", probe["key"]), ("stale", probe["fresh"]),
                                       ("busy", not probe["busy"])) if not ok]
            if not missing:
                record(rc, probe)
                break
            if time.monotonic() >= deadline:
                record(rc, probe, "install-" + missing[0])
                return False
            time.sleep(poll)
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
            state["window_step"] = step["id"]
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
            # Include the app's other dialogs, including cross-process owned popups.
            owner = user32.GetAncestor(win.handle, 3)  # GA_ROOTOWNER
            pid = win.process_id()
            for window in desktop.windows(visible_only=True):
                guard()
                if window.process_id() != pid and not (owner and user32.GetAncestor(window.handle, 3) == owner):
                    continue
                if not password(window) and pattern.search(window.element_info.name):
                    return False
                if window.handle != control.handle and any(
                        pattern.search(c.element_info.name) for c in window.descendants()
                        if not password(c) and c.is_visible()):
                    return False
    elif action not in ("launch", "wait_window"):
        raise ValueError("action")
    return True


capture = config.get("capture")
timeline = {"complete": False, "steps": []}
origin = time.monotonic()


def masks(windows):
    pattern = re.compile(capture["mask_name_re"])
    found = []
    for window in windows:
        for ctrl in [window, *window.descendants()]:
            if not ctrl.is_visible():
                continue
            if password(ctrl):
                kind = "password"
            elif pattern.search(ctrl.element_info.name):
                kind = "policy"
            else:
                continue
            rect = ctrl.rectangle()
            box = [rect.left, rect.top, rect.right, rect.bottom]
            if rect.right <= rect.left or rect.bottom <= rect.top:
                raise ValueError("mask bounds")
            found.append({"kind": kind, "rect": box})
    return found


class CaptureError(ValueError):
    def __init__(self, reason):
        super().__init__(reason)
        self.reason = reason


def save_masked(image, regions, offset, path, phase=None):
    guard()
    for region in regions:
        x, y = offset
        left, top, right, bottom = region["rect"]
        image.paste("black", (left-x, top-y, right-x, bottom-y))
    if phase:
        phase("save")
    try:
        image.save(path, "PNG")
    except (OSError, ValueError) as exc:
        raise CaptureError("save-failed") from exc


def physical_pixels():
    # UIA rectangles are physical pixels. Override pywinauto's process DPI
    # default on each capturing thread, including the watchdog apartment.
    aware = user32.SetThreadDpiAwarenessContext
    aware.argtypes = [ctypes.c_void_p]
    aware.restype = ctypes.c_void_p
    if not aware(-4):  # DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2
        raise CaptureError("dpi-unavailable")


def screen_frame(screen, path, phase=None):
    from PIL import ImageGrab
    physical_pixels()
    guard()
    if phase:
        phase("uia")
    regions = masks(screen.windows(visible_only=True))
    if phase:
        phase("capture")
    image = ImageGrab.grab()
    if image.size != (user32.GetSystemMetrics(0), user32.GetSystemMetrics(1)):
        raise CaptureError("scale-mismatch")
    guard()
    if phase:
        phase("uia")
    regions += masks(screen.windows(visible_only=True))
    save_masked(image, regions, (0, 0), path, phase=phase)
    return regions


class Recording:
    def __init__(self):
        self.stop = threading.Event()
        self.lock = threading.Lock()
        self.thread = None
        self.count = 0
        self.cancelled = False
        self.owner = None

    def begin(self, entry):
        if not capture:
            return
        with self.lock:
            self.owner = entry
        if self.thread is None and "reason" not in timeline:
            self.thread = threading.Thread(target=self.record, daemon=True)
            try:
                self.thread.start()
            except RuntimeError:
                self.thread = None
                timeline["reason"] = "recording-unavailable"

    def record(self):
        try:
            import pythoncom
            pythoncom.CoInitialize()
            try:
                screen = Desktop(backend="uia")
                folder = ROOT / "frames"
                folder.mkdir(exist_ok=True)
                tick = 0
                while True:
                    # A frame belongs to the step active at capture start, even
                    # when its write crosses a boundary. Empty ranges are null.
                    with self.lock:
                        owner = self.owner
                    pending = folder / "frame.tmp"
                    regions = screen_frame(screen, pending)
                    with self.lock:
                        if self.cancelled:
                            pending.unlink(missing_ok=True)
                            return
                        pending.replace(folder / f"{self.count+1:05d}.png")
                        self.count += 1
                        if owner["frames"] is None:
                            owner["frames"] = [self.count, self.count]
                        owner["frames"][1] = self.count
                        for region in regions:
                            if region not in owner["masks"]:
                                owner["masks"].append(region)
                    # Skip missed slots instead of bursting to catch up.
                    tick = max(tick + 1, int((time.monotonic()-origin)*capture["fps"]) + 1)
                    due = origin + tick / capture["fps"]
                    if self.stop.wait(max(0, due - time.monotonic())):
                        break
            finally:
                pythoncom.CoUninitialize()
        except Exception as exc:
            # A secure desktop ends capture, but already masked frames remain safe.
            if isinstance(exc, PermissionError) and str(exc) == "uac":
                return
            with self.lock:
                if not self.cancelled:
                    timeline["reason"] = "recording-unavailable"

    def close(self):
        self.stop.set()
        if self.thread:
            self.thread.join(timeout=capture["stop_timeout_sec"])
            with self.lock:
                if self.thread.is_alive():
                    self.cancelled = True
                    timeline["reason"] = "recording-truncated"

    def finish(self, entry, row, shot_masks, final):
        if not capture:
            return
        with self.lock:
            for region in shot_masks:
                if region not in entry["masks"]:
                    entry["masks"].append(region)
            entry.update(end_ms=entry["start_ms"] + row["ms"], result=row["result"])
            if "reason" in row:
                entry["reason"] = row["reason"]
            timeline["steps"].append(entry)
        if not final:
            return
        if timeline.get("reason") == "recording-unavailable":
            for prior in timeline["steps"]:
                prior["frames"] = None
        timeline["complete"] = (timeline.get("reason") != "recording-truncated"
                                and len(timeline["steps"]) == len(config["steps"])
                                and all(s["result"] in ("pass", "skip") for s in timeline["steps"]))
        pending = ROOT / "timeline.tmp"
        pending.write_text(json.dumps(timeline), encoding="utf-8")
        pending.replace(ROOT / "timeline.json")


recording = Recording()


def control_tree(control, depth=0):
    # Structure only. Never serialize UIA names, values or password descendants.
    if password(control):
        return {"role": "Edit", "children": []}
    return {"role": control.element_info.control_type,
            "children": [control_tree(c, depth+1) for c in control.children()
                         if c.is_visible()] if depth < 8 else []}


def snapshot(window, screen, frame, phase=None, vision=None, on_frame=None):
    guard()
    regions = []
    if capture:
        physical_pixels()
        if phase:
            phase("uia")
        rect = window.rectangle()
        regions = masks(screen.windows(visible_only=True))
        if phase:
            phase("capture")
        image = window.capture_as_image()
        if phase:
            phase("uia")
        regions += masks(screen.windows(visible_only=True))
        after = window.rectangle()
        if ((after.left, after.top) != (rect.left, rect.top)
                or image.size != (rect.right-rect.left, rect.bottom-rect.top)):
            raise CaptureError("scale-mismatch")
        save_masked(image, regions, (rect.left, rect.top), frame, phase=phase)
        digest = hashlib.sha256(frame.read_bytes()).hexdigest()
        if on_frame:
            on_frame(digest, regions)
        if vision is not None:
            try:
                vision.update(origin=[rect.left, rect.top], tree=control_tree(window))
            except Exception:
                pass  # UIA metadata is optional; retain the masked failure frame.
        return digest, regions
    else:
        if phase:
            phase("capture")
        image = window.capture_as_image()
        if phase:
            phase("save")
        image.save(frame, "PNG")
    if phase:
        phase("save")
    return hashlib.sha256(frame.read_bytes()).hexdigest(), regions


def failure_snapshot(window, final, vision=None):
    # The original UIA apartment may be blocked. Reacquire the same HWND
    # in a fresh apartment and bound this best-effort operation too.
    result = []
    error = []
    phase = ["uia"]
    frame = pending = final.with_suffix(".failure")
    # Metadata is private to the worker: it may finish after the watchdog returns.
    worker_vision = {} if vision is not None else None

    def set_phase(name):
        phase[0] = name

    def take():
        try:
            import pythoncom
            set_phase("uia")
            pythoncom.CoInitialize()
            try:
                guard()
                screen = Desktop(backend="uia")
                if window is not None:
                    target, = [w for w in screen.windows(visible_only=True) if w.handle == window.handle]
                    def frame_ready(digest, regions):
                        result.append((digest, regions, "window"))

                    snapshot(target, screen, frame, phase=set_phase, vision=worker_vision,
                             on_frame=frame_ready)
                    return
                handle = user32.GetForegroundWindow()
                if handle:
                    try:
                        target, = [w for w in screen.windows(visible_only=True) if w.handle == handle]
                        result.append((*snapshot(target, screen, frame, phase=set_phase), "foreground"))
                        return
                    except (PermissionError, CaptureError):
                        raise
                    except Exception:
                        # Foreground may have disappeared or changed bounds.
                        pass
                regions = screen_frame(screen, frame, phase=set_phase)
                set_phase("save")
                result.append((hashlib.sha256(frame.read_bytes()).hexdigest(), regions, "screen"))
            finally:
                pythoncom.CoUninitialize()
        except CaptureError as exc:
            error.append(exc.reason)
        except Exception:
            error.append("capture-failed")

    worker = threading.Thread(target=take, daemon=True)
    try:
        worker.start()
        worker.join(timeout=capture["stop_timeout_sec"])
    except RuntimeError:
        return None, "capture-failed"
    timed_out = worker.is_alive()
    failed_phase = phase[0]
    if result:
        try:
            pending.replace(final)
        except OSError:
            pending.unlink(missing_ok=True)
            return None, "save-failed"
        if not timed_out and vision is not None and worker_vision:
            vision.update(worker_vision)
        return result[0], None
    # A late writer may still finish into the pending name; it never
    # becomes the step frame and the run exits right after.
    try:
        pending.unlink(missing_ok=True)
    except PermissionError:
        # Windows denies deletion while the timed-out encoder holds the file.
        # The private .failure path is never collected as a step image.
        if not timed_out:
            raise
    if timed_out:
        timeout_reasons = {
            "uia": "uia-frozen",
            "capture": "capture-timeout",
            "save": "save-timeout",
        }
        return None, timeout_reasons.get(failed_phase, "capture-timeout")
    return None, error[0] if error else "capture-failed"


def run(step, state):
    started = time.monotonic()
    row = {"id": step["id"]}
    entry = dict(id=step["id"], caption="win_scenario.caption." + step["id"],
                 start_ms=round((started-origin)*1000), frames=None, masks=[])
    last = step is config["steps"][-1]
    frame = ROOT / (step["id"] + ".png")
    shot_masks = []
    if "skip" in step:
        row.update(result="skip", reason=step["skip"], ms=0)
        if step.get("new_only") is False:
            row["new_only"] = False
        if last:
            recording.close()
        recording.finish(entry, row, [], last)
        publish(row)
        return True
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
            if step.get("new_only") is False:
                row["new_only"] = False
                if result == "pass" and step.get("expect", {}).get("exists"):
                    row.update(result="fail", reason="opt-out-window")
            final = last or row["result"] != "pass"
            evidence = row.copy()
            if final:
                recording.close()
            regions = shot_masks
            if (capture and evidence["result"] in ("fail", "timeout")
                    and evidence.get("reason") != "stale-window"):
                vision = {} if (step["action"] == "expect" and capture.get("vision") == "uia-v1"
                                and state.get("window_step") == step["id"]) else None
                shot, snapshot_reason = failure_snapshot(state.get("window"), frame, vision)
                if shot and vision:
                    entry["vision"] = vision
                if shot:
                    evidence["sha256"], regions, entry["snapshot_source"] = shot
                else:
                    # Masked final frame could not be captured. Store no image, only metadata.
                    evidence.pop("sha256", None)
                    frame.unlink(missing_ok=True)
                    entry.update(snapshot_source="none", snapshot_reason=snapshot_reason,
                                 snapshot_ms=round((time.monotonic()-origin)*1000))
            recording.finish(entry, evidence, regions, final)
            publish(evidence)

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
        recording.begin(entry)
        result = "pass" if execute(step, row, state, started + step["timeout_sec"]) else "fail"
    except PermissionError as exc:
        result = "needs-human" if str(exc) == "uac" else "fail"
    except Exception:
        result = "fail"
    if result == "needs-human" or secure():
        result = "needs-human"
    elif (not finished.is_set() and row.get("reason") != "stale-window"
          and (result == "pass" or not capture)):
        try:
            # A late UIA return must never overwrite watchdog evidence.
            pending = frame.with_suffix(".pending")
            digest, regions = snapshot(state["window"], desktop, pending)
            with lock:
                if not finished.is_set():
                    pending.replace(frame)
                    row["sha256"], shot_masks = digest, regions
        except Exception:
            result = "fail"
    finish("needs-human" if secure() else result)
    return row["result"] == "pass"


state = {}
for step in config["steps"]:
    if not run(step, state):
        break
