// CAPACITY-OPS-VALUES (대표 12-21 01:5x «용량 관련해서 수호자가 DB 값만 바꿔서 해결 안 되는 것이 있는지 전수 · PR 조정이 아니라 DB 로») ⊕
// OPS-VALUE-AUDIT-WHY (대표 12-21 02:0x «수정할 때 이유 같은 것도 로그로 남아야») — scenes: one ledger row moves each capacity reader
// (tick children · judge shards · hand host cap · remote-check capacity ⊕ RAM reserve · land/test/review stage slots · spot fleet) ·
// out of range / a broken cross-key pair is refused (rejected audit row) · every write is in history with by · why · before → after ·
// until · ref (crown / decision id) · a write with no reason is refused.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { auditRefOf, opsRegistryPath, repoRoot, resetOpsValuesMemo, setOpsValue, unsetOpsValue } from './live.js';
import { parseOpsRegistry } from './index.js';
import { OpsValueStore } from './store.js';
import { tickLoadPolicy } from '../../loops/tick-load.js';
import { shardPolicy } from '../judge-queue/shards.js';
import { loadHandSpawnPolicy } from '../hand-spawn/policy.js';
import { loadCapacityPolicy } from '../resource-facts/capacity.js';
import { loadLandChecksPolicy } from '../../land-graph/land-checks-remote.js';
import { liveStageSlotsPolicy } from '../stage-slots/live.js';
import { loadSpotPolicy } from '../../res-graphs/spot-workers.js';

let root: string;
const prevState = process.env.ELANOUS_STATE_DIR;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'ops-cap-')); process.env.ELANOUS_STATE_DIR = root; resetOpsValuesMemo(); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); if (prevState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prevState; resetOpsValuesMemo(); });

const set = (key: string, value: string, why = 'capacity scene') => setOpsValue({ key, value, by: 'GUARDIAN', why }, { stateRoot: root });
const yamlOf = (f: string): unknown => parse(readFileSync(join(repoRoot(), 'graphs', 'policies', f), 'utf8'));
const at = (doc: unknown, path: string): unknown => path.split('.').reduce<unknown>((o, s) => (o as Record<string, unknown> | undefined)?.[s], doc);

describe('capacity keys are registered and exist in their YAML', () => {
  test('every CAPACITY-OPS-VALUES key (wildcards expanded) names an existing YAML number', () => {
    const reg = parseOpsRegistry(parse(readFileSync(opsRegistryPath(), 'utf8')));
    const files = ['tick-spawn.yaml', 'hand-spawn.yaml', 'judge-butler-shards.yaml', 'land-checks-remote.yaml', 'stage-slots.yaml', 'guardian-spot-workers/fleet.yaml'];
    const keys = reg.keys.filter(k => files.includes(k.file));
    expect(keys.length).toBeGreaterThanOrEqual(19);
    for (const k of keys) {
      const doc = yamlOf(k.file); const path = ([] as string[]).concat(k.path as unknown as string[]).join('.');
      if (!path.includes('*')) { expect(`${k.pattern}:${typeof at(doc, path)}`).toBe(`${k.pattern}:number`); continue; }
      const [head, tail] = path.split('.*.') as [string, string];
      // a wildcard covers the children that carry the leaf (stage-slots land has no step_up) — at least one, each a number
      const kids = Object.values((at(doc, head) ?? {}) as Record<string, unknown>).map(c => at(c, tail)).filter(v => v !== undefined);
      expect(kids.length).toBeGreaterThan(0);
      for (const v of kids) expect(typeof v).toBe('number');
    }
  });
});

describe('one ledger row moves each capacity reader (no PR · no rail)', () => {
  test('tick-spawn: max_children · ceiling · a stage share', async () => {
    expect(tickLoadPolicy().max).toBe(3); // 6 less the CEO tick's slot, the urgent slot and the chair's slot (from_ordinary)
    expect((await set('tick-spawn.yaml#max_children_ceiling', '40')).ok).toBe(true);
    expect((await set('tick-spawn.yaml#max_children', '12')).ok).toBe(true);
    expect((await set('tick-spawn.yaml#stage_shares.review.max_children', '1')).ok).toBe(true);
    const p = tickLoadPolicy();
    expect([p.max, p.ceiling, p.short!.max]).toEqual([9, 37, 4]);
  });
  test('tick-spawn stage share: a ledger value is the share admission cap · 0 keeps the share with no room (r1 C1)', async () => {
    expect((await set('tick-spawn.yaml#stage_shares.judge.max_children', '3')).ok).toBe(true);
    expect(tickLoadPolicy().stages.get('judge-butler')).toEqual({ name: 'judge', max: 1 });   // bounded by the share's graph count (1)
    expect((await set('tick-spawn.yaml#stage_shares.review.max_children', '0')).ok).toBe(true);
    expect(tickLoadPolicy().stages.get('review-loop-agent')).toEqual({ name: 'review', max: 0 });
    expect(tickLoadPolicy(() => 'stage_shares:\n  x: { graphs: [g], max_children: nope }').stages.has('g')).toBe(false);   // invalid → ordinary
  });
  test('judge shards: k_max · cells_per_shard', async () => {
    expect((await set('judge-butler-shards.yaml#k_max', '16')).ok).toBe(true);
    expect((await set('judge-butler-shards.yaml#cells_per_shard', '10')).ok).toBe(true);
    expect(shardPolicy()).toMatchObject({ kMax: 16, perShard: 10 });
  });
  test('hand host cap: max · per_core · memory_share', async () => {
    expect((await set('hand-spawn.yaml#host_cap.max', '40')).ok).toBe(true);
    expect((await set('hand-spawn.yaml#host_cap.per_core', '1.5')).ok).toBe(true);
    expect((await set('hand-spawn.yaml#host_cap.memory_share', '0.7')).ok).toBe(true);
    expect(loadHandSpawnPolicy().hostCap).toMatchObject({ max: 40, perCore: 1.5, memoryShare: 0.7 });
  });
  test('remote check hosts: busy line ⊕ the RAM reserve (both readers of land-checks-remote.yaml)', async () => {
    expect((await set('land-checks-remote.yaml#capacity.max_load_per_cpu', '1.2')).ok).toBe(true);
    expect((await set('land-checks-remote.yaml#capacity.min_free_cores', '2')).ok).toBe(true);
    expect((await set('land-checks-remote.yaml#slots.mem_reserve_gb', '10')).ok).toBe(true);
    expect(loadCapacityPolicy()).toMatchObject({ maxLoadPerCpu: 1.2, minFreeCores: 2 });
    expect(loadLandChecksPolicy().slots?.memReserveGb).toBe(10);
    expect((await set('land-checks-remote.yaml#capacity.min_mem_avail_gb', '20')).ok).toBe(true);
    expect((await set('land-checks-remote.yaml#slots.mem_reserve_gate_spot_gb', '4')).ok).toBe(true);
    expect(loadCapacityPolicy().minMemAvailGb).toBe(20);
    expect(loadLandChecksPolicy().slots?.memReserveGateSpotGb).toBe(4);
  });
  test('stage slots: land queue bar · behind-target bar · unmeasured share · pregate per-host · per-reviewer', async () => {
    for (const [k, v] of [['stages.land.wait_per_slot_up', '1'], ['stages.land.behind_target.wait_per_slot_up', '0.5'], ['stages.land.remote_lane.unmeasured_cpu_share', '0.5'],
      ['stages.test.remote_lane.slots_per_host', '6'], ['stages.test.remote_lane.ram_gb_per_slot', '8'], ['stages.test.remote_lane.cores_per_slot', '2'], ['stages.review.per_reviewer_slots', '6']] as const) expect((await set(`stage-slots.yaml#${k}`, v)).ok).toBe(true);
    const p = liveStageSlotsPolicy();
    expect(p.stages.land!.waitPerSlotUp).toBe(1);
    expect(p.stages.land!.behind!.waitPerSlotUp).toBe(0.5);
    expect(p.stages.land!.remoteLane!.unmeasuredCpuShare).toBe(0.5);
    expect(p.stages.test!.remoteLane!.slotsPerHost).toBe(6);
    expect(p.stages.test!.remoteLane).toMatchObject({ ramGbPerSlot: 8, coresPerSlot: 2 });
    expect(p.stages.review!.perReviewerSlots).toBe(6);
  });
  test('spot fleet module: max_workers · scale_up.step_max', async () => {
    expect((await set('guardian-spot-workers/fleet.yaml#fleet.max_workers', '30')).ok).toBe(true);
    expect((await set('guardian-spot-workers/fleet.yaml#scale_up.step_max', '10')).ok).toBe(true);
    const p = loadSpotPolicy();
    expect([p.fleet.maxWorkers, p.scaleUp.stepMax]).toEqual([30, 10]);
  });
  test('no ledger row = the YAML default (unset returns it)', async () => {
    await set('judge-butler-shards.yaml#k_max', '16');
    expect((await unsetOpsValue('judge-butler-shards.yaml#k_max', 'GUARDIAN', 'back to default', { stateRoot: root })).ok).toBe(true);
    expect(shardPolicy().kMax).toBe(at(yamlOf('judge-butler-shards.yaml'), 'k_max') as number);
  });
});

describe('refused whole (never clamped) — each a rejected audit row', () => {
  test('out of range · broken cross-key pair · a strict parser refusing the result', async () => {
    expect((await set('judge-butler-shards.yaml#k_max', '999')).error).toContain('outside');
    expect((await set('tick-spawn.yaml#max_children', '30')).error).toContain('max_children_ceiling');
    expect((await set('guardian-spot-workers/fleet.yaml#fleet.max_workers', '1')).error).toContain('min_workers');
    expect(shardPolicy().kMax).toBe(8);
    const s = OpsValueStore.open(root)!; const h = s.history(); s.close();
    expect(h.filter(r => r.type === 'rejected').length).toBe(3);
  });
});

describe('OPS-VALUE-AUDIT-WHY — every change carries who · why · before → after · until · source', () => {
  test('set and unset rows: by · why · before (YAML default) → after · until · crown ref from the reason or --ref', async () => {
    const untilMs = Date.now() + 3_600_000;
    expect((await setOpsValue({ key: 'judge-butler-shards.yaml#k_max', value: '12', by: 'guardian', why: 'crown-1221-0150-capacity «DB 로 관리»', untilMs }, { stateRoot: root })).ok).toBe(true);
    expect((await setOpsValue({ key: 'judge-butler-shards.yaml#k_max', value: '16', by: 'OP', why: 'queue 40 · judge wait 30 min', ref: 'decision-77' }, { stateRoot: root })).ok).toBe(true);
    expect((await unsetOpsValue('judge-butler-shards.yaml#k_max', 'OP', 'queue drained', { stateRoot: root })).ok).toBe(true);
    const s = OpsValueStore.open(root)!; const [un, second, first] = s.history('judge-butler-shards.yaml#k_max'); s.close();
    expect(first).toMatchObject({ type: 'set', by: 'GUARDIAN', why: 'crown-1221-0150-capacity «DB 로 관리»', before: 8, after: 12, ref: 'crown-1221-0150-capacity', until: new Date(untilMs).toISOString() });
    expect(second).toMatchObject({ type: 'set', by: 'OP', before: 12, after: 16, ref: 'decision-77', until: null });
    expect(un).toMatchObject({ type: 'unset', by: 'OP', why: 'queue drained', before: 16, after: 8, ref: null });
  });
  test('an expired ledger row is not «before» — the YAML default readers saw is (r1 C2)', async () => {
    const t0 = new Date('2026-12-21T00:00:00Z');
    expect((await setOpsValue({ key: 'judge-butler-shards.yaml#k_max', value: '12', by: 'OP', why: 'burst', untilMs: t0.getTime() + 60_000 }, { stateRoot: root, now: t0 })).ok).toBe(true);
    const later = new Date(t0.getTime() + 3_600_000);
    expect((await setOpsValue({ key: 'judge-butler-shards.yaml#k_max', value: '16', by: 'OP', why: 'again' }, { stateRoot: root, now: later })).ok).toBe(true);
    expect((await setOpsValue({ key: 'judge-butler-shards.yaml#k_max', value: '10', by: 'OP', why: 'short', untilMs: later.getTime() + 60_000 }, { stateRoot: root, now: later })).ok).toBe(true);
    expect((await unsetOpsValue('judge-butler-shards.yaml#k_max', 'OP', 'after expiry', { stateRoot: root, now: new Date(later.getTime() + 3_600_000) })).ok).toBe(true);
    const s = OpsValueStore.open(root)!; const [un, third, second] = s.history('judge-butler-shards.yaml#k_max'); s.close();
    expect(second).toMatchObject({ type: 'set', before: 8, after: 16 });
    expect(third).toMatchObject({ type: 'set', before: 16, after: 10 });
    expect(un).toMatchObject({ type: 'unset', before: 8, after: 8 });
  });
  test('no reason → refused, and the attempt itself is an audit row', async () => {
    const r = await setOpsValue({ key: 'hand-spawn.yaml#host_cap.max', value: '40', by: 'GUARDIAN', why: '   ' }, { stateRoot: root });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('--why');
    expect(loadHandSpawnPolicy().hostCap.max).toBe(24);
    const s = OpsValueStore.open(root)!; const [row] = s.history('hand-spawn.yaml#host_cap.max'); s.close();
    expect(row).toMatchObject({ type: 'rejected', by: 'GUARDIAN' });
  });
  test('ref extraction: --ref wins · crown/decision ids found in the reason · plain prose has none', () => {
    expect(auditRefOf('x crown-1221-a y', 'dec-9')).toBe('dec-9');
    expect(auditRefOf('per decision-42 and crown-1')).toBe('decision-42');
    expect(auditRefOf('queue piled up')).toBeNull();
  });
  test('an old ledger (no before/after/ref columns) migrates on the next write and its old rows read as null', async () => {
    const { Database } = await import('bun:sqlite');
    const { opsLedgerPath } = await import('./store.js');
    const { mkdirSync } = await import('node:fs'); const { dirname } = await import('node:path');
    mkdirSync(dirname(opsLedgerPath(root)), { recursive: true });
    const db = new Database(opsLedgerPath(root), { create: true });
    db.run(`CREATE TABLE ops_values (key TEXT PRIMARY KEY, value TEXT NOT NULL, rev INTEGER NOT NULL, written_by TEXT NOT NULL, why TEXT NOT NULL, until TEXT, set_at TEXT NOT NULL)`);
    db.run(`CREATE TABLE ops_value_events (seq INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, type TEXT NOT NULL CHECK (type IN ('set', 'unset', 'rejected')), value TEXT, prev TEXT, written_by TEXT NOT NULL, why TEXT NOT NULL, until TEXT, error TEXT, at TEXT NOT NULL)`);
    db.run(`INSERT INTO ops_value_events (key, type, value, prev, written_by, why, at) VALUES ('judge-butler-shards.yaml#k_max', 'rejected', '1', NULL, 'OP', 'old', '2026-12-20T00:00:00Z')`);
    db.close();
    expect((await set('judge-butler-shards.yaml#k_max', '10', 'after migration')).ok).toBe(true);
    const s = OpsValueStore.open(root)!; const [now, old] = s.history('judge-butler-shards.yaml#k_max'); s.close();
    expect(now).toMatchObject({ before: 8, after: 10 });
    expect(old).toMatchObject({ why: 'old', before: null, after: null, ref: null });
  });
});
