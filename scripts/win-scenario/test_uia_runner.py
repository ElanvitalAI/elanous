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
import time
from types import SimpleNamespace
import unittest
from unittest.mock import MagicMock, patch


class Window:
    def __init__(self, handle, name, children=(), pid=7):
        self.handle, self.pid, self.children = handle, pid, children
        self.element_info = SimpleNamespace(name=name, control_type="Window",
                                            element=SimpleNamespace(CurrentIsPassword=False))

    def process_id(self):
        return self.pid

    def descendants(self):
        return self.children

    def is_visible(self):
        return True

    def capture_as_image(self):
        return SimpleNamespace(save=lambda path, fmt: path.write_bytes(b"frame"))


class RunnerTest(unittest.TestCase):
    def replay(self, before, after, *, uac=False, launch=False, action="expect", expect=None, **options):
        step = dict(id="atelier", action=action, irreversible=False, timeout_sec=2,
                    target={"title_re": "^Atelier"}, expect=expect or {"exists": True}, **options)
        config = dict(steps=[step], evidence_labels=[], poll_ms=500)
        if launch:
            config["installer"] = "installer.exe"
            config["steps"].insert(0, dict(id="install", action="launch", target="signed_installer",
                                           irreversible=True, approved=True, timeout_sec=2,
                                           window={"title_re": "^Setup"}))
        startfile = MagicMock()
        desktop = MagicMock()
        def windows(title_re=None, **kwargs):
            initial = not startfile.called if launch else title_re is None and desktop.windows.call_count == 1
            return [w for w in (before if initial else after)
                    if not title_re or re.match(title_re, w.element_info.name)]
        desktop.windows.side_effect = windows
        user = MagicMock()
        user.OpenInputDesktop.return_value = 0 if uac else 1
        def desktop_name(handle, index, buf, size, needed):
            buf.value = "Default"
            return True
        user.GetUserObjectInformationW.side_effect = desktop_name
        user.FindWindowW.return_value = 0
        api = MagicMock()
        api.OpenProcess.side_effect = lambda access, inherit, pid: SimpleNamespace(
            pid=pid, Close=lambda: None)
        proc = MagicMock()
        proc.GetProcessTimes.side_effect = lambda h: {
            "CreationTime": datetime(2099 if h.pid == 9 else 2000, 1, 1, tzinfo=timezone.utc)}
        modules = dict(pywinauto=SimpleNamespace(Desktop=lambda **kw: desktop),
                       win32api=api, win32process=proc)
        source = Path(__file__).with_name("uia_runner.py")
        clock = [0]
        def sleep(delay):
            clock[0] += delay
            if clock[0] > step["timeout_sec"] + delay:
                raise AssertionError("unbounded poll")
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "scenario.json").write_text(json.dumps(config))
            with patch.dict(sys.modules, modules), patch.object(sys, "platform", "win32"), \
                    patch.object(sys, "prefix", tmp), patch.object(sys, "stdout", None), \
                    patch.object(ctypes, "WinDLL", return_value=user, create=True), \
                    patch.object(time, "monotonic", lambda: clock[0]), patch.object(time, "sleep", sleep), \
                    patch.object(subprocess, "run"), patch.object(os, "startfile", startfile, create=True), \
                    patch.object(os, "_exit"), patch.object(time, "time", return_value=1700000000):
                exec(compile(source.read_bytes(), str(source), "exec"),
                     {"__file__": str(root / source.name), "__name__": "__main__"})
            return json.loads((root / "atelier.step.json").read_text())

    def test_stale_window(self):
        old = Window(1, "Atelier")
        for action in ("expect", "wait_window"):
            with self.subTest(action=action):
                row = self.replay([old], [old], action=action)
                self.assertEqual((row["result"], row.get("reason")), ("fail", "stale-window"))

    def test_snapshot_precedes_launch_and_survives_step_change(self):
        old = Window(1, "Atelier")
        after = [old, Window(2, "Setup"), Window(3, "Atelier")]
        self.assertEqual(self.replay([old], after, launch=True)["result"], "pass")

    def test_reused_handle_from_another_preexisting_process(self):
        row = self.replay([Window(1, "Other")], [Window(1, "Atelier", pid=8)])
        self.assertEqual((row["result"], row.get("reason")), ("fail", "stale-window"))

    def test_fresh_and_opt_out(self):
        old = Window(1, "Atelier")
        self.assertEqual(self.replay([old], [old, Window(2, "Atelier")])["result"], "pass")
        self.assertEqual(self.replay([old], [Window(1, "Atelier", pid=9)])["result"], "pass")
        self.assertEqual(self.replay([old], [old], new_only=False)["result"], "pass")

    def test_expect_fails_on_second_dialog_child(self):
        main = Window(1, "Atelier", [Window(2, "Ready")])
        dialog = Window(3, "Setup", [Window(4, "Install WSL")])
        check = {"absent_re": "install WSL"}
        self.assertEqual(self.replay([], [main], expect=check)["result"], "pass")
        row = self.replay([], [main, dialog], expect=check)
        self.assertEqual(row["result"], "fail")

    def test_uac_stops_without_frame(self):
        row = self.replay([], [], uac=True)
        self.assertEqual(row, {"id": "atelier", "result": "needs-human", "reason": "uac", "ms": 0})


if __name__ == "__main__":
    unittest.main()
