import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

// Kill the checker group only after the compiler has flushed its diagnostic.
// No sleep races, host slots, network, or real repository typecheck.
const fixture = String.raw`
import json, os, signal, subprocess, sys
from pathlib import Path
sys.path.insert(0, 'seat-state/RES/tools')
import pregate as gate
root = Path(sys.argv[1])
raw = root / 'changed-tsc.raw'
line = 'src/a.ts(1,1): error TS2440: import conflicts'
slot = 'TSC_SLOT refused kind=gate-full owner=pregate-base:abc reason=no-free-slot'
def check(text, timeout):
    raw.write_text(text)
    step = dict(name='changed-tsc', exit=124 if timeout else 1, timedOut=timeout)
    receipt = dict(steps=[step], failure='PREGATE_TIMEOUT_changed-tsc' if timeout else 'changed-tsc_RED',
                   status='ERROR' if timeout else 'RED')
    gate.record_interrupted_tsc(receipt, root, Path.cwd())
    return [receipt, gate.red_receipt_rerunnable(receipt)]

clean = check('tsgo FAIL\n', True)
denied = check(slot, False)
many = check(slot + '\n' + '\n'.join(line.replace('a.ts', str(i)+'.ts') for i in range(31)), False)
# Use the real changed-tsc head runner, with only the compilers replaced.
for directory in ('src', 'node_modules/bun-types', 'apps/pwa/node_modules'):
    (root / directory).mkdir(parents=True, exist_ok=True)
(root / 'src/a.ts').write_text('export const a = 1;')
(root / 'fast.js').write_text('console.error(' + json.dumps(line) + '); process.exitCode = 1;')
(root / 'confirm.js').write_text("require('node:fs').writeFileSync('ready', ''); await new Promise(() => setInterval(() => {}, 1000));")
script = """import { runGate } from './scripts/ci-typecheck-changed.ts';
const cwd = process.argv.at(-1);
runGate({ cwd, changedTsFiles: () => new Set(['src/a.ts']),
  resolveTscScript: () => cwd + '/confirm.js', tsgoScript: cwd + '/fast.js' });"""
marker = root / 'ready'
p = subprocess.Popen([sys.argv[2], '-e', script, '--', str(root)], start_new_session=True,
    stdout=raw.open('w'), stderr=subprocess.STDOUT,
    env=dict(os.environ, ELANOUS_TSC_EVIDENCE_DIR=str(root),
             ELANOUS_TSC_SLOTS='0', ELANOUS_TSC_AFFECTED_ROOTS='0'))
try:
    import time
    deadline = time.monotonic() + 3
    while not marker.exists():
        assert p.poll() is None and time.monotonic() < deadline, raw.read_text()
        time.sleep(.01)
finally:
    if p.poll() is None: os.killpg(p.pid, signal.SIGKILL)
    p.wait()
assert 'tsgo FAIL' in raw.read_text(), raw.read_text()
interrupted = check(raw.read_text(), True)
combined = check(slot + '\n' + line + '\nsrc/a.ts(2,1): error TS2349: not callable', True)
print(json.dumps([clean, denied, many, interrupted, combined]))
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-PREGATE-TSC-ERRORS-SURVIVE-TIMEOUT-PROOF',
  title: 'C1 E1 U1 · changed-tsc retains errors across timeout and baseline refusal',
  async run(ctx) {
    const result = spawnSync('python3', ['-B', '-c', fixture, ctx.universeRoot, process.execPath],
      { cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8' });
    if (result.status !== 0) return { ok: false, diff: result.stderr };
    const rows = JSON.parse(result.stdout);
    ctx.recorder.event('sup:interrupted-tsc', { rows });
    const [[clean, retry], [denied, rerun], [many, repeat], [hit, recheck], [both, retryBoth]] = rows;
    const ok = clean.status === 'ERROR' && clean.changedTsc?.class === 'infra' && retry &&
      denied.changedTsc.class === 'infra' && rerun && many.changedTsc.class === 'code' && !repeat &&
      many.changedTsc.errorCount === 31 && many.changedTsc.errorLines.length === 20 &&
      hit.status === 'RED' && hit.changedTsc.class === 'code' && !recheck &&
      hit.steps[0].processExit === 124 && hit.steps[0].exit === 1 &&
      both.changedTsc.errorCount === 2 && both.changedTsc.errorLines[1].includes('TS2349') && !retryBoth &&
      hit.changedTsc.errorCount === 1 && hit.changedTsc.errorLines[0].includes('TS2440');
    return ok ? { ok: true } : { ok: false, diff: result.stdout };
  },
}];
