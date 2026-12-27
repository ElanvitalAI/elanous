// GUARDIAN-CAPACITY-RUBRIC (0.4.14 P0 · 대표 12-13 16:5x «이걸 왜 수호자가 못 보고 있나») — today's ledgers replayed through the rubric.
// Rows below are the live 12-13 rows (train.jsonl `train.pretsc-host-mem` · land ledger refusals of #45932 · resource facts of 07:16Z ·
// spot fleet ready rows). Policy = the shipped YAML (no second literal). Before this rubric: no reader of these rows (0 prescriptions).
import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parsePlaybook } from '../kit/homeostasis/playbook.js';
import { loadCapacityPolicy } from '../kit/resource-facts/capacity.js';
import { capacityRubric, loadCapacityRubricPolicy, parseCapacityRubricPolicy, runCapacityRubric, spotRamGiB, type RubricInput } from './capacity-rubric.js';
import { readSpotAsk, spotAskPath } from './kpi-capacity.js';
import { resRoot } from './burst.js';

const TRAIN = "{\"at\":\"2026-12-13T03:48:02.898Z\",\"pr\":44263,\"head\":\"1d6e93c6bf52775cf0b0df213262d5f4c8674f61\",\"event\":\"train.pretsc-host-mem\",\"floorGb\":25,\"short\":[{\"host\":\"spot-aws-12131229-c61e0a75\",\"availGb\":14.4}],\"reason\":\"tsc memory short\"}\n{\"at\":\"2026-12-13T03:55:09.031Z\",\"pr\":44263,\"head\":\"1d6e93c6bf52775cf0b0df213262d5f4c8674f61\",\"event\":\"train.pretsc-host-mem\",\"floorGb\":25,\"short\":[{\"host\":\"spot-aws-12131229-c61e0a75\",\"availGb\":14.6},{\"host\":\"minim5\",\"availGb\":20.2}],\"reason\":\"tsc memory short\"}\n{\"at\":\"2026-12-13T04:37:48.569Z\",\"pr\":45909,\"head\":\"bff8eae4a5eb175858f41d435167a43684717cfd\",\"event\":\"train.pretsc-host-mem\",\"floorGb\":25,\"short\":[{\"host\":\"spot-aws-12131257-e435fcf3\",\"availGb\":14.5},{\"host\":\"spot-aws-12131257-bd395585\",\"availGb\":12.4}],\"reason\":\"tsc memory short\"}\n{\"at\":\"2026-12-13T05:01:54.206Z\",\"pr\":45964,\"head\":\"a38612332e68c43bdccb8d18887b3847b0284ce0\",\"event\":\"train.pretsc-host-mem\",\"floorGb\":25,\"short\":[{\"host\":\"spot-aws-12131257-e435fcf3\",\"availGb\":14.6},{\"host\":\"spot-aws-12131257-bd395585\",\"availGb\":14.5}],\"reason\":\"tsc memory short\"}\n{\"at\":\"2026-12-13T06:40:39.597Z\",\"pr\":45932,\"head\":\"aefc69180dbb80f010781f7cb87712c29baa1006\",\"event\":\"train.pretsc-host-mem\",\"floorGb\":25,\"short\":[{\"host\":\"spot-aws-12131519-ccc4bb52\",\"availGb\":14.6},{\"host\":\"spot-aws-12131519-f21bcbbd\",\"availGb\":14.6},{\"host\":\"spot-aws-12131203-29be6971\",\"availGb\":24.5}],\"reason\":\"no host with tsc memory\"}\n{\"at\":\"2026-12-13T07:21:15.822Z\",\"pr\":45932,\"head\":\"aefc69180dbb80f010781f7cb87712c29baa1006\",\"event\":\"train.pretsc-host-mem\",\"floorGb\":25,\"short\":[{\"host\":\"minim5\",\"availGb\":17.6},{\"host\":\"spot-aws-12131203-29be6971\",\"availGb\":19.1},{\"host\":\"spot-aws-12131519-f21bcbbd\",\"availGb\":2.6}],\"reason\":\"tsc memory short\"}";
const LAND = "{\"at\":\"2026-12-13T07:13:03.305Z\",\"mode\":\"live\",\"pr\":45932,\"head\":\"aefc69180dbb80f010781f7cb87712c29baa1006\",\"event\":\"refused\",\"cls\":\"tsc-timeout\",\"why\":\"STOP tsc-preflight rc=2 (land-enqueue 와 같은 main-delta 타입검사 · 11-20 #38817 main 빨강 재발 방지) · reason=no-reachable-host waited=11s\",\"ctx\":\"4771d6742531e136\",\"next\":{\"owner\":\"GUARDIAN\",\"action\":\"tsc-timeout\"}}\n{\"at\":\"2026-12-13T07:19:01.148Z\",\"mode\":\"live\",\"pr\":45932,\"head\":\"aefc69180dbb80f010781f7cb87712c29baa1006\",\"event\":\"refused\",\"cls\":\"tsc-timeout\",\"why\":\"STOP tsc-preflight rc=2 (land-enqueue 와 같은 main-delta 타입검사 · 11-20 #38817 main 빨강 재발 방지) · reason=no-reachable-host waited=11s\",\"ctx\":\"4771d6742531e136\",\"next\":{\"owner\":\"GUARDIAN\",\"action\":\"tsc-timeout\"}}";
const NOW = new Date('2026-12-13T07:25:00Z');
const at = '2026-12-13T07:16:40Z';
const pol = loadCapacityRubricPolicy();
// The 12-13 replay used 9 GB for tsc plus a 16 GB hand-host reserve; current policy has since changed (#53155).
const floor = 25; // 출처: #46097 land-checks-remote.yaml 12-13 replay
const input = (over: Partial<RubricInput> = {}): RubricInput => ({
  trainLines: TRAIN, landLines: LAND, capacity: loadCapacityPolicy(), tscFloorGb: floor,
  facts: [
    { host: 'msb1', ncpu: 32, load1: 29.17, loadAt: at, memAvailGb: 322, health: 'healthy' },
    { host: 'minim5', ncpu: 18, load1: 16.19, loadAt: at, memAvailGb: 17, health: 'healthy' },
    { host: 'mshq', ncpu: 18, load1: 38, loadAt: at, memAvailGb: 110, health: 'healthy', hq: true },
    { host: 'minih', ncpu: 14, load1: 37, loadAt: at, memAvailGb: 30, health: 'reserved' },
  ],
  spots: [
    { host: 'spot-aws-12131519-f21bcbbd', state: 'ready', roles: ['gate', 'test', 'hand'], why: 'onboarded linux-ubuntu/8c/15G' },
    { host: 'spot-aws-12131203-29be6971', state: 'ready', roles: ['gate', 'test', 'hand'], why: 'onboarded linux-ubuntu/8c/30G' },
    { host: 'spot-aws-12131630-72e8fdc0', state: 'ready', roles: ['gate', 'test', 'hand'], why: 'onboarded linux-ubuntu/8c/61G' },
    { host: 'spot-old', state: 'gone', roles: ['gate'], why: 'onboarded linux-ubuntu/8c/15G' },
  ],
  ...over,
});

describe('GUARDIAN-CAPACITY-RUBRIC · 12-13 replay', () => {
  test('the four rows fire on today\'s ledgers (before: no reader at all)', () => {
    const { readings, findings } = capacityRubric(input(), pol, NOW);
    expect(Object.fromEntries(readings.map(r => [r.rule, r.state]))).toEqual({ tsc_pool_memory_short: 'fail', land_host_refusal_intake: 'fail', stranded_capacity: 'warn', spot_tsc_floor: 'fail' });
    expect(findings.find(f => f.rule === 'land_host_refusal_intake')?.why).toContain('#45932');
    // stranded = msb1 only (minim5 has no RAM · HQ and reserved never)
    expect(findings.filter(f => f.rule === 'stranded_capacity').map(f => f.subject)).toEqual(['msb1']);
    // The historical replay uses the 25 GB floor; gone workers are not graded.
    expect(findings.filter(f => f.rule === 'spot_tsc_floor').map(f => f.subject)).toEqual(['spot-aws-12131519-f21bcbbd']);
  });

  test('quiet hour → ok rows, no finding · unreadable floor → spot row unknown (never ok)', () => {
    const r = capacityRubric(input({ trainLines: '', landLines: '', facts: [], spots: [] }), pol, NOW);
    expect(r.findings).toEqual([]);
    expect(capacityRubric(input({ tscFloorGb: null }), pol, NOW).readings.find(x => x.rule === 'spot_tsc_floor')?.state).toBe('unknown');
  });

  test('live run: prescriptions for GUARDIAN (consumed by the land-host-reroute playbook) ⊕ a tsc-capable spot ask · no duplicate next run', () => {
    const root = mkdtempSync(join(tmpdir(), 'cap-rubric-'));
    try {
      const deps = { stateRoot: join(root, 'state'), root: resRoot(join(root, 'seat')), now: NOW, policy: pol, input: () => input() };
      const out = runCapacityRubric(deps);
      expect(out.outcome).toBe('ok');
      const ledger = join(root, 'state', pol.prescribe.ledger);
      const rows = readFileSync(ledger, 'utf8').trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>);
      expect(rows.map(r => r.sign).sort()).toEqual(['land_host_refusal_intake', 'spot_tsc_floor', 'stranded_capacity', 'tsc_pool_memory_short']);
      for (const r of rows) expect(r).toMatchObject({ state: 'open', action: 'land-host-reroute', hygiene_class: 'land-host-reroute', agent: 'GUARDIAN' });
      const ask = readSpotAsk(deps.root, NOW);
      expect(ask?.extra).toBe(1);
      expect(ask?.minMemGb).toBe(25); // 출처: #46097 land-checks-remote.yaml 12-13 replay
      expect(JSON.parse(readFileSync(spotAskPath(deps.root), 'utf8')).minMemGb).toBe(25);
      runCapacityRubric(deps);   // same hour → the same finding ids are not written again
      expect(readFileSync(ledger, 'utf8').trim().split('\n')).toHaveLength(rows.length);
      expect(existsSync(join(deps.root, 'capacity-rubric', 'ledger.jsonl'))).toBe(true);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('spot ask merge: never lowers a standing count, RAM floor or deadline (terra r1 must-fix 1)', () => {
    const root = mkdtempSync(join(tmpdir(), 'cap-rubric-merge-'));
    try {
      const deps = { stateRoot: join(root, 'state'), root: join(root, 'res'), now: NOW, policy: pol, input: () => input() };
      const p = spotAskPath(deps.root); mkdirSync(dirname(p), { recursive: true });
      // a bigger KPI ask without a floor → count kept (3) · floor added
      writeFileSync(p, JSON.stringify({ extra: 3, why: 'kpi', until: '2026-12-13T09:00:00Z', by: 'GUARDIAN' }));
      runCapacityRubric(deps);
      expect(JSON.parse(readFileSync(p, 'utf8'))).toMatchObject({ extra: 3, minMemGb: 25, until: '2026-12-13T09:00:00.000Z' }); // 출처: #46097 land-checks-remote.yaml 12-13 replay
      // a standing higher floor (64) → kept when the rubric (floor 25) asks again
      writeFileSync(p, JSON.stringify({ extra: 0.5, why: 'other', until: '2026-12-13T07:30:00Z', by: 'GUARDIAN', minMemGb: 64 })); // 출처: 내부 문서 `CONDUCTOR` (synthetic capacity-ledger fixture)
      runCapacityRubric({ ...deps, now: new Date('2026-12-13T07:26:00Z') });
      expect(JSON.parse(readFileSync(p, 'utf8'))).toMatchObject({ extra: 1, minMemGb: 64 }); // 출처: 내부 문서 `CONDUCTOR` (synthetic capacity-ledger fixture)
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('spot row: unreadable fleet or a ready gate worker without a RAM line = unknown (never ok)', () => {
    const st = (over: Partial<RubricInput>) => capacityRubric(input(over), pol, NOW).readings.find(x => x.rule === 'spot_tsc_floor')?.state;
    expect(st({ spots: null })).toBe('unknown');
    expect(st({ spots: [{ host: 'spot-x', state: 'ready', roles: ['gate'], why: 'notice aws-instance-action' }] })).toBe('unknown');
    expect(st({ spots: [{ host: 'spot-y', state: 'ready', roles: ['gate'], why: 'onboarded linux-ubuntu/8c/61G' }] })).toBe('ok');
  });

  test('the consumer: GUARDIAN maps land-host-reroute to a playbook that parses', () => {
    const map = readFileSync(join(import.meta.dir, '../../graphs/loop-agents/guardian/homeostasis/consume-prescriptions.yaml'), 'utf8');
    expect(map).toContain('land-host-reroute: graphs/loop-agents/guardian/homeostasis/land-host-reroute.yaml');
    const pb = parsePlaybook(readFileSync(join(import.meta.dir, '../../graphs/loop-agents/guardian/homeostasis/land-host-reroute.yaml'), 'utf8'));
    expect(pb.errors).toEqual([]);
  });

  test('policy: strict loader names a missing field · RAM parse reads the onboarding line', () => {
    expect(() => parseCapacityRubricPolicy('window_min: 60\n')).toThrow(/tail_bytes|rows/);
    expect(spotRamGiB('onboarded linux-ubuntu/8c/15G')).toBe(15);
    expect(spotRamGiB('notice aws-instance-action')).toBeNull();
  });
});
