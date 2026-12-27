import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { reportTests } from '../../../land-graph/train/known-tests.js';
import { knownTestTick } from '../../../land-graph/train/known-test-repair.js';
import { readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { placeRepair } from './GOAL-MAIN-RED-AUTO-RECOVER-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-REPAIR-MEASURES-BEFORE-LAUNCH',
  title: 'A main repair waits for an open PR touching its named test file',
  async run(ctx) {
    const now = new Date('2026-12-24T10:31:00Z');
    const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', ctx.universeRoot);
    reportTests(ctx.universeRoot, 'pregate', now, ['src/example.test.ts > broken']);
    await knownTestTick(ctx.universeRoot, now);
    const { launches } = placeRepair(dir, 'fixture-' + ctx.seed, now, {
      findEvidence: () => ({ files: [], notes: ['src/example.test.ts > broken'] }),
      openRepairs: () => [],
      openPrs: () => [{ number: 12345, title: 'Fix test', state: 'OPEN', isDraft: false, files: [{ path: 'src/example.test.ts' }] }],
    });
    const goals = Object.values(readLedger({ dir }).goals);
    const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as { kind: string; why?: string });
    const waits = events.filter(e => e.kind === 'file-lane-wait' && e.why?.includes('#12345'));
    ctx.recorder.event('main-repair.open-pr', { launches: launches.length, statuses: goals.map(g => g.status), waits });
    if (launches.length !== 0 || goals.length !== 1 || goals[0]?.status !== 'verified' || waits.length !== 2)
      return { ok: false, reason: 'open PR did not hold the main repair', diff: JSON.stringify({ launches: launches.length, statuses: goals.map(g => g.status), waits }) };
    return { ok: true };
  },
}];
