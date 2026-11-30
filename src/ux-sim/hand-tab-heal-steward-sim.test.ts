// HAND-TAB-HEAL-STEWARD simulation universe:
// Drives the shipped graph body (`graphs/triggers/hand-tab-health.yaml`), shared kind (`tab-health-kind.ts`),
// pure planner (`kit/tab-health/index.ts`), and real `kit/case-ledger` on isolated temp roots.
// Covers the full done-when scene (10 hands · 3 missing seat-state · 3 old-build · 1 bg active) across 5 seeds
// plus all 5 specified edge cases: (a) missing seat-state, (b) 0-turn with 50 unread, (c) bg active + deadline HITL,
// (d) missing session id -> fresh session + HANDOFF.md, (e) 3 failed restarts -> stop & escalate to run-doctor.
import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readCases } from '../kit/case-ledger/index.js';
import type { TabRow } from '../kit/tab-health/index.js';
import { fileAgentMemory } from '../loop-agent/memory.js';
import { tickAgent, type AgentPorts, type TickReport } from '../loop-agent/runtime.js';
import { GRAPH_BODY_TICK, readGraphBody } from '../loop-agent/v3/graph-body.js';
import { createTabHealthBody, TAB_CASE_DOMAIN, writeTabHandoff, type TabHealthDeps } from '../loop-agent/v3/tab-health-kind.js';

const ONE_MINUTE = 60_000; // not-policy: unit conversion
// 출처: 내부 문서 `HAND-CONTRACT` · HAND-TAB-HEAL-STEWARD (5-seed sim stability)
const SIM_SEEDS = [11, 22, 33, 44, 55] as const;

const iso = (ms: number): string => new Date(ms).toISOString();

interface SimHand {
  seat: string;
  pane: string;
  seatStateExists: boolean;
  seatRegistered: boolean;
  mailWatchConnected: boolean;
  buildAge: 'current' | 'older';
  unread: number;
  oldestUnreadMin: number | null;
  lastTurnAt: number | null;
  lastTurnOutcome: string;
  activeBgTasks: number;
  bgStartedAt: number | null;
  session: string | null;
  working: boolean;
}

function makePorts(stateRoot: string, id: string, l0: string, posts: string[]): AgentPorts {
  return {
    memory: fileAgentMemory(stateRoot, id, l0),
    post: (k, to) => { posts.push(`${to}:${k}`); return posts.length; },
    beat: () => {},
  };
}

function toTabRow(h: SimHand, nowMs: number): TabRow {
  return {
    seat: h.seat,
    role: 'hand',
    pane: h.working ? 'WORKING' : h.pane,
    since: iso(nowMs - 35 * ONE_MINUTE),
    build: { age: h.buildAge },
    stalled: false,
    queue: 0,
    lastTurn: h.lastTurnAt !== null ? { at: iso(h.lastTurnAt), outcome: h.working ? 'running' : h.lastTurnOutcome } : null,
    mail: { unacked: h.unread, oldestAgeMin: h.unread > 0 ? h.oldestUnreadMin : null },
    hand: { state: h.working ? 'working' : 'idle', cell: null },
    session: h.session,
    seatStateExists: h.seatStateExists,
    seatRegistered: h.seatRegistered,
    mailWatchConnected: h.mailWatchConnected,
    activeBgTasks: h.activeBgTasks,
    bgStartedAt: h.bgStartedAt !== null ? iso(h.bgStartedAt) : null,
  };
}

describe('HAND-TAB-HEAL-STEWARD simulation universe', () => {
  test('10-hand scene (3 missing seat-state · 3 old-build · 1 bg active · 3 healthy) heals within 15m across 5 seeds with green KPI and defers bg until done', async () => {
    const gb = readGraphBody('hand-tab-health');

    for (const seed of SIM_SEEDS) {
      const root = mkdtempSync(join(tmpdir(), `tab-heal-10-${seed}-`));
      try {
        const T0 = Date.parse('2026-11-30T05:20:00Z') + seed * ONE_MINUTE;
        const hands = new Map<string, SimHand>();
        const seatId = (n: number) => `HAND-${String(n).padStart(2, '0')}`;

        // 3 healthy hands (01..03)
        for (const n of [1, 2, 3]) {
          const seat = seatId(n);
          mkdirSync(join(root, seat), { recursive: true });
          hands.set(seat, {
            seat, pane: 'IDLE', seatStateExists: true, seatRegistered: true, mailWatchConnected: true,
            buildAge: 'current', unread: 0, oldestUnreadMin: null, lastTurnAt: T0 - 2 * ONE_MINUTE, lastTurnOutcome: 'did',
            activeBgTasks: 0, bgStartedAt: null, session: `sess-${seat}`, working: false,
          });
        }
        // 3 missing seat-state tabs (04..06): no seat-state/<HAND>, blank manifest seat, old build, unread mail, 0 turns
        for (const n of [4, 5, 6]) {
          const seat = seatId(n);
          hands.set(seat, {
            seat, pane: 'IDLE', seatStateExists: false, seatRegistered: false, mailWatchConnected: false,
            buildAge: 'older', unread: 35, oldestUnreadMin: 40, lastTurnAt: null, lastTurnOutcome: 'none',
            activeBgTasks: 0, bgStartedAt: null, session: `sess-${seat}`, working: false,
          });
        }
        // 3 old-build idle hands (07..09) with unread mail
        for (const n of [7, 8, 9]) {
          const seat = seatId(n);
          mkdirSync(join(root, seat), { recursive: true });
          hands.set(seat, {
            seat, pane: 'IDLE', seatStateExists: true, seatRegistered: true, mailWatchConnected: true,
            buildAge: 'older', unread: 12, oldestUnreadMin: 18, lastTurnAt: T0 - 40 * ONE_MINUTE, lastTurnOutcome: 'did',
            activeBgTasks: 0, bgStartedAt: null, session: `sess-${seat}`, working: false,
          });
        }
        // 1 old-build hand running a background task (10)
        {
          const seat = seatId(10);
          mkdirSync(join(root, seat), { recursive: true });
          hands.set(seat, {
            seat, pane: 'IDLE', seatStateExists: true, seatRegistered: true, mailWatchConnected: true,
            buildAge: 'older', unread: 0, oldestUnreadMin: null, lastTurnAt: T0 - 10 * ONE_MINUTE, lastTurnOutcome: 'did',
            activeBgTasks: 1, bgStartedAt: T0 - 5 * ONE_MINUTE, session: `sess-${seat}`, working: false,
          });
        }

        const restarts: Array<{ atMin: number; seat: string }> = [];
        const wakes: Array<{ atMin: number; seat: string }> = [];
        const incidents: string[] = [];
        const posts: string[] = [];

        const deps: TabHealthDeps = {
          rows: now => [...hands.values()].map(h => toTabRow(h, now.getTime())),
          ensureSeatState: seat => {
            const dir = join(root, seat);
            const existed = existsSync(dir);
            mkdirSync(dir, { recursive: true });
            const h = hands.get(seat)!;
            h.seatStateExists = true;
            return { ok: true, created: !existed, line: existed ? 'exists' : 'created' };
          },
          restart: (seat, _v, now) => {
            const h = hands.get(seat)!;
            restarts.push({ atMin: Math.round((now.getTime() - T0) / ONE_MINUTE), seat });
            // Simulate same-session restart restoring manifest seat, desired build, and mail watch
            h.seatRegistered = true;
            h.mailWatchConnected = true;
            h.buildAge = 'current';
            return { ok: true, mode: h.seatStateExists ? 'migrate' : 'exit-resume', line: 'restarted' };
          },
          wake: (seat, now) => {
            const h = hands.get(seat)!;
            wakes.push({ atMin: Math.round((now.getTime() - T0) / ONE_MINUTE), seat });
            // Simulate hand waking, reading unread mail to 0, and running eln work next (rc=0)
            h.unread = 0;
            h.oldestUnreadMin = null;
            h.lastTurnAt = now.getTime();
            h.lastTurnOutcome = 'did';
            return { ok: true, workNextRc: 0, line: 'woke work next' };
          },
          incident: (seat, detail) => {
            incidents.push(`${seat}:${detail}`);
            return { ok: true, line: 'incident' };
          },
        };

        const body = createTabHealthBody({ stateRoot: root, card: gb.card }, deps);
        const tick = (offsetMin: number): Promise<TickReport> =>
          tickAgent(gb.card, body, makePorts(root, gb.card.id, gb.card.supervisor, posts), new Date(T0 + offsetMin * ONE_MINUTE), {
            graph: GRAPH_BODY_TICK,
            ...(gb.card.policies ? { policies: gb.card.policies } : {}),
          });

        // 0m, 5m, 10m, 15m ticks (standard */5 cadence)
        const r0 = await tick(0);
        const r5 = await tick(5);
        const r10 = await tick(10);
        const r15 = await tick(15);

        // Inside the 15-minute window: zero human/OP actions, all 9 non-bg hands registered + desired build + unread zero, KPI green (0)
        expect([r0.kpi, r5.kpi, r10.kpi, r15.kpi]).toEqual([0, 0, 0, 0]);
        expect(incidents).toEqual([]);
        expect(posts).toEqual([]);
        for (const n of [1, 2, 3, 4, 5, 6, 7, 8, 9]) {
          const seat = seatId(n);
          const h = hands.get(seat)!;
          expect(existsSync(join(root, seat))).toBe(true);
          expect(h.seatRegistered).toBe(true);
          expect(h.buildAge).toBe('current');
          expect(h.unread).toBe(0);
        }
        // Background hand HAND-10 was NEVER touched while bg was active
        expect(hands.get('HAND-10')!.buildAge).toBe('older');
        expect(restarts.some(x => x.seat === 'HAND-10')).toBe(false);

        // Background finishes at t=18m -> t=20m migrates HAND-10 -> t=25m wakes -> t=30m closes case
        hands.get('HAND-10')!.activeBgTasks = 0;
        hands.get('HAND-10')!.bgStartedAt = null;
        const r20 = await tick(20);
        const r25 = await tick(25);
        const r30 = await tick(30);

        expect([r20.kpi, r25.kpi, r30.kpi]).toEqual([0, 0, 0]);
        expect(hands.get('HAND-10')!.buildAge).toBe('current');
        expect(restarts.filter(x => x.seat === 'HAND-10').map(x => x.atMin)).toEqual([20]);
        expect(wakes.filter(x => x.seat === 'HAND-10').map(x => x.atMin)).toEqual([25]);
        expect(readCases(root, TAB_CASE_DOMAIN).every(c => c.state === 'resolved')).toBe(true);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  });

  test('edges (b), (c), (d), (e): 0-turn 50-unread readback drain · bg deadline HITL · missing session HANDOFF · 3x restart stop to run-doctor', async () => {
    const gb = readGraphBody('hand-tab-health');
    const root = mkdtempSync(join(tmpdir(), 'tab-heal-edges-'));
    try {
      const T0 = Date.parse('2026-11-30T06:00:00Z');
      const posts: string[] = [];

      // Edge (b): 0-turn hand with 50 unread mails drains gradually (50 -> 20 -> 0) after ONE restart + ONE wake
      {
        const edgeRoot = join(root, 'edge-b');
        mkdirSync(join(edgeRoot, 'HAND-11'), { recursive: true });
        const h: SimHand = {
          seat: 'HAND-11', pane: 'IDLE', seatStateExists: true, seatRegistered: true, mailWatchConnected: false,
          buildAge: 'older', unread: 50, oldestUnreadMin: 45, lastTurnAt: null, lastTurnOutcome: 'none',
          activeBgTasks: 0, bgStartedAt: null, session: 'sess-11', working: false,
        };
        const restarted: string[] = [];
        const woken: string[] = [];
        const body = createTabHealthBody({ stateRoot: edgeRoot, card: gb.card }, {
          rows: now => [toTabRow(h, now.getTime())],
          restart: seat => { restarted.push(seat); h.buildAge = 'current'; h.mailWatchConnected = true; return { ok: true, line: 'ok' }; },
          wake: seat => { woken.push(seat); h.unread = 20; return { ok: true, workNextRc: 0, line: 'draining' }; },
          incident: () => ({ ok: true, line: 'inc' }),
        });
        const tick = (m: number) => tickAgent(gb.card, body, makePorts(edgeRoot, gb.card.id, gb.card.supervisor, posts), new Date(T0 + m * ONE_MINUTE), { graph: GRAPH_BODY_TICK, ...(gb.card.policies ? { policies: gb.card.policies } : {}) });
        await tick(0);  // restart #1
        await tick(5);  // wake #1 (unread 50 -> 20)
        await tick(10); // readback sees 20 < 50 (draining) -> wait, NO 2nd restart
        h.unread = 0; h.oldestUnreadMin = null; h.lastTurnAt = T0 + 12 * ONE_MINUTE; h.lastTurnOutcome = 'did';
        await tick(15); // recover
        expect(restarted).toEqual(['HAND-11']);
        expect(woken).toEqual(['HAND-11']);
        expect(readCases(edgeRoot, TAB_CASE_DOMAIN)[0]!.state).toBe('resolved');
      }

      // Edge (c): bg active on old-build past tab_bg_defer_deadline_min (60m) -> HITL incident, ZERO restarts
      {
        const edgeRoot = join(root, 'edge-c');
        mkdirSync(join(edgeRoot, 'HAND-08'), { recursive: true });
        const h: SimHand = {
          seat: 'HAND-08', pane: 'IDLE', seatStateExists: true, seatRegistered: true, mailWatchConnected: true,
          buildAge: 'older', unread: 0, oldestUnreadMin: null, lastTurnAt: T0 - 70 * ONE_MINUTE, lastTurnOutcome: 'did',
          activeBgTasks: 1, bgStartedAt: T0 - 65 * ONE_MINUTE, session: 'sess-08', working: false,
        };
        const restarted: string[] = [];
        const incidents: string[] = [];
        const body = createTabHealthBody({ stateRoot: edgeRoot, card: gb.card }, {
          rows: now => [toTabRow(h, now.getTime())],
          restart: seat => { restarted.push(seat); return { ok: true, line: 'ok' }; },
          wake: () => ({ ok: true, line: 'ok' }),
          incident: (seat, detail) => { incidents.push(`${seat}:${detail}`); return { ok: true, line: 'hitl', ref: 'incident:hitl' }; },
        });
        await tickAgent(gb.card, body, makePorts(edgeRoot, gb.card.id, gb.card.supervisor, posts), new Date(T0), { graph: GRAPH_BODY_TICK, ...(gb.card.policies ? { policies: gb.card.policies } : {}) });
        expect(restarted).toEqual([]);
        expect(incidents.length).toBe(1);
        expect(incidents[0]).toContain('HITL');
      }

      // Edge (d): missing session id -> writeTabHandoff creates HANDOFF.md and reopens fresh session
      {
        const edgeRoot = join(root, 'edge-d');
        const h: SimHand = {
          seat: 'HAND-14', pane: 'EXITED', seatStateExists: false, seatRegistered: false, mailWatchConnected: false,
          buildAge: 'older', unread: 0, oldestUnreadMin: null, lastTurnAt: null, lastTurnOutcome: 'none',
          activeBgTasks: 0, bgStartedAt: null, session: null, working: false,
        };
        let handoffPath = '';
        const body = createTabHealthBody({ stateRoot: edgeRoot, card: gb.card }, {
          rows: now => [toTabRow(h, now.getTime())],
          restart: (seat, v, now) => {
            if (!v.session) handoffPath = writeTabHandoff(edgeRoot, seat, v, now);
            h.pane = 'IDLE'; h.seatStateExists = true; h.seatRegistered = true; h.mailWatchConnected = true; h.buildAge = 'current'; h.session = 'fresh-14';
            return { ok: true, mode: 'fresh-handoff', line: 'fresh+handoff' };
          },
          wake: () => ({ ok: true, line: 'ok' }),
          incident: () => ({ ok: true, line: 'inc' }),
        });
        const tick = (m: number) => tickAgent(gb.card, body, makePorts(edgeRoot, gb.card.id, gb.card.supervisor, posts), new Date(T0 + m * ONE_MINUTE), { graph: GRAPH_BODY_TICK, ...(gb.card.policies ? { policies: gb.card.policies } : {}) });
        await tick(0);
        await tick(5);
        await tick(10);
        expect(handoffPath).toBe(join(edgeRoot, 'HAND-14', 'HANDOFF.md'));
        expect(existsSync(handoffPath)).toBe(true);
        expect(readFileSync(handoffPath, 'utf8')).toContain('eln work next');
        expect(readCases(edgeRoot, TAB_CASE_DOMAIN)[0]!.state).toBe('resolved');
      }

      // Edge (e): repeated restart failure stops at 3x (policy override) and escalates to run-doctor with 0 fourth restart
      {
        const edgeRoot = join(root, 'edge-e');
        mkdirSync(join(edgeRoot, 'HAND-16'), { recursive: true });
        const h: SimHand = {
          seat: 'HAND-16', pane: 'EXITED', seatStateExists: true, seatRegistered: true, mailWatchConnected: true,
          buildAge: 'older', unread: 0, oldestUnreadMin: null, lastTurnAt: null, lastTurnOutcome: 'none',
          activeBgTasks: 0, bgStartedAt: null, session: 'sess-16', working: false,
        };
        const restarted: string[] = [];
        const incidents: string[] = [];
        const threeStopPolicies = { ...(gb.card.policies ?? {}), tab_restarts_before_incident: 3 };
        const body = createTabHealthBody({ stateRoot: edgeRoot, card: gb.card }, {
          rows: now => [toTabRow(h, now.getTime())],
          restart: seat => { restarted.push(seat); return { ok: true, line: 'still-exited' }; },
          wake: () => ({ ok: true, line: 'ok' }),
          incident: (seat, detail) => { incidents.push(`${seat}:${detail}`); return { ok: true, line: 'run-doctor', ref: 'incident:hand-tab:HAND-16' }; },
        });
        for (const m of [0, 6, 12, 18, 24]) {
          await tickAgent(gb.card, body, makePorts(edgeRoot, gb.card.id, gb.card.supervisor, posts), new Date(T0 + m * ONE_MINUTE), { graph: GRAPH_BODY_TICK, policies: threeStopPolicies });
        }
        expect(restarted).toEqual(['HAND-16', 'HAND-16', 'HAND-16']);
        expect(incidents.length).toBe(1);
        expect(incidents[0]).toContain('run-doctor');
        expect(readCases(edgeRoot, TAB_CASE_DOMAIN)[0]!.state).toBe('escalated');
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
