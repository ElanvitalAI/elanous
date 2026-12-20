// HOT-FILE-SPLIT-INDEX-AFC257 — drive the public allocator with a two-host registry and then lose one host.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { landSignalOf, landSlotsFrom, parseStageSlotsPolicy, planRemoteLane, stageSlotsTick, type LaneHost } from '../../../kit/stage-slots/index.js';
import * as policyModule from '../../../kit/stage-slots/policy.js';
import * as laneModule from '../../../kit/stage-slots/remote-lane.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-INDEX-AFC257',
  title: 'Stage slot policy and remote lane planning preserve allocation behavior',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const lines = readFileSync(join(repo, 'src/kit/stage-slots/index.ts'), 'utf8').split('\n').length - 1;
    const split = lines < 954 && parseStageSlotsPolicy === policyModule.parseStageSlotsPolicy && planRemoteLane === laneModule.planRemoteLane;
    const policy = parseStageSlotsPolicy(parse(readFileSync(join(repo, 'graphs/policies/stage-slots.yaml'), 'utf8')));
    const registry = join(ctx.universeRoot, 'hosts.json');
    const at = new Date('2026-12-18T00:00:00Z');
    const signalRows = [landSignalOf({ landed: [], decisions: [] }, [], 2, at, at)];
    const tick = (online: boolean, prev: unknown) => {
      const host = { capacity: 1, active: 0, ok: true, why: '' };
      writeFileSync(registry, JSON.stringify([{ ...host, host: 'a', ok: online, why: online ? '' : 'offline' }, { ...host, host: 'b' }]));
      const hosts: LaneHost[] = JSON.parse(readFileSync(registry, 'utf8'));
      return stageSlotsTick({ now: at.getTime(), policy, signalRows, prev, hosts, ghShareLeft: 1 });
    };
    const first = tick(true, null);
    const next = tick(false, first.snapshot);
    const slots = landSlotsFrom(next.snapshot, at.getTime(), 1);
    const stale = landSlotsFrom(next.snapshot, at.getTime() + 120_000, 1);
    const observed = { lines, split, initial: first.plan?.cap, cap: slots?.cap, hosts: slots?.ratchetHosts, dropped: next.lane?.dropped, stale };
    ctx.recorder.event('stage-slots.host-loss', observed);
    const ok = split && first.plan?.cap === 2 && slots?.cap === 1 && slots.ratchetHosts.join() === 'b'
      && next.lane?.dropped.length === 1 && next.lane.dropped[0]?.host === 'a' && next.lane.dropped[0]?.why === 'offline' && stale === null;
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify(observed) };
  },
}];
