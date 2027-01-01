import { gitMainLandReads } from '../../../land-graph/post-land-main.js';
import { simWorldScenarios as repairScenarios } from './GOAL-LAND-REPAIR-61994-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-E1E9593A2562CE2C8A6B454E-PROOF',
  title: 'Shared repair proof runs both paths and preserves unrelated lands',
  async run(ctx) {
    const repair = repairScenarios.find(row => row.id === 'GOAL-LAND-REPAIR-61994-PROOF');
    if (!repair) return simWorldFailure('Named repair proof missing');
    const events: string[] = [];
    const recorder = { ...ctx.recorder, event(name: string, data?: Readonly<Record<string, unknown>>) {
      events.push(name);
      ctx.recorder.event(name, data);
    } };
    const result = await repair.run({ ...ctx, recorder });
    if (!result.ok) return simWorldFailure('Named repair proof failed', JSON.stringify(result));
    if (!events.includes('strict-gitrun') || !events.includes('ordinary-main-land')) {
      return simWorldFailure('Repair proof did not execute both paths', JSON.stringify(events));
    }
    const reads = gitMainLandReads(() => ({ status: 0, stdout: '\x01abc123\x022026-12-18T06:40:00Z\x02Alice\x02Normal change (#42)\x02\n3\t2\tdocs/example.md\0\x01def456\x022026-12-18T06:41:00Z\x02Bob\x02Unrelated change (#73)\x02\n1\t0\tsrc/unrelated.ts\0' }));
    const lands = reads.lands(Date.parse('2026-12-18T00:00:00Z'));
    const expected = { ok: true, lands: [
      { pr: 42, sha: 'abc123', at: '2026-12-18T06:40:00Z', author: 'Alice', files: ['docs/example.md'], fileStats: [{ path: 'docs/example.md', added: 3, deleted: 2, renamed: false }] },
      { pr: 73, sha: 'def456', at: '2026-12-18T06:41:00Z', author: 'Bob', files: ['src/unrelated.ts'], fileStats: [{ path: 'src/unrelated.ts', added: 1, deleted: 0, renamed: false }] },
    ] };
    if (JSON.stringify(lands) !== JSON.stringify(expected)) return simWorldFailure('Unrelated land changed', JSON.stringify(lands));
    return { ok: true };
  },
}];
