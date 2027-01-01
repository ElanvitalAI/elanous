// ONE-JOB-THROUGH-BRD-DSP-AND-FLEET-1: conductor preserves roster order through a one-hour server outage using the restored checkpoint.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, readCheckpointState } from '../../../kit/fleet-conductor/graph-nodes.js';
import { mergeBoards, pickCandidates } from '../../../kit/fleet-conductor/index.js';
import { world } from './CONDUCTOR-LENDS-A-CHUNK.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HOUR_MS = 60 * 60_000;
const sha = (n: number): string => n.toString(16).padStart(40, '0');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ONE-JOB-CONDUCTOR-RECOVERY',
  title: 'Conductor preserves roster order through server recovery',
  async run(ctx) {
    const policy = loadFleetConductorPolicy();
    const rank = new Map<string, number>([['CELL-0', 0], ['CELL-1', 1]]);
    const picked = mergeBoards([
      pickCandidates('0.4.12', [
        { id: 'ORDINARY', priority: 'P0', status: 'yellow', title: 'ORDINARY title', doneCriterion: 'ORDINARY works' },
        { id: 'CELL-1', priority: 'P1', status: 'yellow', title: 'CELL-1 title', doneCriterion: 'CELL-1 works' },
        { id: 'CELL-0', priority: 'P1', status: 'yellow', title: 'CELL-0 title', doneCriterion: 'CELL-0 works' },
      ], new Set(), policy, 3, Date.parse('2026-12-24T01:00:00Z'), rank),
    ], policy, 3, rank);
    if (JSON.stringify(picked.map(c => c.id)) !== JSON.stringify(['CELL-0', 'CELL-1', 'ORDINARY'])) {
      return simWorldFailure('roster order pick mismatch', `got ${picked.map(c => c.id).join(',')}`);
    }

    const root = join(ctx.universeRoot, 'private', 'outage');
    mkdirSync(root, { recursive: true });
    const says = (i: number) => (i < 2 ? { settled: 'taken', head: sha(100 + i) } : null);
    const a = world(root, 'outage', says);
    a.w.hosts = [];
    await a.loop();
    const reserved = a.rows().map(r => r.batch);
    if (a.w.begun.length !== 0 || reserved.length !== 1) {
      return simWorldFailure('outage reservation failed', `begun=${a.w.begun.length} reserved=${reserved.length}`);
    }

    const resumed = world(root, 'outage', says, { resume: true });
    resumed.w.now = a.w.now + HOUR_MS;
    if (JSON.stringify(resumed.rows().map(r => r.batch)) !== JSON.stringify(reserved)) {
      return simWorldFailure('resumed batch mismatch', 'resumed batches do not match reserved');
    }

    const done = await resumed.whole() as { over?: { pieces?: number; results?: number } };
    const cpGoals = Object.keys(readCheckpointState(resumed.d()).goals);
    const expectedTold = `CELL-0\t끝남\t${sha(100)}\nCELL-1\t끝남\t${sha(101)}\n`;
    ctx.recorder.event('conductor-recovery', {
      picked: picked.map(c => c.id),
      reserved,
      over: done.over ?? null,
      begun: resumed.w.begun.length,
      cpGoals,
    });

    if (done.over?.pieces !== 2 || done.over?.results !== 2 || resumed.w.begun.length !== 1) {
      return simWorldFailure('outage recovery incomplete', JSON.stringify(done.over ?? null));
    }
    if (resumed.w.told !== expectedTold || JSON.stringify(cpGoals) !== JSON.stringify(['CELL-0', 'CELL-1'])) {
      return simWorldFailure('roster-ordered completion mismatch', `told=${JSON.stringify(resumed.w.told)} cpGoals=${JSON.stringify(cpGoals)}`);
    }

    return { ok: true };
  },
}];
