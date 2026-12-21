"""Exercise the deployed script with an isolated desktop and Windows API doubles."""
import ctypes
from datetime import datetime, timezone
import json
import os
import subprocess
from pathlib import Path
import re
import sys
import tempfile
import threading
import time
from types import SimpleNamespace
import unittest
from unittest.mock import MagicMock, patch


class Window:
    def __init__(self, handle, name, children=(), pid=7):
        self.handle, self.pid, self._children = handle, pid, children
        self.element_info = SimpleNamespace(name=name, control_type="Window",
                                            element=SimpleNamespace(CurrentIsPassword=False))

    def process_id(self):
        return self.pid

    def descendants(self):
        return self._children

    def children(self):
        return self._children

    def is_visible(self):
        return True

    def rectangle(self):
        return SimpleNamespace(left=10, top=20, right=110, bottom=120)

    def capture_as_image(self):
        return SimpleNamespace(size=(100, 100), paste=MagicMock(),
                               save=lambda path, fmt: path.write_bytes(b"frame"))


INSTALL = {"args": ["/S"], "dir": "C:/Programs/Atelier", "exe": "Atelier.exe",
           "uninstall_display_re": "^Atelier(?: \\d[\\w.-]*)?$"}
EXE = "C:/Programs/Atelier\\Atelier.exe"
LAUNCHED_AT = 1700000000  # the runner's patched time.time()


class Installer:
    """A GUI installer: the launch returns at once; the install lands `land` seconds after the parent exits
    (NSIS child copy still running until then). `trace` = an earlier install already on the machine."""

    def __init__(self, clock, rc=0, folder=True, key=True, late=1, land=0, version="0.4.18",
                 touch_exe=True, trace=None, file_version=(0, 4, 18)):
        self.clock, self.rc, self.folder, self.key, self.late, self.land = clock, rc, folder, key, late, land
        self.version, self.touch_exe, self.trace, self.file_version = version, touch_exe, trace, file_version
        self.exit_at, self.argv = None, None

    def start(self, argv, **kwargs):
        self.argv = argv
        proc = MagicMock()
        proc.returncode = None  # a shell launch would read this (or a stale $LASTEXITCODE) right now
        proc.poll.side_effect = lambda: proc.returncode
        def wait(timeout=None):
            self.clock[0] += self.late
            self.exit_at = self.clock[0]
            proc.returncode = self.rc
            return self.rc
        proc.wait.side_effect = wait
        return proc

    @property
    def landed(self):
        return self.exit_at is not None and self.clock[0] >= self.exit_at + self.land

    @property
    def has_dir(self):
        return self.landed and self.folder or self.trace is not None

    def entry(self):
        if self.landed and self.key:
            return self.version
        return self.trace["version"] if self.trace else False

    def mtime(self, path):
        if path == EXE and self.landed and self.touch_exe:
            return LAUNCHED_AT + 1
        if path == EXE and self.trace:
            return LAUNCHED_AT - 86400
        raise OSError("absent")

    def wire(self, api, proc):
        ms, ls = self.file_version[0] << 16 | self.file_version[1], self.file_version[2] << 16
        api.GetFileVersionInfo.side_effect = lambda path, sub: {"FileVersionMS": ms, "FileVersionLS": ls}
        # The NSIS child copy lives until the install lands; the installed app (same name) is inside the folder.
        proc.EnumProcesses.side_effect = lambda: [41, 42] if not self.landed else [42]
        proc.GetModuleFileNameEx.side_effect = lambda handle, module: {
            41: "C:\\Temp\\nsis\\installer.exe", 42: "C:\\Programs\\Atelier\\installer.exe"}[handle.pid]

    def registry(self):
        class Key:
            def __init__(self, name=None):
                self.name = name
            def __enter__(self):
                return self
            def __exit__(self, *exc):
                return False
        def open_key(parent, sub, *args):
            if isinstance(parent, Key):
                return Key(sub)
            if self.entry() is False:
                raise OSError("absent")
            return Key()
        def enum_key(key, index):
            if index >= (0 if self.entry() is False else 1):
                raise OSError("end")
            return "{0a1b}"
        def query(key, value):
            version = self.entry()
            if value == "DisplayName":
                return ("Atelier " + (version or ""), 1)
            if version is None:
                raise OSError("no value")
            return (version, 1)
        return SimpleNamespace(HKEY_CURRENT_USER=1, HKEY_LOCAL_MACHINE=2, KEY_READ=0x20019,
                               KEY_WOW64_64KEY=0x100, KEY_WOW64_32KEY=0x200, OpenKey=open_key, EnumKey=enum_key,
                               QueryValueEx=query)


def frame_paths(paths):
    return sorted(path.as_posix() for path in paths)


class RunnerTest(unittest.TestCase):
    def replay(self, before, after, *, uac=False, launch=False, action="expect", expect=None, run_mock=None,
               installer=None, read="atelier", install_timeout=2, capture=False, unavailable=False, timing=None,
               block_locate=False, foreground=0, frozen=False, display=None, **options):
        run = run_mock or MagicMock()
        step = dict(id="atelier", action=action, irreversible=False, timeout_sec=2,
                    target={"title_re": "^Atelier"}, expect=expect or {"exists": True}, **options)
        config = dict(steps=[step], evidence_labels=[], poll_ms=500)
        if capture:
            config["capture"] = dict(fps=2, stop_timeout_sec=3, mask_name_re="Secret", vision="uia-v1")
        if launch:
            config["installer"] = "installer.exe"
            config["install"] = INSTALL
            config["steps"].insert(0, dict(id="install", action="launch", target="signed_installer",
                                           irreversible=True, approved=True, timeout_sec=install_timeout,
                                           window={"title_re": "^Setup"}))
        clock = [0]
        fake = installer or Installer(clock)
        fake.clock = clock  # the runner's monotonic clock
        popen = MagicMock(side_effect=fake.start)
        startfile = MagicMock()
        desktop = MagicMock()
        def windows(title_re=None, **kwargs):
            if block_locate and title_re:
                invoke()
            if frozen == "hang" and "flush" in self.order:
                # UIA stops answering in the fresh apartment too.
                original_wait(exited, 5)
                raise OSError("uia frozen")
            # The pre-launch snapshot is the only visible_only=False query; after launch = after Popen.
            initial = not popen.called if launch else kwargs.get("visible_only") is False
            return [w for w in (before if initial else after)
                    if not title_re or re.match(title_re, w.element_info.name)]
        desktop.windows.side_effect = windows
        user = MagicMock()
        user.OpenInputDesktop.return_value = 0 if uac else 1
        def desktop_name(handle, index, buf, size, needed):
            buf.value = "Default"
            return True
        user.GetUserObjectInformationW.side_effect = desktop_name
        user.GetForegroundWindow.return_value = foreground
        user.FindWindowW.return_value = 0
        user.GetAncestor.side_effect = lambda handle, flag: handle
        user.GetSystemMetrics.return_value = 100
        api = MagicMock()
        api.OpenProcess.side_effect = lambda access, inherit, pid: SimpleNamespace(
            pid=pid, Close=lambda: None)
        proc = MagicMock()
        self.desktop = desktop
        self.screen = Window(0, "screen").capture_as_image()
        grab = MagicMock(return_value=self.screen)
        if display:
            display(user, grab, step)
        if unavailable:
            grab.side_effect = OSError()

        proc.GetProcessTimes.side_effect = lambda h: {
            "CreationTime": None if h.pid == 10 else datetime(2099 if h.pid == 9 else 2000, 1, 1, tzinfo=timezone.utc)}
        modules = dict(pywinauto=SimpleNamespace(Desktop=lambda **kw: desktop),
                       win32api=api, win32process=proc, pythoncom=MagicMock(),
                       PIL=SimpleNamespace(ImageGrab=SimpleNamespace(grab=grab)))
        modules["winreg"] = fake.registry()
        fake.wire(api, proc)
        source = Path(__file__).with_name("uia_runner.py")
        real_isdir = os.path.isdir
        exited = threading.Event()
        release = threading.Event()
        ready = threading.Condition()
        original_wait = threading.Event.wait
        original_join = threading.Thread.join
        original_replace = Path.replace
        waiting = threading.Event()

        def replace(path, target):
            saved = original_replace(path, target)
            if target.name == "timeline.json":
                self.order.append("timeline")
            return saved

        self.ticks = []
        self.order = []
        recorder = None

        def grab_frame():
            nonlocal recorder
            if "flush" in self.order:
                if frozen:
                    raise OSError("uia frozen")
                return self.fallback
            recorder = threading.current_thread()
            with ready:
                self.ticks.append(round(clock[0], 3))
                ready.notify_all()
            if timing != "short" and len(self.ticks) == 4:
                original_wait(release, 5)
            return self.screen

        def wait(event, timeout=None):
            if threading.current_thread() is recorder and timeout is not None and not event.is_set():
                if timing == "short":
                    with ready:
                        due = round(clock[0] + timeout, 6)
                        waiting.set()
                        ready.notify_all()
                        ready.wait_for(lambda: clock[0] >= due or event.is_set(), 3)
                else:
                    clock[0] += timeout
                return event.is_set()
            return original_wait(event, timeout)

        def join(thread, timeout=None):
            if thread is recorder:
                self.order.append(("join", timeout))
                if timing != "truncated":
                    release.set()
                with ready:
                    ready.notify_all()
            original_join(thread, timeout)

        def invoke():
            with ready:
                if timing == "short":
                    ready.wait_for(waiting.is_set, 3)
                    clock[0] = round(clock[0] + .05, 3)
                    ready.notify_all()
                    if clock[0] == .1:
                        ready.wait_for(lambda: len(self.ticks) >= 2, 3)
                    return
                ready.wait_for(lambda: len(self.ticks) == 4, 3)
                if timing == "secure":
                    user.OpenInputDesktop.return_value = 0
                else:
                    clock[0] = 2
            exited.wait(5)  # UIA remains blocked until watchdog exits.

        def exit_process(code):
            self.order.append(("exit", code))
            release.set()
            exited.set()

        if timing:
            if block_locate:
                self.fallback = after[0].capture_as_image()
                after[0].capture_as_image = lambda: self.fallback
                def save(path, fmt):
                    self.order.append("snapshot")
                    self.pastes = list(self.fallback.paste.call_args_list)
                    path.write_bytes(b"frame")
                self.fallback.save = save
            else:
                after[0].invoke = invoke
            grab.side_effect = grab_frame
            if timing == "short":
                config["capture"]["fps"] = 10
                config["steps"] = [dict(step, id=name) for name in ("one", "two", "atelier")]
            if timing == "truncated":
                config["capture"]["stop_timeout_sec"] = .01
            def uninitialize():
                if threading.current_thread() is recorder:
                    self.order.append("flush")
            modules["pythoncom"].CoUninitialize.side_effect = uninitialize

        bound = sum(st["timeout_sec"] for st in config["steps"])
        def sleep(delay):
            clock[0] += delay
            if clock[0] > bound + delay:
                raise AssertionError("unbounded poll")
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "scenario.json").write_text(json.dumps(config))
            with patch.dict(sys.modules, modules), patch.object(sys, "platform", "win32"), \
                    patch.object(sys, "prefix", tmp), patch.object(sys, "stdout", None), \
                    patch.object(ctypes, "WinDLL", return_value=user, create=True), \
                    patch.object(time, "monotonic", lambda: clock[0]), patch.object(time, "sleep", sleep), \
                    patch.object(subprocess, "run", run), patch.object(subprocess, "Popen", popen), \
                    patch.object(os, "startfile", startfile, create=True), \
                    patch.object(os.path, "isdir", lambda d: fake.has_dir if d == INSTALL["dir"] else real_isdir(d)), \
                    patch.object(os.path, "getmtime", fake.mtime), \
                    patch.object(os, "_exit", exit_process), patch.object(threading.Event, "wait", wait), \
                    patch.object(threading.Thread, "join", join), patch.object(Path, "replace", replace), \
                    patch.object(time, "time", return_value=LAUNCHED_AT):
                exec(compile(source.read_bytes(), str(source), "exec"),
                     {"__file__": str(root / source.name), "__name__": "__main__"})
                if recorder:
                    original_join(recorder, 3)
            self.assertFalse(startfile.called)  # the runner launches with Popen and waits; never os.startfile
            if capture:
                self.timeline = json.loads((root / "timeline.json").read_text())
                self.files = frame_paths(path.relative_to(root) for path in root.rglob("*.png"))
            return json.loads((root / (read + ".step.json")).read_text())

    def test_launch_checks_signature_with_windows_powershell_51(self):
        # WIN-SCENARIO-RUNNER-PS51: absolute %SystemRoot% powershell.exe (never pwsh) · a pwsh 7 parent's PSModulePath is dropped
        for root, expected in (("D:\\Win", "D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"),
                               ("", "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe")):
            with self.subTest(root=root):
                run = MagicMock()
                with patch.dict(os.environ, {"SystemRoot": root, "PSModulePath": "C:\\pwsh7\\Modules"}):
                    self.replay([], [Window(2, "Setup"), Window(3, "Atelier")], launch=True, run_mock=run)
                args, kwargs = run.call_args_list[0]
                self.assertEqual(args[0][0], expected)
                self.assertNotIn("pwsh", " ".join(args[0]))
                self.assertEqual([k for k in kwargs["env"] if k.upper() == "PSMODULEPATH"], [])
                self.assertEqual(kwargs["env"]["UIA_INSTALLER"], "installer.exe")

    def test_install_waits_for_the_installer_process_not_the_launch(self):
        # WIN-INSTALL-PROBE-WAIT (rtcu8): the launch returns at once with no folder yet; the waited rc decides.
        fake = Installer([0])
        row = self.replay([], [Window(2, "Setup")], launch=True, installer=fake, read="install")
        self.assertEqual(fake.argv, ["installer.exe", "/S"])
        self.assertEqual(row["result"], "pass")
        self.assertEqual({k: row["install"][k] for k in ("rc", "dir", "key", "fresh", "busy")},
                         {"rc": 0, "dir": True, "key": True, "fresh": True, "busy": False})
        self.assertGreaterEqual(row["install"]["ms"], fake.late * 1000)

    def test_install_parent_exits_early_then_polls_until_the_key_lands(self):
        # r1 must: the parent exits rc 0 and the child copy registers the key 2 s later -> pass, not an instant fail.
        fake = Installer([0], land=2)
        row = self.replay([], [Window(2, "Setup")], launch=True, installer=fake, read="install", install_timeout=5)
        self.assertEqual((row["result"], row["install"]["key"], row["install"]["busy"]), ("pass", True, False))
        self.assertGreaterEqual(row["install"]["ms"], (fake.late + fake.land) * 1000)

    def test_install_earlier_trace_without_the_new_version_fails(self):
        # r1 must: an old install's folder and key (0.4.17) must not pass for a run that never landed 0.4.18.
        fake = Installer([0], key=False, touch_exe=False, trace={"version": "0.4.17"}, land=60)
        row = self.replay([], [Window(2, "Setup")], launch=True, installer=fake, read="install")
        self.assertEqual((row["result"], row["install"]["dir"], row["install"]["key"], row["install"]["fresh"]),
                         ("fail", True, True, False))
        self.assertIn(row["reason"], ("install-stale", "install-busy"))
        # Same trace, and the new version does land: pass on the DisplayVersion, even without an exe rewrite.
        fake = Installer([0], touch_exe=False, trace={"version": "0.4.17"})
        row = self.replay([], [Window(2, "Setup")], launch=True, installer=fake, read="install")
        self.assertEqual((row["result"], row["install"]["fresh"]), ("pass", True))

    def test_install_rc_zero_without_folder_or_uninstall_key_fails(self):
        for missing, reason in (("folder", "install-dir"), ("key", "install-key")):
            with self.subTest(missing=missing):
                fake = Installer([0], **{missing: False})
                row = self.replay([], [Window(2, "Setup")], launch=True, installer=fake, read="install")
                self.assertEqual((row["result"], row["reason"], row["install"]["rc"]), ("fail", reason, 0))

    def test_install_nonzero_rc_fails_and_carries_the_rc(self):
        fake = Installer([0], rc=2)
        row = self.replay([], [Window(2, "Setup")], launch=True, installer=fake, read="install")
        self.assertEqual((row["result"], row["reason"], row["install"]["rc"]), ("fail", "install-rc", fake.rc))

    def test_old_process_new_handle(self):
        row = self.replay([Window(1, "Other")], [Window(2, "Atelier")])
        self.assertEqual((row["result"], row.get("reason")), ("fail", "stale-window"))

    def test_unreadable_creation_time(self):
        row = self.replay([], [Window(2, "Atelier", pid=10)])
        self.assertEqual((row["result"], row["reason"]), ("fail", "stale-window"))

    def test_failed_expect_exports_structure_without_password_values(self):
        field = Window(2, "private")
        field.element_info.element.CurrentIsPassword = True
        win = Window(1, "Atelier", [field, Window(3, "Install WSL")], pid=9)
        row = self.replay([], [win], capture=True, expect={"absent_re": "install WSL"})
        self.assertEqual(row["result"], "fail")
        self.assertEqual(self.timeline["steps"][0]["vision"], {
            "origin": [10, 20], "tree": {"role": "Window", "children": [
                {"role": "Edit", "children": []}, {"role": "Window", "children": []}]}})

    def test_capture(self):
        field = Window(2, "private")
        field.element_info.element.CurrentIsPassword = True
        win = Window(1, "Atelier", [field, Window(3, "Secret")], pid=9)
        shot = win.capture_as_image()
        win.capture_as_image = lambda: shot
        row = self.replay([win], [win], capture=True, new_only=False, expect={"absent_re": "WSL"})
        self.assertEqual(row["result"], "pass")
        self.assertEqual(self.files, ["atelier.png", "frames/00001.png"])
        self.screen.paste.assert_any_call("black", (10, 20, 110, 120))
        shot.paste.assert_any_call("black", (0, 0, 100, 100))
        self.assertEqual(self.timeline, {"complete": True, "steps": [
            dict(id="atelier", caption="win_scenario.caption.atelier", result="pass",
                 start_ms=0, end_ms=0, frames=[1, 1], masks=[
                     dict(kind="password", rect=[10, 20, 110, 120]),
                     dict(kind="policy", rect=[10, 20, 110, 120])])]})

    def test_elangram_physical_pixels(self):
        for scale, bounds, field, local in [
            (100, (10, 20, 110, 120), (30, 40, 60, 50), (20, 20, 50, 30)),
            (150, (15, 30, 165, 180), (45, 60, 90, 75), (30, 30, 75, 45)),
        ]:
            with self.subTest(scale=scale):
                dpi = threading.local()
                writes = []
                def image(size):
                    # A virtualized grab returns logical pixels. UIA always reports physical pixels.
                    shot = SimpleNamespace(size=size if getattr(dpi, "context", None) == -4 else (100, 100),
                                           paste=MagicMock())
                    def save(path, fmt):
                        writes.append((path.suffix, [call.args for call in shot.paste.call_args_list]))
                        path.write_bytes(b"frame")
                    shot.save = save
                    return shot
                def display(user, grab, step):
                    step["target"]["title_re"] = "^Elangram$"
                    user.SetThreadDpiAwarenessContext.side_effect = lambda value: setattr(dpi, "context", value) or 1
                    user.GetSystemMetrics.return_value = 300
                    grab.side_effect = lambda: image((300, 300))
                token = Window(2, "Secret")
                win = Window(1, "Elangram", [token])
                def rectangle(left, top, right, bottom):
                    return SimpleNamespace(left=left, top=top, right=right, bottom=bottom)
                win.rectangle = lambda: rectangle(*bounds)
                token.rectangle = lambda: rectangle(*field)
                win.capture_as_image = lambda: image((scale, scale))
                other = Window(3, "Install WSL", [Window(4, "Install WSL")], pid=8)
                row = self.replay([], [win, other], capture=True, new_only=False, display=display,
                                  expect={"absent_re": "install WSL"})
                self.assertEqual((row["result"], row["new_only"]), ("pass", False))
                self.assertCountEqual(writes, [(".pending", [("black", local)] * 2),
                                               (".tmp", [("black", field)] * 2)])

    def test_short_steps_share_clock(self):
        self.replay([], [Window(1, "Atelier", pid=9)], action="invoke", capture=True, timing="short")
        self.assertEqual(self.ticks, [0, .1])
        self.assertEqual([s["end_ms"] for s in self.timeline["steps"]], [50, 100, 150])
        self.assertEqual([s["frames"] for s in self.timeline["steps"]], [[1, 1], [2, 2], None])

    def test_watchdog_flushes_first_step(self):
        row = self.replay([], [Window(1, "Atelier", pid=9)], action="invoke", capture=True, timing="blocked")
        self.assertEqual(row["result"], "timeout")
        self.assertEqual(self.ticks, [0, .5, 1, 1.5])
        self.assertEqual(self.order, [("join", 3), "flush", "timeline", ("exit", 1)])
        self.assertFalse(self.timeline["complete"])
        self.assertEqual(self.timeline["steps"][0]["frames"], [1, 4])
        self.assertIn("sha256", row)
        self.assertIn("atelier.png", self.files)
        self.assertEqual(self.timeline["steps"][0]["snapshot_source"], "window")

    def test_watchdog_blocked_locate(self):
        for handle, source, box in [(0, "screen", (10, 20, 110, 120)), (1, "foreground", (0, 0, 100, 100))]:
            with self.subTest(source=source):
                field = Window(2, "private")
                field.element_info.element.CurrentIsPassword = True
                win = Window(1, "Atelier", [field, Window(3, "Secret")], pid=9)
                row = self.replay([], [win], capture=True, timing="blocked", block_locate=True, foreground=handle)
                self.assertEqual(row["result"], "timeout")
                self.assertIn("atelier.png", self.files)
                self.assertIn("sha256", row)
                self.assertFalse(self.timeline["complete"])
                step = self.timeline["steps"][0]
                self.assertEqual(step["snapshot_source"], source)
                self.assertEqual([m["kind"] for m in step["masks"]], ["password", "policy"])
                self.assertEqual([c.args for c in self.pastes], [("black", box)] * 4)
                self.assertEqual(self.order, [("join", 3), "flush", "snapshot", "timeline", ("exit", 1)])

    def test_watchdog_frozen_uia_stores_metadata_only(self):
        # UIA cannot answer, so masks cannot be computed: no image at all,
        # only the uia-frozen reason and the moment on the timeline.
        # raise = the screen grab fails · hang = UIA never answers the mask
        # query and the bounded worker is abandoned at stop_timeout_sec.
        # First step, no window acquired yet (locate itself is blocked):
        # failure_snapshot tries the foreground window (handle 1) or the
        # screen (handle 0) and, when neither answers, keeps metadata only.
        for frozen, foreground in ((True, 0), ("hang", 0), ("hang", 1)):
            with self.subTest(frozen=frozen, foreground=foreground):
                writes = []
                def display(user, grab, step):
                    def save(path, fmt):
                        writes.append([call.args for call in self.screen.paste.call_args_list])
                        self.screen.paste.reset_mock()
                        path.write_bytes(b"frame")
                    self.screen.save = save
                win = Window(1, "Atelier", [Window(2, "Secret")], pid=9)
                row = self.replay([], [win], capture=True, timing="blocked", display=display,
                                  block_locate=True, frozen=frozen, foreground=foreground)
                self.assertEqual(writes, [[("black", (10, 20, 110, 120))] * 2] * 4)
                self.assertEqual(row["result"], "timeout")
                self.assertNotIn("sha256", row)
                self.assertNotIn("atelier.png", self.files)
                self.assertFalse([f for f in self.files if not f.startswith("frames/")])
                step = self.timeline["steps"][0]
                expected_reason = "capture-failed" if frozen is True else "uia-frozen"
                self.assertEqual((step["snapshot_source"], step["snapshot_reason"]), ("none", expected_reason))
                self.assertIsInstance(step["snapshot_ms"], int)
                self.assertGreaterEqual(step["snapshot_ms"], step["start_ms"])
                self.assertEqual(self.order, [("join", 3), "flush", "timeline", ("exit", 1)])

    def test_failure_snapshot_distinguishes_capture_errors_from_uia_frozen(self):
        for expected in ("dpi-unavailable", "scale-mismatch", "save-failed"):
            with self.subTest(expected=expected):
                def display(user, grab, step):
                    if expected == "dpi-unavailable":
                        def aware(ctx):
                            return 0 if "flush" in self.order else 1
                        user.SetThreadDpiAwarenessContext.side_effect = aware
                    elif expected == "scale-mismatch":
                        user.GetSystemMetrics.return_value = 300

                win = Window(1, "Atelier", pid=9)
                if expected == "save-failed":
                    shot = win.capture_as_image()
                    shot.save = MagicMock(side_effect=OSError("disk full"))
                    win.capture_as_image = lambda: shot
                    row = self.replay([], [win], action="invoke", capture=True, timing="blocked", display=display)
                else:
                    row = self.replay([], [win], capture=True, timing="blocked",
                                      display=display, block_locate=True, foreground=0)
                self.assertEqual(row["result"], "timeout")
                self.assertNotIn("sha256", row)
                step = self.timeline["steps"][0]
                self.assertEqual((step["snapshot_source"], step["snapshot_reason"]), ("none", expected))

    def test_secure_blocked_locate(self):
        row = self.replay([], [Window(1, "Atelier")], capture=True, timing="secure", block_locate=True)
        self.assertEqual(row["reason"], "uac")
        self.assertNotIn("sha256", row)
        self.assertNotIn("atelier.png", self.files)
        self.assertNotIn("snapshot_source", self.timeline["steps"][0])
        self.assertEqual(self.order, [("join", 3), "flush", "timeline", ("exit", 1)])

    def test_watchdog_truncated(self):
        self.replay([], [Window(1, "Atelier", pid=9)], action="invoke", capture=True, timing="truncated")
        self.assertEqual(self.timeline.get("reason"), "recording-truncated")
        self.assertFalse(self.timeline["complete"])
        self.assertEqual(self.timeline["steps"][0]["frames"], [1, 3])
        self.assertNotIn("frames/00004.png", self.files)

    def test_watchdog_secure_desktop_preserves_only_safe_frames(self):
        row = self.replay([], [Window(1, "Atelier", pid=9)], action="invoke", capture=True, timing="secure")
        self.assertEqual(row["result"], "needs-human")
        self.assertEqual(self.order, [("join", 3), "flush", "timeline", ("exit", 1)])
        self.assertFalse(self.timeline["complete"])
        self.assertEqual(self.timeline["steps"][0]["frames"], [1, 3])
        self.assertEqual(self.files, ["frames/00001.png", "frames/00002.png", "frames/00003.png"])

    def test_capture_uac_never_takes_window_shot(self):
        row = self.replay([], [], capture=True, uac=True)
        self.assertEqual(row["result"], "needs-human")
        self.assertFalse(self.timeline["complete"])
        self.assertEqual(self.files, [])

    def test_capture_failed_step_is_incomplete(self):
        row = self.replay([], [Window(1, "Atelier", pid=9)], capture=True,
                          expect={"absent_re": "WSL"})
        self.assertEqual(row["result"], "fail")
        self.assertFalse(self.timeline["complete"])
        self.assertEqual(self.timeline["steps"][0]["result"], "fail")

    def test_recording_unavailable(self):
        row = self.replay([], [Window(2, "Atelier", pid=9)], capture=True, unavailable=True)
        self.assertEqual(row["result"], "pass")
        self.assertEqual(self.files, ["atelier.png"])
        self.assertEqual(self.timeline["reason"], "recording-unavailable")
        self.assertIsNone(self.timeline["steps"][0]["frames"])

    def test_skip(self):
        row = self.replay([], [], capture=True, skip="not-in-release")
        self.assertEqual(row, dict(id="atelier", result="skip", reason="not-in-release", ms=0))
        self.desktop.windows.assert_not_called()
        self.assertEqual(self.files, [])
        self.assertIsNone(self.timeline["steps"][0]["frames"])

    def test_stale_window(self):
        old = Window(1, "Atelier")
        for action in ("expect", "wait_window"):
            with self.subTest(action=action):
                row = self.replay([old], [old], action=action)
                self.assertEqual((row["result"], row.get("reason")), ("fail", "stale-window"))

    def test_snapshot_precedes_launch_and_survives_step_change(self):
        old = Window(1, "Atelier")
        after = [old, Window(2, "Setup", pid=9), Window(3, "Atelier", pid=9)]
        self.assertEqual(self.replay([old], after, launch=True)["result"], "pass")

    def test_reused_handle_from_another_preexisting_process(self):
        row = self.replay([Window(1, "Other")], [Window(1, "Atelier", pid=8)])
        self.assertEqual((row["result"], row.get("reason")), ("fail", "stale-window"))

    def test_fresh_and_opt_out(self):
        old = Window(1, "Atelier")
        self.assertEqual(self.replay([old], [old, Window(2, "Atelier", pid=9)])["result"], "pass")
        self.assertEqual(self.replay([old], [Window(1, "Atelier", pid=9)])["result"], "pass")
        row = self.replay([old], [old], new_only=False)
        self.assertEqual((row["new_only"], row["result"], row["reason"]), (False, "fail", "opt-out-window"))

    def test_expect_fails_on_second_dialog_child(self):
        main = Window(1, "Atelier", [Window(2, "Ready")], pid=9)
        dialog = Window(3, "Setup", [Window(4, "Install WSL")], pid=9)
        check = {"absent_re": "install WSL"}
        self.assertEqual(self.replay([], [main], expect=check)["result"], "pass")
        row = self.replay([], [main, dialog], expect=check)
        self.assertEqual(row["result"], "fail")

    def test_cross_process_dialog_requires_shared_root_owner(self):
        main = Window(1, "Atelier", [Window(2, "Ready")], pid=9)
        dialog = Window(3, "Setup", [Window(4, "Install WSL")], pid=8)
        for owner, expected in ((3, "pass"), (1, "fail")):
            with self.subTest(owner=owner):
                def display(user, grab, step):
                    user.GetAncestor.side_effect = lambda handle, flag: owner if handle == 3 and flag == 3 else handle

                row = self.replay([], [main, dialog], display=display, expect={"absent_re": "Install WSL"})
                self.assertEqual(row["result"], expected)

    def test_uac_stops_without_frame(self):
        row = self.replay([], [], uac=True)
        self.assertEqual(row, {"id": "atelier", "result": "needs-human", "reason": "uac", "ms": 0})


if __name__ == "__main__":
    unittest.main()
