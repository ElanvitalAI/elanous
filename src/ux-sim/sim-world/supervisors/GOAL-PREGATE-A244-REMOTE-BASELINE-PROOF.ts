import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readPregateReceipt } from '../../../kit/receipt/index.js';
import { preexistingOnly } from '../../../land-graph/receipt-rules.js';
import { redVerdict } from '../../../land-graph/red-receipt.js';
import { simWorldScenarios as desk } from '../ops/pregate-focused-baseline-subtract.js';
import type { SimWorldScenario } from '../types.js';

// The fixture runs real Bun in separate trees and verifies the hash after simulated remote transfer.
const cases = ['existing failure', 'fixed', 'new failure', 'checkout', 'timeout'];
const probe = `
import json, sys
from test_pregate_worker_real_bun_receipt import WorkerFocusedReceiptTest
worker = WorkerFocusedReceiptTest()
for case in sys.argv[1:]:
    rc, receipt = worker.run_worker(case)
    print(json.dumps([case, rc, receipt]))
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-PREGATE-A244-REMOTE-BASELINE-PROOF',
  title: 'Remote A244 retains the main raw and separates unmeasured baselines from new failures',
  async run(ctx) {
    const cwd = fileURLToPath(new URL('../../../../seat-state/RES/tools/', import.meta.url));
    const rows = execFileSync('python3', ['-B', '-c', probe, ...cases], { cwd, encoding: 'utf8' }).trim().split('\n');
    const pending = new Set(cases);
    for (const row of rows) {
      const [name, rc, raw] = JSON.parse(row);
      if (!pending.delete(name)) return { ok: false, reason: 'unexpected case', diff: name };
      const source = JSON.stringify(raw);
      const green = readPregateReceipt(cwd, {}, source);
      const receipt = readPregateReceipt(cwd, { red: rc !== 0 }, source);
      const baseline = receipt?.focusedBaseline;
      const kind = receipt && redVerdict(receipt)?.kind;
      ctx.recorder.event(name, { rc, status: raw.status, baseline, kind, failure: raw.failure, sha: raw.rawSha256['baseline-focused.raw'] });
      const ok = name === 'checkout' || name === 'timeout'
        ? rc !== 0 && raw.status === 'ERROR' && !green && kind === 'infra-only' && receipt?.red?.failure?.includes(name === 'checkout' ? 'checkout' : 'TIMEOUT')
        : name === 'new failure'
          ? rc !== 0 && raw.status === 'RED' && baseline?.newFailures.length === 1
          : rc === 0 && raw.status === 'LIGHT_PASS_NOT_FULL_GATE' && baseline?.onMain === 1 && baseline.newFailures.length === 0
            && (name === 'fixed' ? baseline.mine === 0 : baseline.mine === 1 && preexistingOnly(baseline));
      if (!ok) return { ok: false, reason: name, diff: JSON.stringify({ rc, baseline, kind, failure: raw.failure }) };
    }
    return pending.size ? { ok: false, reason: 'missing cases', diff: [...pending].join(', ') } : desk[0]!.run(ctx);
  },
}];
