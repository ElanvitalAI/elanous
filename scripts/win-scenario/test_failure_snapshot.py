"""Exercise the Windows snapshot watchdog without requiring Windows or UIA."""
import ast
import hashlib
import os
from pathlib import Path
import sys
import tempfile
import threading
import time
import types
import unittest
from unittest.mock import patch

source = Path(__file__).with_name('uia_runner.py').read_text(encoding='utf-8')
tree = ast.parse(source)
nodes = [n for n in tree.body if isinstance(n, (ast.FunctionDef, ast.ClassDef))
         and n.name in ('CaptureError', 'save_masked', 'physical_pixels', 'screen_frame', 'snapshot', 'failure_snapshot')]
namespace = {'threading': threading, 'hashlib': hashlib, 'capture': {'stop_timeout_sec': 0.02},
             'ctypes': types.SimpleNamespace(c_void_p=object), 'masks': lambda wins: [],
             'guard': lambda: None, 'user32': types.SimpleNamespace(GetForegroundWindow=lambda: 0)}
exec(compile(ast.Module(body=nodes, type_ignores=[]), '<uia_runner>', 'exec'), namespace)
real_screen_frame = namespace['screen_frame']


class FailureSnapshotTest(unittest.TestCase):
    def setUp(self):
        original = namespace.copy()
        self.addCleanup(lambda: (namespace.clear(), namespace.update(original)))
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.frame = Path(self.folder.name) / 'step.png'
        self.com = types.SimpleNamespace(CoInitialize=lambda: None, CoUninitialize=lambda: None)
        namespace['Desktop'] = lambda **kwargs: object()

    def run_capture(self, capture):
        namespace['screen_frame'] = capture
        with patch.dict(sys.modules, {'pythoncom': self.com}):
            return namespace['failure_snapshot'](None, self.frame)

    def test_specific_capture_errors_and_generic_error(self):
        for reason in ('dpi-unavailable', 'scale-mismatch', 'save-failed'):
            def fail(screen, frame, phase=None):
                raise namespace['CaptureError'](reason)
            with self.subTest(reason=reason):
                self.assertEqual(self.run_capture(fail), (None, reason))
                self.assertFalse(self.frame.exists())
        def fail_generic(screen, frame, phase=None):
            raise ValueError('uia text is not evidence of a freeze')
        self.assertEqual(self.run_capture(fail_generic), (None, 'capture-failed'))

    def test_timeout_distinguishes_uia_capture_and_save_phases(self):
        def make_dpi(ok=1):
            def aware(ctx):
                return ok
            return aware

        for stage, expected in (('uia', 'uia-frozen'), ('capture', 'capture-timeout'), ('save', 'save-timeout')):
            done = threading.Event()

            class FakeImage:
                size = (100, 100)
                def paste(self, *args):
                    pass
                def save(self, path, fmt):
                    if stage == 'save':
                        done.wait(1)
                    path.write_bytes(b'png')

            class FakeScreen:
                def windows(self, visible_only=True):
                    if stage == 'uia':
                        done.wait(1)
                    return []

            def fake_grab():
                if stage == 'capture':
                    done.wait(1)
                return FakeImage()

            pil_grab = types.SimpleNamespace(grab=fake_grab)
            pil_mod = types.SimpleNamespace(ImageGrab=pil_grab)
            namespace['Desktop'] = lambda **kwargs: FakeScreen()
            namespace['user32'] = types.SimpleNamespace(
                GetForegroundWindow=lambda: 0,
                SetThreadDpiAwarenessContext=make_dpi(1),
                GetSystemMetrics=lambda idx: 100,
            )
            with self.subTest(stage=stage):
                try:
                    with patch.dict(sys.modules, {'pythoncom': self.com, 'PIL': pil_mod, 'PIL.ImageGrab': pil_grab}):
                        namespace['screen_frame'] = real_screen_frame
                        self.assertEqual(namespace['failure_snapshot'](None, self.frame), (None, expected))
                        self.assertFalse(self.frame.exists())
                finally:
                    done.set()
                    time.sleep(0.03)

    def test_locked_pending_file_preserves_save_timeout(self):
        release = threading.Event()
        finished = threading.Event()

        def save(screen, frame, phase):
            phase("save")
            frame.write_bytes(b"partial")
            release.wait(2)
            finished.set()

        try:
            with patch.object(Path, "unlink", side_effect=PermissionError("sharing violation")):
                self.assertEqual(self.run_capture(save), (None, "save-timeout"))
        finally:
            release.set()
            self.assertTrue(finished.wait(1))
            # The patched unlink left the private .failure file behind on purpose. Remove it here: on a real
            # Windows host a just-closed file can stay briefly shared (WinError 32 · antivirus scan on close),
            # and TemporaryDirectory cleanup would then error the test after its assertions passed.
            self._remove_eventually(self.frame.with_suffix(".failure"))
        self.assertFalse(self.frame.exists())

    def _remove_eventually(self, path, seconds=5.0):
        deadline = time.monotonic() + seconds
        while True:
            try:
                os.unlink(path)
                return
            except FileNotFoundError:
                return
            except PermissionError:
                if time.monotonic() >= deadline:
                    raise
                time.sleep(0.05)

    def test_window_frame_survives_blocked_optional_tree(self):
        release = threading.Event()
        finished = threading.Event()
        rect = types.SimpleNamespace(left=10, top=20, right=110, bottom=120)
        class Image:
            size = (100, 100)
            def paste(self, *args):
                pass
            def save(self, path, fmt):
                path.write_bytes(b'masked png')
        class Window:
            handle = 42
            def rectangle(self):
                return rect
            def capture_as_image(self):
                return Image()
        window = Window()
        namespace['Desktop'] = lambda **kwargs: types.SimpleNamespace(windows=lambda **kw: [window])
        namespace['physical_pixels'] = lambda: None
        namespace['masks'] = lambda wins: [{'rect': [10, 20, 12, 22], 'kind': 'policy'}]
        def blocked_tree(target):
            release.wait(2)
            finished.set()
            return {'role': 'Window', 'children': []}
        namespace['control_tree'] = blocked_tree
        vision = {}
        try:
            with patch.dict(sys.modules, {'pythoncom': self.com}):
                shot, reason = namespace['failure_snapshot'](window, self.frame, vision)
            self.assertIsNone(reason)
            self.assertEqual(shot, (hashlib.sha256(b'masked png').hexdigest(),
                                    [{'rect': [10, 20, 12, 22], 'kind': 'policy'}] * 2, 'window'))
            self.assertEqual(self.frame.read_bytes(), b'masked png')
            self.assertEqual(vision, {})
        finally:
            release.set()
            self.assertTrue(finished.wait(1))
        self.assertEqual(vision, {})

    def test_window_frame_publishes_completed_tree(self):
        rect = types.SimpleNamespace(left=0, top=0, right=1, bottom=1)
        class Image:
            size = (1, 1)
            def save(self, path, fmt):
                path.write_bytes(b'png')
        class Window:
            handle = 1
            def rectangle(self):
                return rect
            def capture_as_image(self):
                return Image()
        window = Window()
        namespace['Desktop'] = lambda **kwargs: types.SimpleNamespace(windows=lambda **kw: [window])
        namespace['physical_pixels'] = lambda: None
        namespace['control_tree'] = lambda target: {'role': 'Window', 'children': []}
        vision = {}
        with patch.dict(sys.modules, {'pythoncom': self.com}):
            shot, reason = namespace['failure_snapshot'](window, self.frame, vision)
        self.assertIsNone(reason)
        self.assertEqual(shot, (hashlib.sha256(b'png').hexdigest(), [], 'window'))
        self.assertEqual(vision, {'origin': [0, 0], 'tree': {'role': 'Window', 'children': []}})

    def test_success_is_published(self):
        def save(screen, frame, phase=None):
            frame.write_bytes(b'frame')
            return []
        shot, reason = self.run_capture(save)
        self.assertEqual(reason, None)
        self.assertEqual(shot, (hashlib.sha256(b'frame').hexdigest(), [], 'screen'))
        self.assertEqual(self.frame.read_bytes(), b'frame')


if __name__ == '__main__':
    unittest.main()
