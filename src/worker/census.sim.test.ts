// WORKER-UNIFY-V2 census sim — one world with every kind of worker the federation runs today (12-03), read through the one
// join: local hand tabs (grok · codex · glm), VM hands bound only as seat-registry rows (ACP claude on gcp3 · ACP agy on aws2),
// a VM host whose panes did not answer, harness children (working · idle on ACP · idle on codex), an Elan, a mission, a Pod tab, a TA run, a hand's own els pane row
// and an ended row. Expectations are independent literals (규칙 11).
import { describe, expect, test } from 'bun:test';
import { discoverWorkers, type PaneRow, type RegistryWorkerRow } from '../kit/elan-resident/discovery.js';
import {
  assignableOrder, buildWorkerCensus, formatKpiLine, loadCensusPolicy, parseCensusPolicy, type CensusHand,
} from './census.js';
import { loadWorkerProfilePolicy, stallSignals, type RegistryFacts } from './profile.js';

const NOW = Date.UTC(2026, 11, 3, 6, 0, 0);
const min = (n: number): number => NOW - n * 60_000;
const iso = (n: number): string => new Date(min(n)).toISOString();

// the hand pool as liveHandPool returns it: local panes carry their facts · the VM hands are declared but «no pane»
const pool: CensusHand[] = [
  { seat: 'HAND-01', home: 'TC', state: 'idle', host: 'mshq', model: 'x-ai/grok-4.1-fast', since: min(30), heartbeatAt: min(1), stalled: false },
  { seat: 'HAND-02', home: 'TC', state: 'working', cell: 'LAND-QUEUE-1', host: 'mshq', model: 'gpt-6.1-terra', since: min(5), heartbeatAt: min(1), stalled: false },
  { seat: 'HAND-05', home: 'OP', state: 'idle', host: 'mshq', model: 'z-ai/glm-5.3', since: min(90), heartbeatAt: min(2), stalled: false },
  { seat: 'HAND-24', home: 'TC', state: 'no-pane' },
  { seat: 'HAND-17', home: 'TC', state: 'no-pane' },
  { seat: 'HAND-40', home: 'TC', state: 'no-pane' },
];
// seat registry rows the VM launcher bound (bind-row-vm: runtime eln — the brain is NOT in the row)
const seatRows: RegistryWorkerRow[] = [
  { address: 'HAND-24', host: 'gcp3', target: 'els:w042/t624/p174', wake: 'els', runtime: 'eln' },
  { address: 'HAND-17', host: 'aws2', target: 'els:w051/t617/p998', wake: 'els', runtime: 'eln' },
  { address: 'HAND-40', host: 'minih', target: 'els:w060/t640/p400', wake: 'els', runtime: 'eln' },
];
// the federation pane listing: gcp3 and aws2 answered (with the observed brain) · minih did not
const panes: PaneRow[] = [
  { address: 'gcp3:w042/t624/p174', host: 'gcp3', model: 'claude:claude-sonnet-5-5', status: { state: 'IDLE', since: min(50) } },
  { address: 'aws2:w051/t617/p998', host: 'aws2', model: 'agy:gemini-4-hydrogen-high', status: { state: 'IDLE', since: min(10) } },
];
const row = (r: Partial<RegistryFacts> & Pick<RegistryFacts, 'id' | 'kind' | 'actualState' | 'updatedAt'>): RegistryFacts =>
  ({ host: null, owner: null, parent: null, capabilitiesJson: null, ...r });
const registry: RegistryFacts[] = [
  row({ id: 'w-harness-1', kind: 'pane-agent', actualState: 'working', updatedAt: iso(2), owner: 'TC', parent: 'elan-7',
    capabilitiesJson: '{"fleet":{"driver":"child-harness"},"cellId":"TSC-AFFECTED-ROOTS-1","model":"claude:claude-sonnet-5-5"}' }),
  row({ id: 'elan-7', kind: 'elan', actualState: 'working', updatedAt: iso(1), owner: 'OP' }),
  row({ id: 'am-run-9', kind: 'pane-agent', actualState: 'working', updatedAt: iso(25), paneId: 'mission-feat-x', goal: 'fix the land queue' }),
  row({ id: 'p-pod-3', kind: 'cli', actualState: 'idle', updatedAt: iso(3), goal: 'pod:run-3', paneId: 'p-pod-3' }),
  row({ id: 'ta-run-4', kind: 'pane-agent', actualState: 'working', updatedAt: iso(4), capabilitiesJson: '{"fleet":{"driver":"ta"},"cellId":"DRAFT-ZERO"}' }),
  row({ id: 'worker-p1', kind: 'cli', actualState: 'idle', updatedAt: iso(1), owner: 'HAND-01' }),
  // an idle harness child opened on an ACP brain (fleet params.model agy:… · AGY-ACP-DSP-WORKER) — assignable like a hand ·
  // an idle harness child on a metered/active-pool brain — idle but not offered a cell (parked)
  row({ id: 'w-acp-idle', kind: 'pane-agent', actualState: 'idle', updatedAt: iso(40), owner: 'DSP',
    capabilitiesJson: '{"fleet":{"driver":"child-harness"},"model":"agy:gemini-4-hydrogen-high"}' }),
  row({ id: 'w-codex-idle', kind: 'pane-agent', actualState: 'idle', updatedAt: iso(60), owner: 'DSP',
    capabilitiesJson: '{"fleet":{"driver":"child-harness"},"model":"gpt-6.1-terra"}' }),
  row({ id: 'w-old', kind: 'pane-agent', actualState: 'done', updatedAt: iso(300), capabilitiesJson: '{"fleet":{"driver":"child-harness"}}' }),
];

function census() {
  const discovery = discoverWorkers({ registry: seatRows, panes, live: new Set(['HAND-01', 'HAND-02', 'HAND-05']), isWorker: () => true });
  return buildWorkerCensus({ hands: pool, discovery, registry, policy: loadWorkerProfilePolicy(), census: loadCensusPolicy(), now: NOW });
}

describe('WORKER-UNIFY-V2 census — one join over every worker kind', () => {
  test('every live worker is one row with its body — the hand\'s own els pane row and the ended row are not extra workers', () => {
    const c = census();
    const live = c.profiles.filter((p) => p.state !== 'done' && p.state !== 'failed' && p.state !== 'no-pane');
    expect(live.map((p) => `${p.id}=${p.body}`).sort()).toEqual([
      'am-run-9=mission', 'elan-7=elan',
      'HAND-01=hand', 'HAND-02=hand', 'HAND-05=hand', 'HAND-17=hand', 'HAND-24=hand',
      'p-pod-3=pod', 'ta-run-4=ta', 'w-acp-idle=harness-child', 'w-codex-idle=harness-child', 'w-harness-1=harness-child',
    ].sort());
    expect(c.profiles.some((p) => p.id === 'worker-p1')).toBe(false);
  });

  test('VM hands bound only as registry rows carry the observed ACP brain and host — not the row\'s «eln» runtime', () => {
    const c = census();
    const h24 = c.profiles.find((p) => p.id === 'HAND-24')!;
    const h17 = c.profiles.find((p) => p.id === 'HAND-17')!;
    expect([h24.state, h24.host, h24.brain?.family, h24.brain?.billing, h24.brain?.pacedBy]).toEqual(['idle', 'gcp3', 'acp:claude', 'subscription', 'own-window']);
    expect([h17.state, h17.host, h17.brain?.family]).toEqual(['idle', 'aws2', 'acp:agy']);
  });

  test('ONE KPI row: idle 5 (local grok · local glm · VM claude · VM agy · ACP harness child) · the unanswered host is unobserved, not idle', () => {
    const k = census().kpi;
    expect([k.workers, k.idle, k.working, k.stalled, k.parked, k.needsApproval, k.unobserved]).toEqual([12, 5, 4, 1, 2, 0, 1]);
    expect(k.byBody).toEqual({
      hand: { idle: 4, working: 1, stalled: 0, parked: 0 },
      'harness-child': { idle: 1, working: 1, stalled: 0, parked: 1 },
      elan: { idle: 0, working: 1, stalled: 0, parked: 0 },
      mission: { idle: 0, working: 0, stalled: 1, parked: 0 },
      pod: { idle: 0, working: 0, stalled: 0, parked: 1 },
      ta: { idle: 0, working: 1, stalled: 0, parked: 0 },
    });
    expect(k.byBrain['acp:claude/subscription']).toEqual({ idle: 1, working: 1, stalled: 0, parked: 0 });
    expect(k.byBrain['acp:agy/subscription']).toEqual({ idle: 2, working: 0, stalled: 0, parked: 0 });
    expect(k.byBrain['codex/subscription']).toEqual({ idle: 0, working: 1, stalled: 0, parked: 1 });
    expect(k.byBrain['glm/flat']).toEqual({ idle: 1, working: 0, stalled: 0, parked: 0 });
    expect(k.byHost.gcp3).toEqual({ idle: 1, working: 0, stalled: 0, parked: 0 });
    expect(census().unobserved).toEqual([{ seat: 'HAND-40', host: 'minih' }]);
    expect(formatKpiLine(k).startsWith('workers 12 · idle 5 · working 4 · stalled 1 · parked 2 · needs-approval 0 · unobserved 1 · brain idle/working/stalled/parked: ')).toBe(true);
  });

  test('12-03 mismatch: the KPI idle and the per-brain / per-body / per-host idle columns are one predicate — they sum to the same 5', () => {
    const k = census().kpi;
    const sum = (t: Record<string, { idle: number }>): number => Object.values(t).reduce((n, c) => n + c.idle, 0);
    expect([k.idle, sum(k.byBrain), sum(k.byBody), sum(k.byHost), census().assignable.length]).toEqual([5, 5, 5, 5, 5]);
    // every live worker lands in exactly one bucket
    expect(k.idle + k.working + k.stalled + k.parked).toBe(12);
  });

  test('one assignment order over the one idle set: subscription windows first (family order claude → agy → grok · longest idle first within a family), then the flat plan', () => {
    // WORKER-UNIFY-ONE-DOOR: within subscription, assign.family_order puts the agy hand (HAND-17) before the grok hand (HAND-01).
    expect(census().assignable.map((p) => p.id)).toEqual(['HAND-24', 'w-acp-idle', 'HAND-17', 'HAND-01', 'HAND-05']);
  });

  test('assigning two ready cells takes the first two — the ACP claude hand on gcp3 and the idle ACP harness child', () => {
    const c = census();
    const ready = ['WORKER-LEGACY-EXPIRE-WAVE1', 'SHELL-WORKER-SESSION'];
    const plan = ready.map((cell, i) => `${cell}→${c.assignable[i]!.id}`);
    expect(plan).toEqual(['WORKER-LEGACY-EXPIRE-WAVE1→HAND-24', 'SHELL-WORKER-SESSION→w-acp-idle']);
  });

  test('the stalled mission (25 min without a beat · policy 20) signals once per episode', () => {
    const c = census();
    const first = stallSignals(c.profiles, new Set());
    expect(first.signals.map((p) => p.id)).toEqual(['am-run-9']);
    expect(stallSignals(c.profiles, first.seen).signals).toEqual([]);
  });

  test('the pane listing failed entirely: every bound VM hand is unobserved, the local idle count stands', () => {
    const discovery = discoverWorkers({ registry: seatRows, panes: null, live: new Set(['HAND-01', 'HAND-02', 'HAND-05']), isWorker: () => true });
    const c = buildWorkerCensus({ hands: pool, discovery, registry: [], policy: loadWorkerProfilePolicy(), census: loadCensusPolicy(), now: NOW });
    expect([c.kpi.idle, c.kpi.unobserved]).toEqual([2, 3]);
    expect(c.assignable.map((p) => p.id)).toEqual(['HAND-01', 'HAND-05']);
  });

  test('12-03 fix: a failed source is reported, not folded into a silent 0 — omitted sourceErrors defaults to the empty list', () => {
    const c = census();
    expect(c.sourceErrors).toEqual([]);
    const faulted = buildWorkerCensus({
      hands: pool, discovery: c.profiles.length ? discoverWorkers({ registry: seatRows, panes, live: new Set(['HAND-01', 'HAND-02', 'HAND-05']), isWorker: () => true }) : null,
      registry: [], policy: loadWorkerProfilePolicy(), census: loadCensusPolicy(), now: NOW,
      sourceErrors: ['liveWorkerLedgers: ECONNREFUSED', 'WorkerRegistryStore: ENOENT worker-registry.sqlite'],
    });
    expect(faulted.sourceErrors).toEqual(['liveWorkerLedgers: ECONNREFUSED', 'WorkerRegistryStore: ENOENT worker-registry.sqlite']);
  });
});

describe('census policy (worker-fleet.yaml profile.assign_order)', () => {
  test('the live order is subscription → flat → metered', () => {
    expect(loadCensusPolicy()).toEqual({ assignOrder: ['subscription', 'flat', 'metered'], familyOrder: ['codex', 'acp:claude', 'acp:agy', 'grok'] });
  });

  test('an invalid order is refused with every problem listed', () => {
    expect(parseCensusPolicy('profile:\n  assign_order: [subscription, free, subscription]\n').errors)
      .toEqual(['profile.assign_order[1]: one of subscription|flat|metered', 'profile.assign_order: each billing once']);
    expect(parseCensusPolicy('profile: {}\n').errors).toEqual(['profile.assign_order: a non-empty list is required']);
  });

  test('no policy: idle workers keep longest-idle order (no billing preference invented)', () => {
    const c = census();
    const since = new Map([['HAND-24', min(50)], ['HAND-01', min(30)], ['HAND-17', min(10)], ['HAND-05', min(90)]]);
    expect(assignableOrder(c.assignable, since, null).map((p) => p.id)).toEqual(['HAND-05', 'HAND-24', 'HAND-01', 'HAND-17', 'w-acp-idle']);
  });
});
