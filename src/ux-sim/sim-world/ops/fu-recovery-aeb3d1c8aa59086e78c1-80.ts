import assert from 'node:assert/strict';
import { utimesSync } from 'node:fs';
import { join } from 'node:path';
import { catchTick } from '../../../kit/director-catch/live.js';
import { readJson, writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { runCapacityCouncil } from '../../../kit/stage-capacity/council-node.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-RECOVERY-AEB3D1C8AA59086E78C1-80',
  title: 'Capacity council gets a full observation window after its heartbeat path changes',
  async run(ctx) {
    const root = ctx.universeRoot;
    const ref = 'stage-capacity/council/checked.json';
    const key = 'Organ tick stale:' + ref;
    const start = Date.parse('2026-12-21T09:00:00Z');
    const at = (minutes: number) => start + minutes * 60_000;
    // Pre-upgrade watcher state and the previous meeting goal.
    writeJsonAtomic(join(root, 'loop-agents/fed-auditor/catch/state.json'), {
      started: at(-180), samples: [], sent: [], alerts: [], digestAt: start, summary: [], pending: {}, urgent: {},
    });
    writeJsonAtomic(join(root, 'stage-capacity/council/last-tick.json'), { at: '2026-12-21T09:00:00Z' });
    const watch = (minutes: number) => catchTick(root, at(minutes), {
      git: () => ({ status: 1, stdout: '', stderr: '' }),
      hosts: () => ['left', 'right'], decisions: [], snapshot: null,
      door: () => ({ rc: 0, out: '' }),
    }).result;
    const episode = () => readJson<{ episodes: Record<string, { line: string; ref: string; status: string; evidence: string }> }>(
      join(root, 'loop-agents/fed-auditor/catch/heal.json'),
    )?.episodes[key];
    const first = watch(0);
    assert.ok(first.missing.includes(ref));
    assert.equal(first.active.includes(key), false);
    assert.equal(episode(), undefined);
    const gather = await runCapacityCouncil({
      nodeInput: { operation: 'gather' }, input: { vars: { stateRoot: root } }, outputs: {},
    }, { now: () => at(60), landTarget: () => 30, doctorBase: () => { throw Error('unexpected meeting'); } });
    assert.equal(gather.due, 0);
    const stamp = new Date(at(60));
    utimesSync(join(root, ref), stamp, stamp);
    const onTime = watch(180);
    assert.equal(onTime.missing.includes(ref), false);
    assert.equal(onTime.active.includes(key), false);
    assert.equal(episode(), undefined);
    // two periods of 150 min (failure.goal_deadline_min of the council) after its heartbeat at 60
    const overdue = watch(363);
    assert.ok(overdue.active.includes(key));
    assert.deepEqual(
      { line: episode()?.line, ref: episode()?.ref, status: episode()?.status, evidence: episode()?.evidence },
      { line: 'Organ tick stale', ref, status: 'open', evidence: 'last=2026-12-21T10:00:00.000Z' },
    );
    ctx.recorder.event('council-heartbeat', { episode: episode() });
    return { ok: true };
  },
}];
