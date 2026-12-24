import { spawnSync } from 'node:child_process';
import type { SimWorldScenario } from '../types.js';

// The existing worker fixture isolates host operations but runs the shipped worker and real Bun.
const probe = `
import importlib.util, json
from pathlib import Path
p = Path('seat-state/RES/tools/test_pregate_worker_real_bun_receipt.py')
spec = importlib.util.spec_from_file_location('worker_fixture', p)
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
test = m.WorkerFocusedReceiptTest()
results = {}
for case in ('incomplete', 'existing failure', 'fixed', 'checkout'):
    try:
        rc, receipt = test.run_worker(case)
        results[case] = {'rc': rc, 'status': receipt['status'], 'failure': receipt.get('failure'), 'baseline': receipt.get('focusedBaseline')}
    except Exception as exc:
        results[case] = {'error': repr(exc)}
print(json.dumps(results))
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-47137', title: 'Head import errors remain RED, not baseline infrastructure errors',
  async run(ctx) {
    const p = spawnSync('python3', ['-c', probe], { cwd: process.cwd(), encoding: 'utf8', timeout: 120000 });
    let cases: Record<string, any> = {};
    try { if (p.status !== 0) throw new Error(p.stderr || `exit ${p.status}`); cases = JSON.parse(p.stdout); }
    catch (error) { return { ok: false, diff: `C1: expected worker receipts, observed ${String(error)}\u2028E1: expected worker receipts, observed ${String(error)}\u2028U1: expected worker receipts, observed ${String(error)}` }; }
    const failures: string[] = [];
    const check = (part: string, name: string, expected: unknown, observed: unknown) => {
      if (JSON.stringify(expected) !== JSON.stringify(observed)) failures.push(`${part} ${name}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    };
    for (const part of ['C1', 'E1', 'U1']) {
      check(part, 'head import error status', 'RED', cases.incomplete?.status ?? cases.incomplete);
      check(part, 'head import error reason', 'FOCUSED_RESULT_INCOMPLETE', cases.incomplete?.failure ?? cases.incomplete);
      check(part, 'head import error exit', 1, cases.incomplete?.rc ?? cases.incomplete);
      check(part, 'existing failure newFailures', [], cases['existing failure']?.baseline?.newFailures ?? cases['existing failure']);
      check(part, 'existing failure status', 'LIGHT_PASS_NOT_FULL_GATE', cases['existing failure']?.status ?? cases['existing failure']);
      check(part, 'fixed head newFailures', [], cases.fixed?.baseline?.newFailures ?? cases.fixed);
      check(part, 'baseline checkout status', 'ERROR', cases.checkout?.status ?? cases.checkout);
      check(part, 'baseline checkout reason', true, cases.checkout?.failure?.startsWith('FOCUSED_BASELINE_UNMEASURED_') ?? false);
    }
    ctx.recorder.event('pregate.worker.receipts', cases);
    return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
  },
}];
