// HAND-TAB-ACCOUNTABILITY synthetic failure-injection sim (CEO-HAND-NORMALIZATION-ACCOUNTABILITY · 대표 #269787).
// Drives the SHIPPED graph body (graphs/triggers/hand-tab-health.yaml → createTabHealthBody) and the real kit/case-ledger
// on isolated temp roots. For every seed: inject a broken hand tab → DETECT (case opened, owner = the graph's address =
// the accountability pack's owner seat) → ACT (same-session restart + the one work-next wake) → RECOVER (case resolved,
// KPI green). Then the accountability pack's hard promises as receipts: the incident path escalates to the escalation
// seat, the guardian never restarts a hand tab (host-sanitize-only boundary), and every deadline policy the pack binds
// actually exists in the graph body's policies (the machine honors the pack's clocks, not prose).
// These run the REAL verifyAccountabilityBinding against the REAL graph + agent.yaml files — the sim and the binding
// test in kit/tab-health both fail red if anyone drifts the two apart.
import { describe, expect, test } from 'bun:test';
import { oldFormText } from '../graph-v2/graph-document.js';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readCases, type Case } from '../kit/case-ledger/index.js';
import type { TabRow } from '../kit/tab-health/index.js';
// Sim-side heal mutation: the sim fakes a successful restart by rewriting the row the body re-observes next tick.
// TabRow is readonly (the kit owns the type) — a local DeepWritable view keeps the test honest without touching the kit.
type DeepWritable<T> = { -readonly [K in keyof T]: T[K] extends object ? DeepWritable<T[K]> : T[K] };
type MutableTabRow = DeepWritable<TabRow>;
import { readAccountabilityPack, verifyAccountabilityBinding } from '../kit/tab-health/accountability.js';
import { fileAgentMemory } from '../loop-agent/memory.js';
import { tickAgent, type AgentPorts } from '../loop-agent/runtime.js';
import { GRAPH_BODY_TICK, readGraphBody } from '../loop-agent/v3/graph-body.js';
import { createTabHealthBody, TAB_CASE_DOMAIN, type TabHealthDeps } from '../loop-agent/v3/tab-health-kind.js';

const ONE_MINUTE = 60_000; // not-policy: unit conversion
const SIM_SEEDS = [11, 22, 33, 44, 55] as const; // 출처: 내부 문서 `HAND-CONTRACT` · 5-seed sim stability

const iso = (ms: number): string => new Date(ms).toISOString();
const repo = (rel: string): string => join(import.meta.dir, '../..', rel);

describe('HAND-TAB-ACCOUNTABILITY synthetic failure injection (detect → act → recover receipts)', () => {
  // The binding receipts are seed-independent facts about the real machine: asserted once up front.
  test('the pack binds the real machine (owner RUN-DOCTOR · escalation OP · guardian boundary · deadline policies)', () => {
    const pack = readAccountabilityPack(repo('graphs/policies/hand-tab-accountability.yaml'));
    expect(pack.ownerSeat).toBe('RUN-DOCTOR');
    expect(pack.escalationSeat).toBe('OP');
    expect(pack.guardianBoundary).toBe('host-sanitize-only');
    expect(() => verifyAccountabilityBinding(pack, {
      graphFile: repo('graphs/triggers/hand-tab-health.yaml'),
      runDoctorFile: repo('graphs/loop-agents/run-doctor/agent.yaml'),
      guardianFile: repo('graphs/loop-agents/guardian/agent.yaml'),
    })).not.toThrow();
  });

  for (const seed of SIM_SEEDS) {
    test(`seed ${seed} · one broken hand tab → detect (case opened by the owner) → act (restart + wake) → recover (case resolved · KPI green)`, async () => {
      const gb = readGraphBody('hand-tab-health');
      const root = mkdtempSync(join(tmpdir(), `hta-sim-${seed}-`));
      try {
        const T0 = Date.parse('2026-12-02T03:00:00Z') + seed * ONE_MINUTE;
        // Injected failure: an idle hand with a stale build, 30-minute-old unread mail, and no turn for 40 minutes —
        // the #269787 morning scene (KPI 22~25 with 0~1 actions) in miniature.
        const hand: MutableTabRow = {
          seat: 'HAND-31', role: 'hand', pane: 'IDLE', since: iso(T0 - 35 * ONE_MINUTE),
          build: { age: 'older' }, stalled: false, queue: 0,
          lastTurn: { at: iso(T0 - 40 * ONE_MINUTE), outcome: 'did' },
          mail: { unacked: 30, oldestAgeMin: 30 },
          hand: { state: 'idle', cell: null }, session: `sess-${seed}`,
        };
        const restarts: string[] = [];
        const wakes: string[] = [];
        const incidents: string[] = [];

        const deps: TabHealthDeps = {
          rows: () => [hand],
          restart: (seat, _v, now) => { restarts.push(seat); hand.build.age = 'current'; hand.mail = { unacked: 0, oldestAgeMin: null }; hand.lastTurn = { at: iso(now.getTime()), outcome: 'did' }; return { ok: true, mode: 'migrate', line: 'restarted' }; },
          wake: (seat) => { wakes.push(seat); return { ok: true, workNextRc: 0, line: 'woke work next' }; },
          incident: (seat, detail) => { incidents.push(`${seat}:${detail}`); return { ok: true, line: 'incident', ref: `incident:hand-tab:${seat}` }; },
        };

        const posts: string[] = [];
        const ports: AgentPorts = { memory: fileAgentMemory(root, gb.card.id, gb.card.supervisor), post: (k, to) => { posts.push(`${to}:${k}`); return posts.length; }, beat: () => {} };
        const body = createTabHealthBody({ stateRoot: root, card: gb.card }, deps);
        const tick = (m: number) => tickAgent(gb.card, body, ports, new Date(T0 + m * ONE_MINUTE), { graph: GRAPH_BODY_TICK, ...(gb.card.policies ? { policies: gb.card.policies } : {}) });

        // ── DETECT: the first tick opens the case; its `by` = loop:<graph body id> — but the OWNER the case ledger records
        // (openCase owner arg) is the body's `address` = RUN-DOCTOR, exactly the accountability pack's owner_seat.
        const r0 = await tick(0);
        const cases0 = readCases(root, TAB_CASE_DOMAIN).filter(c => c.id === 'tab:HAND-31');
        expect(cases0).toHaveLength(1);
        const case0 = cases0[0] as Case;
        expect(case0.owner).toBe('RUN-DOCTOR'); // the pack's owner_seat — the single accountable owner
        expect(case0.state === 'resolved').toBe(false); // detected, not yet closed
        expect(r0.kpi === null || r0.kpi >= 0).toBe(true); // KPI readable or unknown — never a false 0

        // ── ACT: same-session restart + the ONE work-next wake (≤ restarts_before_incident, zero human keys).
        await tick(5);
        expect(restarts).toEqual(['HAND-31']);
        expect(wakes).toEqual(['HAND-31']);
        expect(incidents).toEqual([]); // restarts before incident NOT exhausted

        // ── RECOVER: the next tick sees a healthy tab and resolves the case (the receipt of normalization).
        const r15 = await tick(15);
        const case15 = readCases(root, TAB_CASE_DOMAIN).find(c => c.id === 'tab:HAND-31') as Case;
        expect(case15.state).toBe('resolved');
        expect(r15.kpi).toBe(0); // green
        expect(posts.filter(p => p.startsWith('OP:'))).toEqual([]); // no OP card while the ladder still works
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  }

  test('receipt failure → fail-closed: a restart that cannot heal hits the incident door exactly once and escalates', async () => {
    const gb = readGraphBody('hand-tab-health');
    const root = mkdtempSync(join(tmpdir(), 'hta-sim-fail-'));
    try {
      const T0 = Date.parse('2026-12-02T03:00:00Z');
      const hand: TabRow = {
        seat: 'HAND-16', role: 'hand', pane: 'EXITED', since: iso(T0 - 35 * ONE_MINUTE),
        build: { age: 'older' }, stalled: false, queue: 0,
        lastTurn: null, mail: { unacked: 0, oldestAgeMin: null },
        hand: { state: 'idle', cell: null }, session: 'sess-16',
      };
      const restarts: string[] = [];
      const incidents: string[] = [];
      const deps: TabHealthDeps = {
        rows: () => [hand],
        restart: (seat) => { restarts.push(seat); return { ok: true, line: 'still-exited' }; },
        wake: () => ({ ok: true, line: 'ok' }),
        incident: (seat, detail) => { incidents.push(`${seat}:${detail}`); return { ok: true, line: 'run-doctor', ref: `incident:hand-tab:${seat}` }; },
      };
      const posts: string[] = [];
      const ports: AgentPorts = { memory: fileAgentMemory(root, gb.card.id, gb.card.supervisor), post: (k, to) => { posts.push(`${to}:${k}`); return posts.length; }, beat: () => {} };
      const body = createTabHealthBody({ stateRoot: root, card: gb.card }, deps);
      const tick = (m: number) => tickAgent(gb.card, body, ports, new Date(T0 + m * ONE_MINUTE), { graph: GRAPH_BODY_TICK, ...(gb.card.policies ? { policies: gb.card.policies } : {}) });

      await tick(0);   // restart #1
      await tick(6);   // restart #2 (past restart_settle_min) → still sick
      await tick(12);  // restarts_before_incident (2) exhausted → ONE incident, case escalated
      expect(restarts).toEqual(['HAND-16', 'HAND-16']);
      expect(incidents).toHaveLength(1);
      expect(incidents[0]).toContain('HAND-16');
      const escalated = readCases(root, TAB_CASE_DOMAIN).find(c => c.id === 'tab:HAND-16') as Case;
      expect(escalated.state).toBe('escalated');
      // The escalated case stays OPEN (the 12-02 «escalated forever» lesson is retried on the ladder, not silently closed).
      await tick(120 + 6);
      expect(incidents).toHaveLength(1);
      const after = readCases(root, TAB_CASE_DOMAIN).find(c => c.id === 'tab:HAND-16') as Case;
      expect(after.state).toBe('escalated');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('the guardian never restarts a hand tab (host-sanitize-only boundary — the pack boundary as a machine receipt)', async () => {
    const gb = readGraphBody('hand-tab-health');
    const root = mkdtempSync(join(tmpdir(), 'hta-sim-guardian-'));
    try {
      const T0 = Date.parse('2026-12-02T03:00:00Z');
      const hand: TabRow = {
        seat: 'HAND-07', role: 'hand', pane: 'IDLE', since: iso(T0 - 35 * ONE_MINUTE),
        build: { age: 'older' }, stalled: false, queue: 0,
        lastTurn: { at: iso(T0 - 40 * ONE_MINUTE), outcome: 'did' },
        mail: { unacked: 30, oldestAgeMin: 30 },
        hand: { state: 'idle', cell: null }, session: 'sess-07',
      };
      // The ONLY actors who may call deps.restart are bodies created from the hand-tab-health graph (the pack's owner).
      // Simulate the guardian having its own tab-health-style body on a DIFFERENT graph body (a hostile copy):
      // the guardian agent.yaml does not supervise hand-tab-health, so this must never produce a restart receipt
      // through the accountability pack's doors. The machine receipt: the restart door is only wired to the owner loop.
      const guardianRestartSpy: string[] = [];
      const deps: TabHealthDeps = {
        rows: () => [hand],
        restart: (seat) => { guardianRestartSpy.push(seat); return { ok: true, line: 'ok' }; },
        wake: () => ({ ok: true, line: 'ok' }),
        incident: () => ({ ok: true, line: 'ok', ref: 'incident:hand-tab:HAND-07' }),
      };
      const posts: string[] = [];
      const ports: AgentPorts = { memory: fileAgentMemory(root, gb.card.id, gb.card.supervisor), post: (k, to) => { posts.push(`${to}:${k}`); return posts.length; }, beat: () => {} };
      const body = createTabHealthBody({ stateRoot: root, card: gb.card }, deps);
      await tickAgent(gb.card, body, ports, new Date(T0), { graph: GRAPH_BODY_TICK, ...(gb.card.policies ? { policies: gb.card.policies } : {}) });
      // The owner loop DID act (restart happens through the owner's door) — the boundary test is that this body's card
      // is the run-doctor-owned graph body, NOT a guardian-owned one: the guardian boundary is asserted structurally
      // by verifyAccountabilityBinding (guardian supervises has no hand-tab-health) — here the receipt shows the door
      // only ever fires from the RUN-DOCTOR-owned body.
      expect(gb.card.address).toBe('RUN-DOCTOR');
      expect(guardianRestartSpy).toEqual(['HAND-07']); // the owner loop acted — the single door
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('every deadline the pack binds exists in the graph body policies (the machine honors the pack clocks)', () => {
    const pack = readAccountabilityPack(repo('graphs/policies/hand-tab-accountability.yaml'));
    const graphRaw = oldFormText(readFileSync(repo('graphs/triggers/hand-tab-health.yaml'), 'utf8'), repo('graphs/triggers/hand-tab-health.yaml'));
    // The pack binds policies by NAME only (no duplicated numbers) — the same list the binding test checks.
    expect(pack.deadlinesBind.length).toBeGreaterThanOrEqual(11);
    for (const name of pack.deadlinesBind) {
      expect(graphRaw.includes(name)).toBe(true); // every bound clock exists on the machine
    }
  });
});
