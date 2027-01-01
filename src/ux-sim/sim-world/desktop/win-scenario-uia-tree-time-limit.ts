// Exercise the actual Windows runner with fake UIA and image devices on any host.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const probe = String.raw`
import ast, hashlib, json, os, pathlib, sys, threading, time, types
source = pathlib.Path(sys.argv[1]).read_text(encoding='utf-8')
names = {'CaptureError', 'save_masked', 'snapshot', 'failure_snapshot', 'run'}
module = ast.parse(source)
nodes = [n for n in module.body if isinstance(n, (ast.FunctionDef, ast.ClassDef)) and n.name in names]
root = pathlib.Path(sys.argv[2]); root.mkdir(parents=True, exist_ok=True)
# source: #66707 — leave host scheduling room for the frame before the blocked tree.
capture = {'stop_timeout_sec': 0.5, 'vision': 'uia-v1'}
step = {'id': 'failed', 'action': 'expect', 'timeout_sec': 10}
rect = types.SimpleNamespace(left=0, top=0, right=2, bottom=2)
class Image:
    size = (2, 2)
    def __init__(self): self.masked = False
    def paste(self, color, box): self.masked = color == 'black' and box == (0, 0, 1, 1)
    def save(self, path, fmt): path.write_bytes(b'masked PNG' if self.masked else b'unmasked')
class Window:
    handle = 42
    def rectangle(self): return rect
    def capture_as_image(self): return Image()
window = Window()
screen = types.SimpleNamespace(windows=lambda **kw: [window])
release = threading.Event()
def blocked_tree(target):
    release.wait()  # Never answers until the test has observed the receipt.
    return {'role': 'Window', 'children': []}
class Recording:
    def begin(self, entry): pass
    def close(self): pass
    def finish(self, entry, row, masks, final):
        (root / 'timeline.json').write_text(json.dumps({'entry': entry, 'masks': masks}))
com = types.SimpleNamespace(CoInitialize=lambda: None, CoUninitialize=lambda: None)
sys.modules['pythoncom'] = com
ns = dict(threading=threading, time=time, hashlib=hashlib, capture=capture, config={'steps': [step]},
          ROOT=root, origin=time.monotonic(), poll=1, guard=lambda: None, secure=lambda: False,
          physical_pixels=lambda: None, masks=lambda wins: [{'rect': [0, 0, 1, 1], 'kind': 'policy'}],
          Desktop=lambda **kw: screen, desktop=screen, control_tree=blocked_tree, recording=Recording(),
          execute=lambda *args: False, publish=lambda row: (root / 'receipt.json').write_text(json.dumps(row)),
          user32=types.SimpleNamespace(GetForegroundWindow=lambda: 0), os=os)
exec(compile(ast.Module(body=nodes, type_ignores=[]), sys.argv[1], 'exec'), ns)
started = time.monotonic()
try:
    result = ns['run'](step, {'window': window, 'window_step': 'failed'})
    elapsed = time.monotonic() - started
    receipt = json.loads((root / 'receipt.json').read_text())
    timeline = json.loads((root / 'timeline.json').read_text())
    print(json.dumps({'result': result, 'elapsed': elapsed, 'receipt': receipt, 'timeline': timeline,
                      'image': (root / 'failed.png').read_bytes().decode()}))
finally:
    release.set()
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-SCENARIO-UIA-TREE-TIME-LIMIT',
  title: 'Windows failure capture survives a stalled UIA tree',
  async run(ctx) {
    // source: scripts/win-scenario/test_failure_snapshot.py — bound a broken runner as well as its watchdog.
    const child = spawnSync('python3', ['-c', probe, resolve('scripts/win-scenario/uia_runner.py'), ctx.universeRoot], { encoding: 'utf8', timeout: 5000 });
    if (child.status !== 0) return simWorldFailure('runner did not produce failure evidence', child.stderr);
    const observed = JSON.parse(child.stdout);
    ctx.recorder.event('failure-capture', observed);
    // source: #66707 — allow the 0.5 s watchdog and host scheduling overhead.
    if (observed.elapsed >= 2 || observed.result !== false || observed.receipt.result !== 'fail' ||
        observed.image !== 'masked PNG' || observed.timeline.entry.snapshot_source !== 'window' ||
        observed.timeline.entry.vision !== undefined || observed.timeline.masks.length !== 2 ||
        observed.receipt.sha256 !== 'be6f060599dd097046ec89a23f5df6a9a8846ea82716f56b1dcb1fda76b05833') {
      return simWorldFailure('stalled tree must preserve masked failure evidence within the limit', JSON.stringify(observed));
    }
    return { ok: true };
  },
}];
