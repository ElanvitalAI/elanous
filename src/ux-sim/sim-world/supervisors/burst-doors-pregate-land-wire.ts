import { readGraphFile } from '../../../graph-v2/graph-document.js';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { liveDeskStore } from '../../../kit/gate-desk/live.js';
import { snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { pregateLaneDir } from '../../../kit/receipt/index.js';
import { landHome, parkedBellPath } from '../../../land-graph/land-graph.js';
import { pulsePaths } from '../../../loops/op-pulse.js';
import { liveBurstActuatorPolicy } from '../../../loops/op-pulse-burst-actuate.js';
import { startBurst } from '../../../loops/op-pulse-burst.js';
import { liveBurstActuators, readBurstQueue } from '../../../loops/op-pulse-live.js';
import { loadRhythmAndBurst, readActiveBurst, runPulse, writeBurst } from '../../../loops/op-pulse-run.js';
import { defaultConditionProbes, evaluatePredicate, parsePredicate } from '../../../loops/trigger-conditions.js';
import type { SimWorldScenario } from '../types.js';

const repo = join(import.meta.dir, '../../../..');
const rhythmPath = join(repo, 'graphs/triggers/op-pulse.rhythm.yaml');
const target = { slug: 'scene/isolated' };
const put = (path: string, data: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, data);
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BURST-DOORS-PREGATE-LAND-WIRE',
  title: 'A live burst hands off current-head pregate supply and wakes the land graph',
  async run(ctx) {
    const dir = mkdtempSync(join(tmpdir(), 'sim-burst-doors-'));
    try {
      const roots = { stateRoot: join(dir, 'config'), seatState: join(dir, 'seats') };
      const now = new Date('2026-12-11T12:00:00Z');
      const policy = liveBurstActuatorPolicy();
      const { burst } = loadRhythmAndBurst(rhythmPath);
      const preset = burst.presets[0]!;
      const burstPath = pulsePaths(roots.seatState, roots.stateRoot, '').burst;
      writeBurst(burstPath, startBurst({ goal: 'land', scope: ['ALL'], by: 'OP', now,
        until: new Date(+now + preset.hours * 3_600_000).toISOString(), preset }, null));

      // The train observed a missing receipt for each head. The shared PR snapshot moved one head and marks another draft.
      const prBase = 1000 + Math.floor(ctx.random() * 1000);
      const head = 'a'.repeat(40);
      const [waiting, draft, moved, red] = [prBase, prBase + 1, prBase + 2, prBase + 3] as const;
      const age = Math.ceil(policy.pressureTargets.gateWaitMin * burst.lanes.pregate.upAt) + 1;
      const rows = [waiting, draft, moved, red].map(pr => ({ pr, head, event: 'decision', cls: 'no-receipt',
        at: new Date(+now - age * 60_000).toISOString() }));
      put(join(landHome(roots.stateRoot), 'ledger.jsonl'), rows.map(row => JSON.stringify(row)).join('\n'));
      put(snapshotPath(roots.stateRoot, target), JSON.stringify({ v: 1, slug: target.slug, fetchedAt: +now,
        prs: rows.map(({ pr }) => ({ number: pr, headRefOid: pr === moved ? 'b'.repeat(40) : head,
          baseRefName: 'main', state: 'OPEN', isDraft: pr === draft, files: [] })) }));
      const receipt = (lane: 'PREGATE-GREEN' | 'PREGATE-RED', pr: number, exit: number) => put(join(
        pregateLaneDir(lane, roots.seatState), `${pr}-${head.slice(0, 12)}-scene`, 'receipt.json'),
        JSON.stringify({ pr, head, steps: [{ name: 'tsc', exit }] }));
      receipt('PREGATE-RED', red, 1);
      const tick = (readyNotLanded: number) => put(join(landHome(roots.stateRoot), 'last-tick.json'),
        JSON.stringify({ at: now.toISOString(), mode: 'live', readyNotLanded }));
      tick(0);

      const pulse = async (window: string) => {
        const queue = await readBurstQueue(roots, now, target);
        return runPulse({
          now: () => now, localHour: () => now.getHours(), schedules: () => [], crownMails: () => [],
          burstActuators: actPolicy => liveBurstActuators(actPolicy, { ...roots, queue }),
          measure: async () => ({
            measure: { at: now.toISOString(), version: null, landedPerH: null, greenPerH: null, judgeQueue: null,
              judgeWaitMedianMin: null, budget: [], spaces: [], unmeasured: [] },
            extra: { gateWaitMin: queue.gateWaitMin, landQueue: queue.landQueue, reviewWaitMin: null, landed3hPerH: null,
              green3hPerH: null, readyBacklog: null, openInScope: null, demand: { newP0PerH: null, baselineP0PerH: null,
                activeRequirements: null, readyBacklogGrowthPerH: null } },
          }),
        }, { ...roots, rhythmPath, window, stage: 'live' });
      };
      const first = await pulse('pregate');
      const jobs = liveDeskStore(roots.stateRoot).list();
      assert.deepEqual(jobs.map(j => [j.kind, j.params.pr, j.params.head, j.status]), [['pregate-light', String(waiting), head, 'queued']], first.brief ?? undefined);
      assert.deepEqual(readActiveBurst(burstPath)?.launches.map(l => [l.lane, l.id]), [['pregate', jobs[0]!.key]]);
      assert.equal(existsSync(parkedBellPath(roots.stateRoot)), false);
      // Receipt arrives from the worker boundary; the same train ledger now reads as drained.
      receipt('PREGATE-GREEN', waiting, 0);
      assert.equal((await readBurstQueue(roots, now, target)).gateWaitMin, null);
      await pulse('quiet');
      assert.equal(liveDeskStore(roots.stateRoot).list().length, 1);
      assert.equal(existsSync(parkedBellPath(roots.stateRoot)), false);

      const trigger = readGraphFile(join(repo, 'graphs/triggers/land-graph.yaml'));
      const predicate = parsePredicate(trigger.loop.trigger.condition.predicate);
      const probeLandWake = () => evaluatePredicate(predicate, defaultConditionProbes(), {
        expand: path => path.replace('{stateRoot}', roots.stateRoot).replace('{seatState}', roots.seatState),
        sinceIso: now.toISOString(),
      });
      const beforeWake = await probeLandWake();
      tick(Math.ceil(policy.pressureTargets.landQueue * burst.lanes.land.upAt));
      const land = await pulse('land');
      const launches = readActiveBurst(burstPath)?.launches ?? [];
      assert.deepEqual(launches.map(l => l.lane), ['pregate', 'land'], land.brief ?? undefined);
      assert.ok(launches.every(l => l.closedAt), 'handoffs must leave no running burst slots');
      assert.ok(readFileSync(parkedBellPath(roots.stateRoot), 'utf8').includes(launches[1]!.id));
      assert.notEqual((await probeLandWake()).key, beforeWake.key, 'the shipped land trigger must observe the wake');
      ctx.recorder.event('sup:burst-doors', { pregate: jobs[0]!.key, land: launches[1]!.id });
      return { ok: true };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
}];
