import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readGraphRunFailure } from '../../../worker/child-harness-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-662FD3DC-15008-2-PROOF',
  title: 'Preserve no-diff failure explanations',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'graph-runs', 'pipeline');
    mkdirSync(dir, { recursive: true });
    const nodeId = 'implement';
    const read = (error: string) => {
      writeFileSync(join(dir, 'run.json'), JSON.stringify({ nodes: [{ nodeId, ok: false, error }] }));
      return readGraphRunFailure(ctx.universeRoot, 'pipeline', 'run', { implement: 'agent' });
    };
    const token = 'sk-abcdefghijklmnopqrstuvwxyz1234567890';
    const result = read(`implement-abort=no-diff · aborted: [상한 2000자 — 앞부분 20자 생략]\ntool output ${token}\nThe body found an incompatible interface.`);
    if (!result?.includes('The body found an incompatible interface.')) return simWorldFailure('body explanation lost', 'ledger diagnostic');
    if (result.includes(token)) return simWorldFailure('secret not redacted', 'ledger diagnostic');
    if (read('implement-abort=no-diff · aborted: no changes') !== 'failed node implement (agent): implement-abort=no-diff · aborted: no changes') return simWorldFailure('silent failure changed', 'ledger diagnostic');
    if (read('other failure\nsecond line') !== 'failed node implement (agent): other failure') return simWorldFailure('unrelated failure changed', 'ledger diagnostic');
    ctx.recorder.event('ledger-diagnostic', { explanation: 'preserved', secret: 'redacted', silent: 'unchanged' });
    return { ok: true };
  },
}];
