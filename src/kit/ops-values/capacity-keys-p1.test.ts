// CAPACITY-OPS-VALUES PR 2 (P1 · 대표 12-21 02:1x «표의 용량 리터럴 전부를 이관») — scenes: one ledger row moves each P1 reader (other
// stage-slot bars · review host caps ⊕ local reviewer slots · pregate spread · gate tier busy line · fleet conductor · burst lanes · spot
// watch/demand · ready pool · stage-capacity rates ⊕ levers) · memoised readers see a new row without a file change · a strict parser
// that would refuse the result refuses the write · every registered key exists in its YAML.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { opsRegistryPath, repoRoot, resetOpsValuesMemo, setOpsValue, withOpsValuesText } from './live.js';
import { parseOpsRegistry, ruleFor } from './index.js';
import { liveStageSlotsPolicy } from '../stage-slots/live.js';
import { loadReviewHostCapsPolicy } from '../review-host-caps/index.js';
import { loadReviewPlacementPolicy } from '../../agent-substrate/review-placement.js';
import { liveHostSpreadPolicy } from '../resource-facts/host-spread.js';
import { loadGatePoolElasticPolicy } from '../../res-graphs/gate-pool-elastic.js';
import { loadFleetConductorPolicy } from '../fleet-conductor/graph-nodes.js';
import { liveBurstActuatorPolicy } from '../../loops/op-pulse-burst-actuate.js';
import { loadSpotPolicy } from '../../res-graphs/spot-workers.js';
import { loadReadyPoolPolicy } from '../../res-graphs/ready-pool.js';
import { loadStageCapacity, loadStageCapacityLevers } from '../stage-capacity/live.js';

let root: string;
const prevState = process.env.ELANOUS_STATE_DIR;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'ops-cap1-')); process.env.ELANOUS_STATE_DIR = root; resetOpsValuesMemo(); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); if (prevState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prevState; resetOpsValuesMemo(); });

const set = async (key: string, value: string): Promise<void> => {
  const r = await setOpsValue({ key, value, by: 'GUARDIAN', why: 'capacity P1 scene' }, { stateRoot: root });
  expect(`${key} ${r.ok ? 'ok' : r.error}`).toBe(`${key} ok`);
};
const yamlOf = (f: string): unknown => parse(readFileSync(join(repoRoot(), 'graphs', 'policies', f), 'utf8'));
const at = (doc: unknown, path: string): unknown => path.split('.').reduce<unknown>((o, s) => (o as Record<string, unknown> | undefined)?.[s], doc);
const P1_FILES = ['review-host-caps.yaml', 'pregate-host-spread.yaml', 'gate-pool-elastic.yaml', 'fleet-conductor.yaml', 'guardian-spot-workers.yaml', 'ready-pool.yaml', 'stage-capacity.yaml'];

test('every P1 key (wildcards expanded) names a YAML value of its registered type', () => {
  const reg = parseOpsRegistry(parse(readFileSync(opsRegistryPath(), 'utf8')));
  const keys = reg.keys.filter(k => P1_FILES.includes(k.file) || k.pattern.startsWith('stage-slots.yaml#stages.*') || ['burst-actuators.yaml#max_units_per_pulse', 'burst-actuators.yaml#lanes.hands.remote_max'].includes(k.pattern));
  expect(keys.length).toBeGreaterThanOrEqual(27);
  for (const k of keys) {
    const doc = yamlOf(k.file); const path = ([] as string[]).concat(k.path as unknown as string[]).join('.');
    if (k.pattern === 'fleet-conductor.yaml#mix.stage_share') {
      expect(k).toMatchObject({ type: 'map-number', min: 0, max: 1, sum: 1, owner: 'TC' });
      expect(at(doc, path)).toEqual({});
      continue;
    }
    if (!path.includes('*')) { expect(`${k.pattern}:${typeof at(doc, path)}`).toBe(`${k.pattern}:${k.type === 'string' ? 'string' : k.type === 'bool' ? 'boolean' : 'number'}`); continue; }
    const [head, tail] = path.split('.*') as [string, string];
    const kids = Object.entries((at(doc, head) ?? {}) as Record<string, unknown>).map(([, c]) => (tail ? at(c, tail.replace(/^\./, '')) : c)).filter(v => v !== undefined);
    expect(kids.length).toBeGreaterThan(0);
    for (const v of kids) expect(typeof v).toBe('number');
  }
});

describe('one ledger row moves each P1 reader', () => {
  test('stage-slots: impl/review bars · step_up · impl/release/author ceiling · impl unmeasured slots (land exact keys win)', async () => {
    await set('stage-slots.yaml#stages.impl.wait_per_slot_up', '3');
    await set('stage-slots.yaml#stages.review.behind_target.wait_per_slot_up', '0.5');
    await set('stage-slots.yaml#stages.test.step_up', '4');
    await set('stage-slots.yaml#stages.impl.ceiling', '80');
    await set('stage-slots.yaml#stages.release.ceiling', '6');
    await set('stage-slots.yaml#stages.impl.remote_lane.unmeasured_slots_per_host', '8');
    const p = liveStageSlotsPolicy();
    expect(p.stages.impl!.waitPerSlotUp).toBe(3);
    expect(p.stages.review!.behind!.waitPerSlotUp).toBe(0.5);
    expect(p.stages.test!.stepUp).toBe(4);
    expect([p.stages.impl!.ceiling, p.stages.release!.ceiling]).toEqual([80, 6]);
    expect(p.stages.impl!.remoteLane!.unmeasuredSlotsPerHost).toBe(8);
  });
  test('review host caps ⊕ local reviewer slots', async () => {
    await set('review-host-caps.yaml#bounds.cores_per_slot', '4');
    await set('review-host-caps.yaml#hosts_per_tick_max', '5');
    await set('review-host-caps.yaml#placement.acp_local_slots.terra', '9');
    expect(loadReviewHostCapsPolicy()).toMatchObject({ coresPerSlot: 4, hostsPerTickMax: 5 });
    expect(loadReviewPlacementPolicy().localSlots?.terra).toBe(9);
  });
  test('pregate spread (memoised reader re-reads on a new ledger rev) · gate tier busy line', async () => {
    const before = liveHostSpreadPolicy().coresPerSlot;
    await set('pregate-host-spread.yaml#spread.cores_per_slot', String(before + 2));
    expect(liveHostSpreadPolicy().coresPerSlot).toBe(before + 2);
    await set('gate-pool-elastic.yaml#tiers.cloud.max_load_per_cpu', '1.1');
    expect(loadGatePoolElasticPolicy().tiers.cloud.maxLoadPerCpu).toBe(1.1);
  });
  test('fleet conductor: write concurrency · goals per tick · host batches · ask extra', async () => {
    await set('fleet-conductor.yaml#write.concurrency', '12');
    await set('fleet-conductor.yaml#board.goals_per_tick_max', '40');
    await set('resource-readiness.yaml#placement.actions.fleet-goal.batches_max', '8');
    await set('fleet-conductor.yaml#capacity.ask.max_extra', '6');
    const p = loadFleetConductorPolicy();
    expect(p.write.concurrency).toBe(12);
    expect(p.placement.hostBatchesMax).toBe(8);
    expect(p.capacity.ask.maxExtra).toBe(6);
    expect(JSON.stringify(p)).toContain('"goalsPerTickMax":40');
  });
  // 12-23 15:32: subagent_share went to 0 to stop bodies whose shell could not run a test; 15:41 four more went to spots, which do not read it.
  test('fleet conductor: subagents can be stopped on spots too', async () => {
    expect(loadFleetConductorPolicy().yield.spotSubagentFirst).toBe(true);
    await set('fleet-conductor.yaml#yield.subagent_share', '0');
    await set('fleet-conductor.yaml#yield.spot_subagent_first', 'false');
    expect(loadFleetConductorPolicy().yield).toMatchObject({ spotSubagentFirst: false, subagentShare: 0 });
  });
  test('burst lanes (memoised) · spot watch/demand · ready pool · stage-capacity rate and levers', async () => {
    liveBurstActuatorPolicy();
    await set('burst-actuators.yaml#max_units_per_pulse', '6');
    await set('burst-actuators.yaml#lanes.hands.remote_max', '16');
    const b = liveBurstActuatorPolicy();
    expect(b.maxUnitsPerPulse).toBe(6);
    expect(b.lanes.hands.placement?.remoteMax).toBe(16);
    await set('guardian-spot-workers.yaml#watch.reclaim_failures', '4');
    await set('guardian-spot-workers.yaml#watch.concurrency', '12');
    await set('guardian-spot-workers.yaml#demand.slots_per_worker', '4');
    const s = loadSpotPolicy();
    expect(s.watch.reclaimFailures).toBe(4);
    expect([s.watch.concurrency, s.demand.slotsPerWorker]).toEqual([12, 4]);
    await set('ready-pool.yaml#pool.max_ready', '6');
    expect(loadReadyPoolPolicy().pool.maxReady).toBe(6);
    await set('stage-capacity.yaml#rates.claimable_cap_per_live_hand', '3');
    await set('stage-capacity.yaml#levers.idle_claim_max_per_pull', '8');
    expect(loadStageCapacity(undefined, () => 'TC').rates.claimableCapPerLiveHand).toBe(3);
    expect(loadStageCapacityLevers().idleClaimMaxPerPull).toBe(8);
  });
});

describe('expiry in a long-running process (r1 C1) · exact over wildcard', () => {
  test('memoised readers (pregate spread · burst) drop a value the moment its --until passes — no new rev, same process', async () => {
    const yamlCores = liveHostSpreadPolicy().coresPerSlot; const yamlUnits = liveBurstActuatorPolicy().maxUnitsPerPulse;
    const untilMs = Date.now() + 1200;
    for (const [key, v] of [['pregate-host-spread.yaml#spread.cores_per_slot', String(yamlCores + 3)], ['burst-actuators.yaml#max_units_per_pulse', String(yamlUnits + 2)]] as const) {
      const r = await setOpsValue({ key, value: v, by: 'GUARDIAN', why: 'expiry scene', untilMs }, { stateRoot: root });
      expect(r.ok).toBe(true);
    }
    expect(liveHostSpreadPolicy().coresPerSlot).toBe(yamlCores + 3);
    expect(liveBurstActuatorPolicy().maxUnitsPerPulse).toBe(yamlUnits + 2);
    await Bun.sleep(Math.max(0, untilMs - Date.now()) + 100);
    expect(liveHostSpreadPolicy().coresPerSlot).toBe(yamlCores);
    expect(liveBurstActuatorPolicy().maxUnitsPerPulse).toBe(yamlUnits);
  });
  test('the land exact rule wins over the stage wildcard · other stages take the wildcard', () => {
    const reg = parseOpsRegistry(parse(readFileSync(opsRegistryPath(), 'utf8')));
    expect(ruleFor(reg, 'stage-slots.yaml#stages.land.wait_per_slot_up')?.pattern).toBe('stage-slots.yaml#stages.land.wait_per_slot_up');
    expect(ruleFor(reg, 'stage-slots.yaml#stages.impl.wait_per_slot_up')?.pattern).toBe('stage-slots.yaml#stages.*.wait_per_slot_up');
    expect(ruleFor(reg, 'stage-slots.yaml#stages.test.ceiling')).toBeNull();   // test/review ceilings stay knob / pregate.py bound
  });
});

describe('refused whole', () => {
  test('a strict parser that would refuse the overlaid file refuses the write (ready pool target over max)', async () => {
    const max = at(yamlOf('ready-pool.yaml'), 'pool.max_ready') as number;
    const r = await setOpsValue({ key: 'ready-pool.yaml#pool.target_burst_ready', value: String(max + 5), by: 'GUARDIAN', why: 'scene' }, { stateRoot: root });
    // either the parser's own cross rule refuses it, or the value is accepted and read back — never a silent clamp
    if (r.ok) expect(loadReadyPoolPolicy().pool.targetBurstReady).toBe(max + 5);
    else expect(r.error).toContain('would not parse');
  });
  test('out of range (review max_cap above the pregate.py bound 8)', async () => {
    const r = await setOpsValue({ key: 'review-host-caps.yaml#bounds.max_cap', value: '9', by: 'GUARDIAN', why: 'scene' }, { stateRoot: root });
    expect(r.error).toContain('outside');
  });
  test('withOpsValuesText: no ledger row = the very same text (formatting kept)', () => {
    const t = '# c\nspread:  { cores_per_slot: 4 }\n';
    expect(withOpsValuesText('pregate-host-spread.yaml', t)).toBe(t);
  });
});
