// WORKER-UNIFY-V2 profile (§19) — one worker row from any supervisor's chair. Expectations are independent literals (규칙 11):
// the 12-03 incident shape (an ACP-brained hand on a VM read as an eln grok tab and capped) is replayed end to end through the
// real read window (routeElsHttp) → federation → hand pool → profile → DSP active-pool filter.
import { describe, expect, test } from 'bun:test';
import type { ElsCore } from '../els/core.js';
import { createFederation } from '../els/federation.js';
import { routeElsHttp } from '../els/http.js';
import { filterByActivePool, type ActivePoolPolicy } from '../kit/resource-facts/llm-pack.js';
import { buildHandPool } from '../seat/hand-pool.js';
import { paneStatesOf } from '../seat/hand-pool-live.js';
import {
  brainOf, idleWorkers, loadWorkerProfilePolicy, pacedByOwnWindow, parseWorkerProfilePolicy, profileCounts, stallSignals,
  workerProfiles, type RegistryFacts,
} from './profile.js';

const NOW = Date.UTC(2026, 11, 3, 3, 0, 0);
const policy = loadWorkerProfilePolicy()!;

describe('profile policy (graphs/policies/worker-fleet.yaml profile)', () => {
  test('the live block parses and names the ACP brains as own-window subscriptions', () => {
    expect(policy).not.toBeNull();
    expect(brainOf('claude:claude-sonnet-5-5', policy)).toEqual({ model: 'claude:claude-sonnet-5-5', family: 'acp:claude', billing: 'subscription', pacedBy: 'own-window' });
    expect(brainOf('agy:gemini-4-hydrogen-high', policy)).toEqual({ model: 'agy:gemini-4-hydrogen-high', family: 'acp:agy', billing: 'subscription', pacedBy: 'own-window' });
    expect(brainOf('gpt-6.1-terra', policy)?.family).toBe('codex');
    expect(brainOf('z-ai/glm-5.3', policy)).toMatchObject({ family: 'glm', billing: 'flat', pacedBy: 'active-pool' });
    expect(brainOf('x-ai/grok-4.1-fast', policy)).toMatchObject({ family: 'grok', pacedBy: 'active-pool' });
  });

  test('an unknown brain is metered and in the active pool — never free, never hidden; no model = no brain', () => {
    expect(brainOf('mystery-7b', policy)).toEqual({ model: 'mystery-7b', family: 'mystery', billing: 'metered', pacedBy: 'active-pool' });
    expect(brainOf(undefined, policy)).toBeNull();
    expect(brainOf('  ', policy)).toBeNull();
  });

  test('an invalid block is refused with every problem listed', () => {
    const bad = parseWorkerProfilePolicy('profile:\n  brains:\n    - { match: "", family: x, billing: free, paced_by: nope }\n  heartbeat_stale_min: 0\n');
    expect(bad.policy).toBeNull();
    expect(bad.errors).toContain('profile.brains[0].match: required');
    expect(bad.errors).toContain('profile.brains[0].billing: one of subscription|flat|metered');
    expect(bad.errors).toContain('profile.brains[0].paced_by: one of own-window|active-pool');
    expect(bad.errors).toContain('profile.heartbeat_stale_min: a positive number is required');
    expect(parseWorkerProfilePolicy('ladder: []\n').errors).toEqual(['worker-fleet profile: missing', 'profile.brains: a non-empty list is required',
      'profile.unknown_brain.billing: one of subscription|flat|metered', 'profile.unknown_brain.paced_by: one of own-window|active-pool',
      'profile.heartbeat_stale_min: a positive number is required', 'profile.assignable: a non-empty list is required']);
    const badAssign = parseWorkerProfilePolicy('profile:\n  assignable:\n    - { body: robot }\n    - { body: hand, family_prefix: "" }\n');
    expect(badAssign.errors).toContain('profile.assignable[0].body: one of hand|seat-tab|subagent|harness-child|ta|elan|mission|pod|cli|shell|browser');
    expect(badAssign.errors).toContain('profile.assignable[1].family_prefix: a non-empty string when given');
  });

  test('the live assignable rule: hands, ACP and Codex children, subagents, missions and Elans', () => {
    expect(policy.assignable).toEqual([
      { body: 'hand', familyPrefix: null, maxActive: null, kinds: null },
      { body: 'harness-child', familyPrefix: null, maxActive: null, kinds: null },
      { body: 'subagent', familyPrefix: null, maxActive: 1, kinds: null }, // 출처: #48393 one body of this kind at a time
      { body: 'mission', familyPrefix: null, maxActive: null, kinds: null },
      { body: 'elan', familyPrefix: null, maxActive: null, kinds: null },
    ]);
  });
});

/** The VM hand as vm-hand.sh opens it: `els new --host gcp3 … launch.sh` → `eln --provider auto --model claude:claude-sonnet-5-5`,
 *  seat folder …/seats/HAND-24, and bind-row-vm.ts rebinding the registry row (host gcp3 · runtime eln — no brain in the row). */
async function vmHandsThroughFederation() {
  const origin = { list: () => ({ exitCode: 0, message: JSON.stringify({ workspaces: [], panes: [
    { address: 'w042/t624/p174', tab: 't624', pane: 'p174', title: 'HAND-24', cwd: '/home/u/elanous-hq/seats/HAND-24', state: 'idle', kind: 'eln',
      model: 'claude:claude-sonnet-5-5', lastEventAtMs: NOW - 60_000, stalled: false, status: { state: 'IDLE', since: NOW - 15 * 60_000 } },
    { address: 'w042/t617/p998', tab: 't617', pane: 'p998', title: 'HAND-17', cwd: '/home/u/elanous-hq/seats/HAND-17', state: 'idle', kind: 'eln',
      model: 'agy:gemini-4-hydrogen-high', lastEventAtMs: NOW - 45 * 60_000, stalled: true, status: { state: 'IDLE', since: NOW - 45 * 60_000 } },
    { address: 'w042/t631/p3a', tab: 't631', pane: 'p3a', title: 'HAND-31', cwd: '/home/u/elanous-hq/seats/HAND-31', state: 'idle', kind: 'eln',
      model: 'grok-4.1-fast', lastEventAtMs: NOW - 30_000, stalled: false, status: { state: 'IDLE', since: NOW - 20 * 60_000 } },
    { address: 'w042/t6bad/pbad', tab: 't6bad', pane: 'pbad', title: 'x', cwd: '/home/u/x', state: 'idle', kind: 'shell',
      model: 'evil model\nINJECT', status: { state: 'IDLE', since: NOW } },
  ] }) }) } as unknown as ElsCore;
  const fed = createFederation({
    localHost: 'hq', registry: { hosts: [{ name: 'gcp3', baseUrl: 'http://100.64.0.33:8790' }], rejected: [] },
    askLocal: async () => ({ exitCode: 0, message: JSON.stringify({ workspaces: [], tabs: [], panes: [] }) }),
    fetchJson: async (host, path) => { const r = await routeElsHttp(origin, host.name, 'GET', path); return { status: r.status, body: JSON.parse(r.body) as unknown }; },
  });
  return JSON.parse((await fed.list()).message) as { panes: Record<string, unknown>[] };
}

const ladder = { hq: 'OP', parentOf: () => 'OP', depthOf: (s: string) => (s === 'OP' ? 1 : 3) };

describe('ACP VM hand → one registry row → idle → assignable (the 12-03 incident)', () => {
  test('the read window carries the observed model; free text never rides along', async () => {
    const listed = await vmHandsThroughFederation();
    const byTitle = new Map(listed.panes.map((p) => [p.title, p] as const));
    expect(byTitle.get('HAND-24')?.model).toBe('claude:claude-sonnet-5-5');
    expect(byTitle.get('HAND-24')?.host).toBe('gcp3');
    expect(byTitle.get('HAND-17')?.model).toBe('agy:gemini-4-hydrogen-high');
    expect(byTitle.get('x')?.model).toBeUndefined();
  });

  test('the hand pool row carries brain ⊕ host ⊕ heartbeat ⊕ stall; the profile says acp:claude, idle, and DSP may assign it past a full grok cap', async () => {
    const listed = await vmHandsThroughFederation();
    const pool = buildHandPool({ now: NOW, seats: new Set(['OP', 'HAND-24', 'HAND-17', 'HAND-31']), ladder, cells: [], history: [],
      panes: paneStatesOf(listed.panes) });
    const h24 = pool.find((h) => h.seat === 'HAND-24')!;
    expect(h24).toMatchObject({ state: 'idle', host: 'gcp3', model: 'claude:claude-sonnet-5-5', heartbeatAt: NOW - 60_000, stalled: false });

    const profiles = workerProfiles({ hands: pool, registry: [], policy, now: NOW });
    const p24 = profiles.find((p) => p.id === 'HAND-24')!;
    expect(p24).toMatchObject({ body: 'hand', host: 'gcp3', area: 'OP', state: 'idle', cell: null, stalled: false });
    expect(p24.brain).toEqual({ model: 'claude:claude-sonnet-5-5', family: 'acp:claude', billing: 'subscription', pacedBy: 'own-window' });
    expect(pacedByOwnWindow(p24)).toBe(true);
    // the ONE idle count: HAND-24 and HAND-31 (HAND-17 is stalled — a stall signal, not an idle hand)
    expect(idleWorkers(profiles, policy).map((p) => p.id).sort()).toEqual(['HAND-24', 'HAND-31']);

    // DSP's active-pool filter with the grok cap already full (2/2): the eln grok tab is refused, the ACP hand is not.
    // the cap already full (2/2) when the ACP hand asks — dsp cases.jsonl 12-03 02:34Z «active_pool: grok cap reached»
    const grokFull: ActivePoolPolicy = { size: 2, models: { grok: 2 }, spread: 'none', others: 'no-new-cell', // 출처: 내부 문서 `WORKER-UNIFY` §19-8
      modelSpecs: { grok: { provider: 'xai', model: 'grok-4.1-fast' } } } as unknown as ActivePoolPolicy;
    const dspHands = [
      { seat: 'HAND-90', state: 'working' as const, cell: 'C-A', runtime: 'eln', model: 'grok-4.1-fast' },
      { seat: 'HAND-91', state: 'working' as const, cell: 'C-B', runtime: 'eln', model: 'grok-4.1-fast' },
      ...profiles.filter((p) => p.body === 'hand' && p.state === 'idle').map((p) => ({
        seat: p.id, state: 'idle' as const, runtime: 'eln', ...(p.brain ? { model: p.brain.model, pacedBy: p.brain.pacedBy } : {}), ...(p.host ? { host: p.host } : {}),
        // the stale seat-model directive the incident read (grok) is overridden by the observed brain
      })),
    ];
    const filtered = filterByActivePool(dspHands, {}, grokFull);
    expect(filtered.eligible.map((h) => h.seat)).toContain('HAND-24');
    expect(filtered.excluded).toEqual([{ seat: 'HAND-31', reason: 'active_pool: grok cap reached (2/2 · total 2/2)' }]);
  });

  test('without the observed brain the same ACP hand is capped as before (the incident, kept as the control)', () => {
    const grokFull = { size: 2, models: { grok: 2 }, spread: 'none', others: 'no-new-cell', modelSpecs: { grok: { provider: 'xai', model: 'grok-4.1-fast' } } } as unknown as ActivePoolPolicy; // 출처: 내부 문서 `WORKER-UNIFY` §19-8 (대조군)
    const filtered = filterByActivePool([
      { seat: 'HAND-90', state: 'working' as const, cell: 'C-A', runtime: 'eln', model: 'grok-4.1-fast' },
      { seat: 'HAND-91', state: 'working' as const, cell: 'C-B', runtime: 'eln', model: 'grok-4.1-fast' },
      { seat: 'HAND-24', state: 'idle' as const, runtime: 'eln', model: 'grok-4.1-fast', host: 'gcp3' },
    ], {}, grokFull);
    expect(filtered.excluded).toEqual([{ seat: 'HAND-24', reason: 'active_pool: grok cap reached (2/2 · total 2/2)' }]);
  });
});

const row = (over: Partial<RegistryFacts>): RegistryFacts => ({ id: 'w', kind: 'pane-agent', host: null, owner: null, parent: null, capabilitiesJson: null,
  actualState: 'working', updatedAt: new Date(NOW - 60_000).toISOString(), ...over });

describe('every body in one list — Elan · harness child · hand tab deduped', () => {
  test('an Elan row, a child-harness row and a hand\'s own els pane row → two workers plus the hand, once', () => {
    const profiles = workerProfiles({ now: NOW, policy,
      hands: [{ seat: 'HAND-24', home: 'OP', state: 'working', cell: 'CELL-7', host: 'gcp3', model: 'claude:claude-sonnet-5-5' }],
      registry: [
        row({ id: 'elan:pr-ready-3f', kind: 'elan', owner: 'dsp', capabilitiesJson: JSON.stringify({ fleet: { driver: 'elan', ref: 'x' }, cellId: 'CELL-9' }) }),
        row({ id: 'capsule-77', kind: 'pane-agent', owner: 'HAND-24', parent: 'elan:pr-ready-3f', host: 'aws2',
          capabilitiesJson: JSON.stringify({ fleet: { driver: 'child-harness', ref: 'y' }, model: 'gpt-6.1-terra' }) }),
        row({ id: 'worker-p174', kind: 'pane-agent', owner: 'HAND-24', host: 'gcp3' }),
      ] });
    expect(profiles.map((p) => [p.id, p.body, p.state, p.cell, p.parent])).toEqual([
      ['HAND-24', 'hand', 'working', 'CELL-7', null],
      ['elan:pr-ready-3f', 'elan', 'working', 'CELL-9', null],
      ['capsule-77', 'harness-child', 'working', null, 'elan:pr-ready-3f'],
    ]);
    expect(profiles[2]!.brain?.family).toBe('codex');
    expect(profiles[2]!.host).toBe('aws2');
    expect(profileCounts(profiles, policy)).toEqual({ 'acp:claude/subscription': { idle: 0, working: 1, stalled: 0, parked: 0 },
      'unknown/unknown': { idle: 0, working: 1, stalled: 0, parked: 0 }, 'codex/subscription': { idle: 0, working: 1, stalled: 0, parked: 0 } });
  });

  test('an els pane row of a seat that is not a hand (OP) stays a seat-tab worker', () => {
    const [p] = workerProfiles({ now: NOW, policy, hands: [], registry: [row({ id: 'worker-pa49', owner: 'OP', actualState: 'idle' })] });
    expect(p).toMatchObject({ id: 'worker-pa49', body: 'seat-tab', area: 'OP', state: 'idle', stalled: false });
  });

  test('a deduped hand inherits an explicit stalled state from its pane row', () => {
    const [p] = workerProfiles({
      now: NOW,
      policy,
      // This is the legacy hand-pool shape: the pane is present, but the pool
      // did not include the origin server\'s stalled bit yet.
      hands: [{ seat: 'HAND-49', home: 'OP', state: 'working', host: 'gcp3' }],
      registry: [row({ id: 'worker-p499', owner: 'HAND-49', actualState: 'stalled' })],
    });
    expect(p).toMatchObject({ id: 'HAND-49', registryId: 'worker-p499', state: 'stalled', stalled: true, reportedState: 'stalled' });
    expect(idleWorkers([p!], policy)).toEqual([]);
  });
});

describe('the ONE stall signal — stale heartbeat signals once per episode', () => {
  test('a working seat-tab pane silent past heartbeat_stale_min does not stall unless explicitly reported stalled', () => {
    const pane = row({ id: 'worker-pa49', owner: 'OP', actualState: 'working', updatedAt: new Date(NOW - 21 * 60_000).toISOString() });
    const [working] = workerProfiles({ now: NOW, policy, hands: [], registry: [pane] });
    expect(working).toMatchObject({ body: 'seat-tab', state: 'working', stalled: false });
    const [stalled] = workerProfiles({ now: NOW, policy, hands: [], registry: [{ ...pane, actualState: 'stalled' }] });
    expect(stalled).toMatchObject({ body: 'seat-tab', state: 'stalled', stalled: true });
    const first = stallSignals([stalled], new Set());
    expect(first.signals.map((p) => p.id)).toEqual(['worker-pa49']);
    expect(stallSignals([stalled], first.seen).signals).toEqual([]);
  });
  test('a working registry row 21 min silent stalls (policy 20); a 19-min one does not; a done one never does', () => {
    const profiles = workerProfiles({ now: NOW, policy, hands: [], registry: [
      row({ id: 'capsule-A', updatedAt: new Date(NOW - 21 * 60_000).toISOString() }),
      row({ id: 'capsule-B', updatedAt: new Date(NOW - 19 * 60_000).toISOString() }),
      row({ id: 'capsule-C', actualState: 'done', updatedAt: new Date(NOW - 300 * 60_000).toISOString() }),
    ] });
    expect(profiles.map((p) => [p.id, p.state, p.stalled])).toEqual([['capsule-A', 'stalled', true], ['capsule-B', 'working', false], ['capsule-C', 'done', false]]);
  });

  test('first tick signals, the same episode is silent, a new heartbeat that goes stale again signals again', () => {
    const at = (min: number) => workerProfiles({ now: NOW, policy, hands: [], registry: [row({ id: 'capsule-A', updatedAt: new Date(NOW - min * 60_000).toISOString() })] });
    const first = stallSignals(at(25), new Set());
    expect(first.signals.map((p) => p.id)).toEqual(['capsule-A']);
    const again = stallSignals(at(25), first.seen);
    expect(again.signals).toEqual([]);
    const recovered = stallSignals(at(2), again.seen);
    expect(recovered.signals).toEqual([]);
    expect(recovered.seen.size).toBe(0);
    const newEpisode = stallSignals(at(40), recovered.seen);
    expect(newEpisode.signals.map((p) => p.id)).toEqual(['capsule-A']);
  });

  test('a hand tab stalls by the origin server\'s own decision (the pane `stalled`), once', () => {
    const profiles = workerProfiles({ now: NOW, policy, registry: [],
      hands: [{ seat: 'HAND-17', home: 'OP', state: 'idle', host: 'gcp3', model: 'agy:gemini-4-hydrogen-high', heartbeatAt: NOW - 45 * 60_000, stalled: true }] });
    expect(profiles[0]).toMatchObject({ state: 'stalled', stalled: true });
    const s1 = stallSignals(profiles, new Set());
    expect(s1.signals.map((p) => p.id)).toEqual(['HAND-17']);
    expect(stallSignals(profiles, s1.seen).signals).toEqual([]);
  });

  test('a working seat-tab past heartbeat_stale_min does not stall (FU-RECOVERY-5788C7ECD394302009A2-1329); explicit stalled still does', () => {
    const profiles = workerProfiles({ now: NOW, policy, hands: [], registry: [
      row({ id: 'worker-pdedeaf86', actualState: 'working', updatedAt: new Date(NOW - 45 * 60_000).toISOString() }),
      row({ id: 'worker-pstalled1', actualState: 'stalled', updatedAt: new Date(NOW - 60_000).toISOString() }),
    ] });
    expect(profiles.map((p) => [p.id, p.body, p.state, p.stalled])).toEqual([
      ['worker-pdedeaf86', 'seat-tab', 'working', false],
      ['worker-pstalled1', 'seat-tab', 'stalled', true],
    ]);
  });

  test('working cli, shell, and browser bodies past heartbeat_stale_min do not stall; explicit stalled still does', () => {
    const staleAt = new Date(NOW - 45 * 60_000).toISOString();
    const profiles = workerProfiles({ now: NOW, policy, hands: [], registry: [
      row({ id: 'cli-1', kind: 'cli', actualState: 'working', updatedAt: staleAt }),
      row({ id: 'shell-1', kind: 'shell', actualState: 'working', updatedAt: staleAt }),
      row({ id: 'browser-1', kind: 'browser', actualState: 'working', updatedAt: staleAt }),
      row({ id: 'cli-stalled', kind: 'cli', actualState: 'stalled', updatedAt: staleAt }),
    ] });
    expect(profiles.map((p) => [p.id, p.body, p.state, p.stalled])).toEqual([
      ['cli-1', 'cli', 'working', false],
      ['shell-1', 'shell', 'working', false],
      ['browser-1', 'browser', 'working', false],
      ['cli-stalled', 'cli', 'stalled', true],
    ]);
  });
});
