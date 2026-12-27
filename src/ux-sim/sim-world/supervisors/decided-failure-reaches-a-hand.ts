import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { failures, submitFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DECIDED-FAILURE-REACHES-A-HAND',
  title: 'Decided failures reach the fleet first',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'inbox');
    mkdirSync(root, { recursive: true });
    const now = Date.parse('2026-12-23T03:15:00Z');
    const blocked = await submitFailure('Old repair needs a fleet hand', { kind: 'loop', ref: 'old', by: 'TEST' }, root, now - 60_000);
    // A persisted legacy handoff after a ledger-busy refusal; the next sweep must recover it.
    appendFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({ ...blocked, status: 'routed', routed: now - 60_000,
      verdict: 'STRUCTURAL', priority: 'P0', owner: 'RECOVERY', error: 'conductor holds the ledger' }) + '\n');
    writeFileSync(join(root, 'failure-inbox-sweep.json'), JSON.stringify({ cursor: { [blocked.id]: { touched: now + 100000 } } }));
    for (let i = 0; i < 24; i++) await submitFailure('New unrelated failure ' + i, { kind: 'loop', ref: 'new-' + i, by: 'TEST' }, root, now + i);
    const registered: string[] = [];
    await sweepFailures(root, now + 1000, { brain: async () => 'P0 surgery STRUCTURAL', register(_version, cell) { registered.push(cell.id); } });
    const row = failures(root).find(r => r.id === blocked.id);
    const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
    const goal = readLedger({ dir }).goals['FU-RECOVERY-' + blocked.id];
    const ok = registered[0] === 'FU-RECOVERY-' + blocked.id && row?.goalId === 'FU-RECOVERY-' + blocked.id && goal?.status === 'verified';
    ctx.recorder.event('handoff', { first: registered[0], blocked: blocked.id, goal: row?.goalId, ok });
    return ok ? { ok: true } : { ok: false, diff: 'The ledger-blocked decided failure did not receive the first goal' };
  },
}];
