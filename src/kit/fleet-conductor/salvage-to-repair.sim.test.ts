// FLEET-SALVAGE-TO-REPAIR (12-06 23:2x 대표 «공급도 무한하게 해 주세요 — 플릿 연합 구현»). The 3 h implement funnel (11:13–14:13Z ·
// 78 capsule runs · 5 PRs shipped): 8 runs salvaged their work to a draft PR that was then carded to a person (17 such cards open, none
// continued) · 5 repair goals on spot capsules all ended «the PR could not be read» (a preemptible capsule has no GitHub door) · 19 runs
// ended `aborted` with the child's own «needs-decompose» verdict and were retried with the same text. Focused tests against the
// shipped policy with the live summaries as literals.
import { describe, expect, test } from 'bun:test';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hostBatchCapacity, loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, nodeRoute, readLedger, type ConductorPorts, type GoalRow } from './graph-nodes.js';
import { conductorTestDir } from './conductor-test-dir.js';
import { classifyEnvelope } from './index.js';

const policy = loadFleetConductorPolicy();
const NOW = new Date('2026-12-06T14:30:00.000Z');
const row = (id: string, over: Partial<GoalRow>): GoalRow => ({
  id, version: '0.4.7', kind: 'implement', world: 'ops', priority: 'P0', title: `${id} title`, done: `${id} done`, route: 'goal', why: 'w',
  status: 'verified', attempts: 0, at: '2026-12-06T10:00:00.000Z', triedHosts: [], ...over,
});
const events = (dir: string) => readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(x => JSON.parse(x) as Record<string, unknown>);
const SALVAGED = 'incomplete blocked · terminal merge-conflict (failed) · salvaged to https://github.com/joosung80/elanous-agent/pull/43132 (draft · capsule/6c1d2e3f-4a5) — continue there';

describe('FLEET-SALVAGE-TO-REPAIR · classes', () => {
  test('the live summaries: a salvaged draft names its PR · the child\'s needs-decompose verdict is a card · plain aborted still retries', () => {
    expect(classifyEnvelope(SALVAGED, policy)).toEqual({ cls: 'salvaged-draft', action: 'repair', organ: null, pr: 43132 });
    expect(classifyEnvelope('incomplete blocked · terminal aborted (failed) · turns 1 · last reply: CHILD_RESULT FLEET-BATCH-659-RECLAIM pr=none needs-decompose 안전한 회수를 위한 펜싱 설계 필요', policy))
      .toEqual({ cls: 'child-needs-decompose', action: 'human', organ: null });
    expect(classifyEnvelope('incomplete blocked · terminal aborted (failed) · turns 1 · **needs-decompose:** 단일 영역 변경만으로는 17개 행을 충족할 수 없습니다', policy).cls).toBe('child-needs-decompose');
    expect(classifyEnvelope('incomplete blocked · terminal aborted (failed) · turns 1 · session run-1 · last reply: graph aborted', policy))
      .toEqual({ cls: 'aborted', action: 'retry', organ: null });
  });
});

describe('FLEET-SALVAGE-TO-REPAIR · autopsy and route', () => {
  test('autopsy: a salvaged draft becomes LAND-REPAIR-<pr> (routed) and the goal ends naming it · a second salvage of the same PR adds nothing', () => {
    const dir = conductorTestDir('fc-salvage-');
    try {
      const goals = {
        'REVIEW-WAIVER-BUDGET': row('REVIEW-WAIVER-BUDGET', { status: 'autopsy', host: 'mbp', summary: SALVAGED }),
        'OTHER-CELL': row('OTHER-CELL', { status: 'autopsy', host: 'mbp', summary: SALVAGED }),
      };
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
      const out = nodeAutopsy({ now: NOW, dir, runId: 'r1', policy, ports: {} as ConductorPorts });
      expect(out.decided).toEqual({ 'REVIEW-WAIVER-BUDGET': 'salvaged-draft→repair #43132', 'OTHER-CELL': 'salvaged-draft→repair #43132' });
      const l = readLedger({ dir });
      expect(l.goals['REVIEW-WAIVER-BUDGET']).toMatchObject({ status: 'failed', cls: 'salvaged-draft', pr: 43132, why: 'salvaged-draft → LAND-REPAIR-43132' });
      expect(l.goals['LAND-REPAIR-43132']).toMatchObject({
        kind: 'land-repair', route: 'goal', status: 'routed', attempts: 0, version: '0.4.7', priority: 'P0', world: 'ops',
        title: 'salvaged-draft #43132 of REVIEW-WAIVER-BUDGET — REVIEW-WAIVER-BUDGET title',
        done: '#43132 passes the light pregate at its head and leaves draft · REVIEW-WAIVER-BUDGET done-when: REVIEW-WAIVER-BUDGET done',
      });
      expect(events(dir).map(e => [e.cell, e.repair, e.fresh])).toEqual([['REVIEW-WAIVER-BUDGET', 'LAND-REPAIR-43132', true], ['OTHER-CELL', 'LAND-REPAIR-43132', false]]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test('route: the cards already open for salvaged drafts become their repair goals (the write node picks them up)', () => {
    const dir = conductorTestDir('fc-salvage-recard-');
    try {
      const goals = {
        'DESKTOP-SHELL-1': row('DESKTOP-SHELL-1', { status: 'carded', cls: 'salvaged-draft', why: 'salvaged-draft',
          summary: 'incomplete blocked · terminal gate-failed (failed) · salvaged to https://github.com/joosung80/elanous-agent/pull/43151 (draft · capsule/2f3e4d5c-6b7) — continue there' }),
        'KEEP-CARD': row('KEEP-CARD', { status: 'carded', cls: 'gate-failed', why: 'gate-failed', summary: 'incomplete blocked · terminal gate-failed (failed) · turns 3' }),
      };
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
      const out = nodeRoute({ now: NOW, dir, runId: 'r1', policy, ports: {} as ConductorPorts });
      expect(out.outcome).toBe('goals');
      const l = readLedger({ dir });
      expect([l.goals['DESKTOP-SHELL-1']!.status, l.goals['LAND-REPAIR-43151']!.status, l.goals['KEEP-CARD']!.status]).toEqual(['failed', 'routed', 'carded']);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('FLEET-SALVAGE-TO-REPAIR · place', () => {
  test('a preemptible host takes only cell goals · the repairs wait for a hand host with a GitHub door', () => {
    const dir = conductorTestDir('fc-salvage-place-');
    try {
      const goals = {
        'LAND-REPAIR-43132': row('LAND-REPAIR-43132', { kind: 'land-repair', goal: 'repair goal', at: '2026-12-06T09:00:00.000Z' }),
        'CELL-A': row('CELL-A', { goal: 'cell goal' }),
      };
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
      const launches: Array<{ host: string; ids: string[] }> = [];
      const ports = {
        hosts: () => ['spot-aws-1'],
        batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 60000, cpus: 8, load1: 7 }),
        preemptible: (h: string) => h.startsWith('spot-'),
        accountPin: () => ({ account: null, why: 'sim' }),
        launch: (host: string, _b: string, g: Array<{ id: string }>) => { launches.push({ host, ids: g.map(x => x.id) }); return { ok: true, detail: 'launched' }; },
      } as unknown as ConductorPorts;
      expect(hostBatchCapacity({ now: NOW, dir, runId: 'r1', policy, ports }, 'spot-aws-1')).toMatchObject({ slots: 1, limitedBy: 'cpu' });
      expect(nodePlace({ now: NOW, dir, runId: 'r1', policy, ports }).outcome).toBe('placed');
      expect(launches).toEqual([{ host: 'spot-aws-1', ids: ['CELL-A'] }]);
      expect(readLedger({ dir }).goals['LAND-REPAIR-43132']!.status).toBe('verified');
      // only repairs left → the spot host is skipped (nothing placed), never handed a repair
      expect(nodePlace({ now: NOW, dir, runId: 'r2', policy, ports: { ...ports, hosts: () => ['spot-aws-2'] } as ConductorPorts }).outcome).toBe('refused');
      expect(launches).toHaveLength(1);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('FLEET-DECOMPOSE-FLEET-FAILURES', () => {
  const TIMEOUT = 'over 90 min · incomplete blocked · stopped: goal timeout: over 90 min · CAPSULE_KEPT capsule-66570b23-19a branch=capsule/66570b23-19a';
  test('autopsy: a spent goal-timeout gets one split placement (not a card) · the next spent one is a card · the batch carries the fleet attempts', () => {
    const dir = conductorTestDir('fc-split-');
    try {
      // 출처: 내부 문서 `WORKER-CONTRACT` · attempts = placement.retry_max (3) → retries spent
      const goals = { 'KD-CHAT-ENTRY-EVENT-PREP': row('KD-CHAT-ENTRY-EVENT-PREP', { status: 'autopsy', attempts: 3, goal: 'g', summary: TIMEOUT }) };
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
      expect(nodeAutopsy({ now: NOW, dir, runId: 'r1', policy, ports: {} as ConductorPorts }).decided).toEqual({ 'KD-CHAT-ENTRY-EVENT-PREP': 'goal-timeout→split' });
      expect(readLedger({ dir }).goals['KD-CHAT-ENTRY-EVENT-PREP']).toMatchObject({ status: 'verified', splitTried: NOW.toISOString() });
      const launched: Array<Record<string, unknown>> = [];
      const ports = { hosts: () => ['msb1'], accountPin: () => ({ account: null, why: 'sim' }),
        launch: (_h: string, _b: string, g: Array<Record<string, unknown>>) => { launched.push(...g); return { ok: true, detail: 'launched' }; } } as unknown as ConductorPorts;
      nodePlace({ now: NOW, dir, runId: 'r2', policy, ports });
      expect(launched.map(g => [g.id, g.pastFailures])).toEqual([['KD-CHAT-ENTRY-EVENT-PREP', 3]]);
      const l = readLedger({ dir }); l.goals['KD-CHAT-ENTRY-EVENT-PREP']!.status = 'autopsy';
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify(l));
      expect(nodeAutopsy({ now: NOW, dir, runId: 'r3', policy, ports: {} as ConductorPorts }).decided).toEqual({ 'KD-CHAT-ENTRY-EVENT-PREP': 'goal-timeout→card' });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test('route: the spent cards already open get their one split placement · a repair never splits · hq-unknown is a host fact', () => {
    const dir = conductorTestDir('fc-split-recard-');
    try {
      const goals = {
        'CELL-SPENT': row('CELL-SPENT', { status: 'carded', attempts: 3, goal: 'g', cls: 'goal-timeout', why: 'goal-timeout · retries spent', summary: TIMEOUT }),
        'LAND-REPAIR-41102': row('LAND-REPAIR-41102', { kind: 'land-repair', status: 'carded', attempts: 3, goal: 'g', cls: 'no-commit', why: 'no-commit · retries spent', summary: 'incomplete blocked · repair: no commit reached x (run: terminal worktree-completed (done))' }),
      };
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
      expect(nodeRoute({ now: NOW, dir, runId: 'r1', policy, ports: {} as ConductorPorts }).recarded).toEqual(['CELL-SPENT']);
      const l = readLedger({ dir });
      expect([l.goals['CELL-SPENT']!.status, l.goals['LAND-REPAIR-41102']!.status]).toEqual(['verified', 'carded']);
      expect(policy.infraFailure.patterns.some(p => p.test('· RECEIPT-DELTA-CARRY-1: 본부는 unknown gen unknown — 원장 쓰기는 지금 본부로'))).toBe(true);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('FLEET-YIELD-KPI', () => {
  test('the funnel over the window: runs harvested → PRs queued · top drops of the goals those batches ran · no run = unmeasured', async () => {
    const { fleetYield } = await import('./index.js');
    const at = (min: number) => new Date(NOW.getTime() - min * 60_000).toISOString();
    const y = fleetYield({
      events: [{ ts: at(20), kind: 'batch-harvested', batch: 'b1', envelopes: 6 }, { ts: at(400), kind: 'batch-harvested', batch: 'old', envelopes: 6 }],
      batches: { b1: { goals: ['A', 'B', 'C', 'D'] }, old: { goals: ['E'] } },
      goals: { A: { pr: 1 }, B: { cls: 'aborted' }, C: { cls: 'aborted' }, D: { cls: 'goal-timeout' }, E: { cls: 'x' } },
      pregates: [{ at: at(10) }, { at: at(100) }, { at: at(500) }],
    }, policy, NOW);
    expect(y.kpi).toEqual({ goals_to_pr_ratio: 0.333, prs_short: 1, runs: 6, prs: 2, abort_reasons_by_body: {}, abort_batches_measured: 0 });
    expect(y.top_drops).toEqual([{ cls: 'aborted', n: 2 }, { cls: 'goal-timeout', n: 1 }]);
    expect(fleetYield({ events: [], batches: {}, goals: {}, pregates: [] }, policy, NOW).kpi.goals_to_pr_ratio).toBeNull();
  });
});

describe('FLEET-BATCH-LIVENESS', () => {
  test('a host that does not answer unreachable_ticks harvests in a row loses its batch once its old body must have stopped (goals placed again, no attempt) · an answer resets the count', () => {
    const dir = conductorTestDir('fc-live-');
    try {
      const goals = { G1: row('G1', { status: 'placed', batch: 'b-silent', host: 'spot-j', attempts: 1 }), G2: row('G2', { status: 'placed', batch: 'b-ok', host: 'msb1' }) };
      const batches = {
        'b-silent': { id: 'b-silent', host: 'spot-j', goals: ['G1'], at: NOW.toISOString(), state: 'placed', account: null },
        'b-ok': { id: 'b-ok', host: 'msb1', goals: ['G2'], at: NOW.toISOString(), state: 'placed', account: null },
      };
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches, pregates: {} }));
      let okAnswers: Array<string | null | { unreachable: string }> = [{ unreachable: 'ssh: timeout' }, null];
      const ports = { hosts: () => ['spot-j', 'msb1'],
        readBatch: (h: string) => (h === 'spot-j' ? { unreachable: 'ssh: connect to host spot-j port 22: Operation timed out' } : okAnswers.shift() ?? null) } as unknown as ConductorPorts;
      nodeHarvest({ now: NOW, dir, runId: 'r1', policy, ports });
      let l = readLedger({ dir });
      expect([l.batches['b-silent']!.state, l.batches['b-silent']!.silentTicks, l.batches['b-ok']!.silentTicks]).toEqual(['placed', 1, 1]);
      for (let i = 1; i < policy.placement.unreachableTicks; i++) nodeHarvest({ now: new Date(+NOW + (policy.placement.bodyLease.oldBuildMin + i) * 60_000), dir, runId: `r${i + 1}`, policy, ports });
      l = readLedger({ dir });
      expect(l.batches['b-silent']!.state).toBe('lost');
      expect(l.goals.G1).toMatchObject({ status: 'verified', attempts: 1, cls: 'infra', infraRequeues: 1 });
      expect([l.batches['b-ok']!.state, l.batches['b-ok']!.silentTicks]).toEqual(['placed', undefined]);   // answered «running» → reset
      okAnswers = [];
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('FLEET-DECOMPOSE-FLEET-FAILURES · split now', () => {
  test('the child\'s needs-decompose verdict → the split placement at once, carrying ≥ retry_max fleet failures to the host', () => {
    const dir = conductorTestDir('fc-split-now-');
    try {
      const goals = { 'FLEET-BATCH-659-RECLAIM': row('FLEET-BATCH-659-RECLAIM', { status: 'autopsy', attempts: 1, goal: 'g',
        summary: 'incomplete blocked · terminal aborted (failed) · CHILD_RESULT FLEET-BATCH-659-RECLAIM pr=none needs-decompose fencing design' }) };
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
      expect(nodeAutopsy({ now: NOW, dir, runId: 'r1', policy, ports: {} as ConductorPorts }).decided).toEqual({ 'FLEET-BATCH-659-RECLAIM': 'child-needs-decompose→split' });
      const launched: Array<Record<string, unknown>> = [];
      const ports = { hosts: () => ['hand-a'], accountPin: () => ({ account: null, why: 'sim' }),
        launch: (_h: string, _b: string, g: Array<Record<string, unknown>>) => { launched.push(...g); return { ok: true, detail: 'launched' }; } } as unknown as ConductorPorts;
      nodePlace({ now: NOW, dir, runId: 'r2', policy, ports });
      expect(launched.map(g => g.pastFailures)).toEqual([policy.placement.retryMax]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
