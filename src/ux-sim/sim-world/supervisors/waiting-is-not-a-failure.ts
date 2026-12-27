// Waiting PR inbox records are not launched again by the conductor's completion reader.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { failures, submitFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { goalFactReader } from '../../../kit/fleet-conductor/goal-facts.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WAITING-IS-NOT-A-FAILURE',
  title: 'Waiting PR records do not launch a repair again',
  async run(ctx) {
    const lines = ['busy-files', 'held', 'waits-its-turn', 'cheap-check row for abcdef123456 is queued', 'merge-conflict', 'red', 'unknown'];
    const facts = new Map(lines.map((line, i) => [String(i), { kind: 'pr', status: 'routed', ref: '123', line }]));
    const reader = goalFactReader({ failureFacts: () => facts });
    const results = lines.map((_, i) => reader.closed(`FU-RECOVERY-${i}`));
    ctx.recorder.event('waiting-facts', { results });
    if (results.filter(Boolean).length !== 4 || results.slice(0, 4).some(x => !x?.includes('PR 123 waiting reason')) || results.slice(4).some(Boolean))
      return simWorldFailure('waiting PR facts must close only known waits', JSON.stringify(results));
    const root = join(ctx.universeRoot, 'intake');
    const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
    mkdirSync(dir, { recursive: true });
    const now = Date.parse('2026-12-25T00:00:00Z');
    for (const [i, line] of lines.entries()) await submitFailure(line, { kind: 'pr', ref: String(200 + i), by: 'TRAIN-MANAGER', evidence: 'train observation' }, root, now);
    const helpers = { brain: async () => 'P0 medium STRUCTURAL', register: () => {} };
    await sweepFailures(root, now + 1000, helpers);
    await sweepFailures(root, now + 2000, helpers);
    const rows = failures(root), goals = Object.values(readLedger({ dir }).goals);
    const counts = lines.map(line => goals.filter(g => g.why === 'failure-inbox ' + rows.find(r => r.line === line)?.id).length);
    ctx.recorder.event('waiting-intake', { counts });
    if (JSON.stringify(counts) !== JSON.stringify([0, 0, 0, 0, 1, 1, 1]))
      return simWorldFailure('waiting intake must create only failure goals', JSON.stringify(counts));
    return { ok: true };
  },
}];
