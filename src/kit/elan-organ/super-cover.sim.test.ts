// SUPER-COORDINATOR-COVERS-SUBS — scenes replaying 12-17/12-18 live (대표 12-18 02:1x «슈퍼 조율자는 서브 조율자 일까지 커버할 책임»):
//   S1 GATE-DESK tick stall → TC relaunches its loop itself (after cover_after_min) → the case closes «by super» when it ticks again
//   S2 TRAIN-MANAGER escalated with no target (every own lever refused this hour) → TC skips the refused levers → one first-class card
//      naming what TC cannot do · no second card
//   S3 RES owes a host-heal past due → GUARDIAN pulls its own direct lever (no wait) → an unwired direct lever is skipped with the reason
//   S4 unmeasured (no tick · no flow KPI · torn ledger) → act 0 · no case
//   S5 the super-first succession (liaison up) — a relaunch RUN-DOCTOR could not do climbs to TC, never past it
//   S6 OP layer: TC itself silent → the cover runs on COS's tick (runner) → relaunch → card to OP (Director's box)
//   S7 a sub that closes its own case inside the window → «closed by sub» · the super acts 0
//   M  mutations: no cover step / a card-less order / a cover that pulls a refused lever → RED (the scenes catch them)
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import type { OwedRx } from './rx-actor.js';
import type { FlowRead, SelfLever } from './self-breach-act.js';
import { selfBreachLogPath } from './lever-pulls.js';
import { loadSuperCoverPolicy, parseSuperCoverPolicy, superCoverTick, superFirstSuccession, SUPER_COVER_POLICY_PATH, type CoverPorts, type CoverRow, type SuperCoverPolicy } from './super-cover.js';

const T0 = Date.parse('2026-12-17T12:46:00.000Z');
const at = (min: number) => new Date(T0 + min * 60_000);
const POLICY: SuperCoverPolicy = loadSuperCoverPolicy();
const root = () => mkdtempSync(join(tmpdir(), 'super-cover-'));
const rows = (r: string, sup: string): CoverRow[] => { try { return readFileSync(selfBreachLogPath(r, sup), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as CoverRow); } catch { return []; } };
const owed = (id: string, actor: string, kpi: string, due: Date, elan = 'TC'): OwedRx =>
  ({ kind: 'rx', id, elan, kpi, symptom: 's', actor, door: 'd', due: due.toISOString(), verify: `${kpi} <= 0`, succession: [], step: 0, status: 'open', at: at(0).toISOString(), organ: 'tc' }) as OwedRx;

/** A sim world: liaison up (TC → its subs · GUARDIAN → STOCK-OPS · OP → TC · GUARDIAN · COS) ⊕ mutable facts ⊕ recorded doors. */
function world(over: Partial<CoverPorts> = {}) {
  const ups: Record<string, string> = { 'TRAIN-MANAGER': 'TC', 'GATE-DESK': 'TC', 'REVIEW-LOOP': 'TC', 'JUDGE-BUTLER': 'TC', UX: 'TC', 'STOCK-OPS': 'GUARDIAN', TC: 'OP', GUARDIAN: 'OP', COS: 'OP', OP: 'CROWN' };
  const s = {
    stalled: {} as Record<string, boolean | null>, escalated: {} as Record<string, string | null>, owed: {} as Record<string, OwedRx[] | null>, delegate: [] as OwedRx[],
    flow: {} as Record<string, FlowRead | null>, refused: {} as Record<string, string | null>,
    relaunched: [] as string[], relaunchOk: true, cards: [] as Array<{ to: string; from: string; key: string; body: string }>, pulled: [] as string[], direct: [] as string[],
    cardedRows: [] as string[], decided: new Set<string>(), notes: [] as string[], noteFails: false,
  };
  const lever = (id: string, ok: boolean): SelfLever => ({ snapshot: () => ({ id }), pull: () => { s.pulled.push(id); return { ok, why: ok ? `${id} pulled` : `${id}: nothing to do` }; } });
  const ports: CoverPorts = {
    subs: sup => Object.entries(ups).filter(([, u]) => u === sup).map(([k]) => k),
    stalled: sub => (sub in s.stalled ? s.stalled[sub]! : false),
    escalatedAt: sub => { const v = s.escalated[sub]; if (v === 'TORN') throw new Error('torn'); return v ?? null; },
    owedBy: a => (a in s.owed ? s.owed[a]! : []),
    delegateRows: () => s.delegate,
    flow: sub => (sub in s.flow ? s.flow[sub]! : { kpi: 'k', dir: 'at_least', value: 1, target: 10 }),
    subLevers: sub => sub === 'TRAIN-MANAGER'
      ? [{ id: 'land-order-pin', authority: { owner: 'TRAIN-MANAGER', perHourMax: 4, undo: 'u' }, lever: lever('land-order-pin', true) },
         { id: 'land-repair-lane', authority: { owner: 'TRAIN-MANAGER', perHourMax: 10, undo: 'u' }, lever: lever('land-repair-lane', true) }]
      : [],
    subLeverHour: (sub, l) => ({ refused: s.refused[`${sub}:${l}`] ?? null, pulls: s.notes.filter(n => n === `${sub}:${l}:pulled`).length }),
    notePull: (sub, l, row) => { if (s.noteFails) throw new Error('rx-levers log read-only'); s.notes.push(`${sub}:${l}:${row.ok ? 'pulled' : 'failed'}`); },
    relaunch: sub => { s.relaunched.push(sub); return s.relaunchOk ? { ok: true, why: 'queued' } : { ok: false, why: 'not registered · retired · or already queued this minute' }; },
    direct: l => (l === 'host-tailnet-reup' ? (rx => { s.direct.push(`${l}:${rx.id}`); return { ok: true, why: 'tailscale re-up' }; }) : null),
    authority: (organ, id) => (organ === 'guardian' ? { owner: 'GUARDIAN', perHourMax: 4, undo: 'u' } : null) ?? (id ? null : null),
    card: (to, from, key, body) => { if (!s.cards.some(c => c.key === key)) s.cards.push({ to, from, key, body }); return true; },
    upOf: a => ups[a] ?? null,
    cardRow: (rx, where, c) => { s.cardedRows.push(`${where.family}:${rx.id}:${c.card}`); return true; },
    cardPending: id => !s.decided.has(id),
    ...over,
  };
  return { s, ports };
}

test('the table parses and refuses a card-less order (a cover never ends silent)', () => {
  expect(POLICY.supers.TC?.kinds).toEqual(['breach', 'stalled']);
  expect(POLICY.supers.OP?.runner).toBe('COS');
  expect(POLICY.supers.GUARDIAN?.delegated.RES?.direct).toContain('host-tailnet-reup');
  const doc = parse(readFileSync(SUPER_COVER_POLICY_PATH, 'utf8')) as { order: Record<string, string[]> };
  doc.order.stalled = ['relaunch'];
  expect(parseSuperCoverPolicy(doc).errors.join(' ')).toContain('must end with card');
});

test('S1 GATE-DESK silent → TC waits cover_after_min, relaunches itself, closes «by super» when it ticks again', () => {
  const r = root(); const w = world();
  w.s.stalled['GATE-DESK'] = true;
  let x = superCoverTick({ stateRoot: r, super: 'TC', now: at(0), ports: w.ports, policy: POLICY });
  expect(x.open).toEqual(['stalled:GATE-DESK']); expect(w.s.relaunched).toEqual([]); // the window: the sub (and its reviver) first
  x = superCoverTick({ stateRoot: r, super: 'TC', now: at(POLICY.coverAfterMin + 1), ports: w.ports, policy: POLICY });
  expect(w.s.relaunched).toEqual(['GATE-DESK']); expect(x.acted[0]).toMatchObject({ step: 'relaunch', ok: true });
  w.s.stalled['GATE-DESK'] = false;
  x = superCoverTick({ stateRoot: r, super: 'TC', now: at(POLICY.coverAfterMin + 5), ports: w.ports, policy: POLICY });
  expect(x.closed).toEqual([{ case: 'stalled:GATE-DESK', by: 'super' }]);
  expect(rows(r, 'TC').map(x => x.result)).toEqual(['cover-open', 'cover-pulled', 'cover-closed']);
  rmSync(r, { recursive: true });
});

test('S1b relaunch refused (12-17: «already queued · retired») → the card names it · one card per case', () => {
  const r = root(); const w = world(); w.s.relaunchOk = false;
  w.s.stalled['GATE-DESK'] = true;
  superCoverTick({ stateRoot: r, super: 'TC', now: at(0), ports: w.ports, policy: POLICY });
  const x = superCoverTick({ stateRoot: r, super: 'TC', now: at(POLICY.coverAfterMin + 1), ports: w.ports, policy: POLICY });
  expect(x.carded).toEqual(['stalled:GATE-DESK']);
  expect(w.s.cards[0]!.to).toBe('OP'); // liaison up of TC
  expect(w.s.cards[0]!.body).toContain('슈퍼가 할 수 없는 것: relaunch: not registered · retired');
  superCoverTick({ stateRoot: r, super: 'TC', now: at(POLICY.coverAfterMin * 3), ports: w.ports, policy: POLICY });
  expect(w.s.cards.length).toBe(1); expect(w.s.relaunched.length).toBe(1);
  rmSync(r, { recursive: true });
});

test('S2 TRAIN-MANAGER escalated (every own lever refused this hour) → TC pulls none of them → one card with the reasons', () => {
  const r = root(); const w = world();
  w.s.escalated['TRAIN-MANAGER'] = at(0).toISOString();
  w.s.owed.TC = [owed('tc:self-breach:train-manager:lands_per_hour@2026-12-17T12', 'TC', 'lands_per_hour', at(30), 'train-manager')];
  w.s.refused['TRAIN-MANAGER:land-order-pin'] = '15:42Z no lane to order'; w.s.refused['TRAIN-MANAGER:land-repair-lane'] = 'nothing for the repair lane';
  superCoverTick({ stateRoot: r, super: 'TC', now: at(0), ports: w.ports, policy: POLICY });
  const x = superCoverTick({ stateRoot: r, super: 'TC', now: at(POLICY.coverAfterMin + 1), ports: w.ports, policy: POLICY });
  expect(w.s.pulled).toEqual([]);
  expect(x.carded).toEqual(['breach:TRAIN-MANAGER']);
  expect(w.s.cards[0]!.body).toContain('land-order-pin: TRAIN-MANAGER was refused this hour');
  // OP 12-18: the card closes the owed row «carded» (no second escalation via COS) — «carded» is an open matter, not a resolution:
  // the evidence going away (the row left the owed list BY the card) keeps the case open until the card's outcome is joined
  const rid = 'tc:self-breach:train-manager:lands_per_hour@2026-12-17T12';
  expect(w.s.cardedRows).toEqual([`organ:${rid}:${w.s.cards[0]!.key}`]);
  w.s.escalated['TRAIN-MANAGER'] = null; w.s.owed.TC = [];
  const y = superCoverTick({ stateRoot: r, super: 'TC', now: at(POLICY.coverAfterMin * 4), ports: w.ports, policy: POLICY });
  expect(y.closed).toEqual([]); expect(y.open).toEqual(['breach:TRAIN-MANAGER']);
  w.s.decided.add(rid); // a person / OP decided the card (resolveCardedRx)
  const z = superCoverTick({ stateRoot: r, super: 'TC', now: at(POLICY.coverAfterMin * 4 + 1), ports: w.ports, policy: POLICY });
  expect(z.closed).toEqual([{ case: 'breach:TRAIN-MANAGER', by: 'card' }]);
  rmSync(r, { recursive: true });
});

test('S2b TRAIN-MANAGER escalated with a lever it did not try → TC pulls it under its authority (undo first) → verify window', () => {
  const r = root(); const w = world();
  w.s.escalated['TRAIN-MANAGER'] = at(0).toISOString();
  w.s.refused['TRAIN-MANAGER:land-order-pin'] = 'no lane';
  superCoverTick({ stateRoot: r, super: 'TC', now: at(0), ports: w.ports, policy: POLICY });
  superCoverTick({ stateRoot: r, super: 'TC', now: at(POLICY.coverAfterMin + 1), ports: w.ports, policy: POLICY });
  expect(w.s.pulled).toEqual(['land-repair-lane']);
  const pulled = rows(r, 'TC').find(x => x.result === 'cover-pulled')!;
  expect(pulled.undo && readFileSync(pulled.undo, 'utf8')).toContain('"for":"TRAIN-MANAGER"');
  // inside the verify window: nothing more · after it, still breached → the card (every lever tried)
  superCoverTick({ stateRoot: r, super: 'TC', now: at(POLICY.coverAfterMin + 5), ports: w.ports, policy: POLICY });
  expect(w.s.cards.length).toBe(0);
  superCoverTick({ stateRoot: r, super: 'TC', now: at(POLICY.coverAfterMin * 2 + 2), ports: w.ports, policy: POLICY });
  expect(w.s.cards.length).toBe(1);
  rmSync(r, { recursive: true });
});

test('S3 RES owes a host heal past due → GUARDIAN acts itself at once (the due was RES\'s window) · unwired lever skipped with reason', () => {
  const r = root(); const w = world();
  w.s.delegate = [owed('host-heal:msb1:delegate:2026-12-17', 'RES', 'host_health', at(-1), 'HOST-LIVENESS')];
  const x = superCoverTick({ stateRoot: r, super: 'GUARDIAN', now: at(0), ports: w.ports, policy: POLICY });
  expect(w.s.direct).toEqual(['host-tailnet-reup:host-heal:msb1:delegate:2026-12-17']);
  expect(x.acted[0]).toMatchObject({ step: 'direct', lever: 'host-tailnet-reup', ok: true });
  // the row leaves RES's owed list → closed by the super
  w.s.delegate = [];
  const y = superCoverTick({ stateRoot: r, super: 'GUARDIAN', now: at(3), ports: w.ports, policy: POLICY });
  expect(y.closed).toEqual([{ case: 'delegated:host-heal:msb1:delegate:2026-12-17', by: 'super' }]);
  // a second heal: tailnet-reup fails → route-away is not wired → the card in the same tick (a failed pull hands on at once)
  const w2 = world({ direct: l => (l === 'host-tailnet-reup' ? () => ({ ok: false, why: 'LAN path down' }) : null) });
  w2.s.delegate = [owed('host-heal:aws2:delegate:2026-12-17', 'RES', 'host_health', at(-1), 'HOST-LIVENESS')];
  const z = superCoverTick({ stateRoot: r, super: 'GUARDIAN', now: at(10), ports: w2.ports, policy: POLICY });
  superCoverTick({ stateRoot: r, super: 'GUARDIAN', now: at(10 + POLICY.coverAfterMin + 1), ports: w2.ports, policy: POLICY });
  expect(w2.s.cards.length).toBe(1);
  // r1b must 1: the carded RES row leaves RES's owed list by the card — never «cleared» without a card outcome
  w2.s.delegate = [];
  const after = superCoverTick({ stateRoot: r, super: 'GUARDIAN', now: at(10 + POLICY.coverAfterMin + 5), ports: w2.ports, policy: POLICY });
  expect(after.closed).toEqual([]); expect(after.open).toContain('delegated:host-heal:aws2:delegate:2026-12-17');
  expect(z.carded).toEqual(['delegated:host-heal:aws2:delegate:2026-12-17']);
  expect(w2.s.cards[0]!.body).toContain("host-route-away: not wired in GUARDIAN's body");
  rmSync(r, { recursive: true });
});

test('S3b a RES row not yet past due = RES\'s own window → GUARDIAN acts 0', () => {
  const r = root(); const w = world();
  w.s.delegate = [owed('host-heal:msb1:delegate:2026-12-17', 'RES', 'host_health', at(30), 'HOST-LIVENESS')];
  const x = superCoverTick({ stateRoot: r, super: 'GUARDIAN', now: at(0), ports: w.ports, policy: POLICY });
  expect(x.open).toEqual([]); expect(w.s.direct).toEqual([]);
  rmSync(r, { recursive: true });
});

test('S4 unmeasured → act 0: no tick · torn sub ledger · torn owed ledger · flow KPI unmeasured (never pulled blind)', () => {
  const r = root(); const w = world();
  w.s.stalled['GATE-DESK'] = null; w.s.escalated['TRAIN-MANAGER'] = 'TORN'; w.s.owed.TC = null;
  const x = superCoverTick({ stateRoot: r, super: 'TC', now: at(0), ports: w.ports, policy: POLICY });
  expect(x.open).toEqual([]); expect(x.unmeasured).toEqual(expect.arrayContaining(['owed:TC', 'tick:GATE-DESK', 'self-breach:TRAIN-MANAGER']));
  const w2 = world(); w2.s.escalated['TRAIN-MANAGER'] = at(0).toISOString(); w2.s.flow['TRAIN-MANAGER'] = { kpi: 'k', dir: 'at_least', value: null, target: 10 };
  superCoverTick({ stateRoot: r, super: 'TC', now: at(0), ports: w2.ports, policy: POLICY });
  superCoverTick({ stateRoot: r, super: 'TC', now: at(POLICY.coverAfterMin + 1), ports: w2.ports, policy: POLICY });
  expect(w2.s.pulled).toEqual([]);
  expect(w2.s.cards[0]!.body).toContain('flow KPI unmeasured — never pulled blind');
  // a torn super ledger = one incident · act 0
  const r2 = root(); mkdirSync(join(r2, 'elan', 'self-breach'), { recursive: true }); writeFileSync(selfBreachLogPath(r2, 'TC'), '{"at":\n');
  const t = superCoverTick({ stateRoot: r2, super: 'TC', now: at(0), ports: world().ports, policy: POLICY });
  expect(t.incident).toContain('is torn');
  rmSync(r, { recursive: true }); rmSync(r2, { recursive: true });
});

test('S5 super-first succession: a row about GATE-DESK given to RUN-DOCTOR climbs to TC first, then COS → OP', () => {
  expect(superFirstSuccession(['COS', 'OP'], 'TC', 'RUN-DOCTOR')).toEqual(['TC', 'COS', 'OP']);
  expect(superFirstSuccession(['COS', 'OP'], 'TC', 'TC')).toEqual(['COS', 'OP']);   // the super is the actor — no self-hop
  expect(superFirstSuccession(['COS', 'OP'], 'OP', 'DSP')).toEqual(['OP', 'COS']);  // DSP's super is OP
  expect(superFirstSuccession(['COS', 'OP'], null, 'X')).toEqual(['COS', 'OP']);
  // the handed-up row reaches TC's cover as breach evidence about its subject (the row names the sub)
  const r = root(); const w = world();
  w.s.owed.TC = [owed('tc:subcoord:idle:REVIEW-LOOP@2026-12-17T12:46:00.000Z', 'TC', 'subcoord_breached:REVIEW-LOOP', at(30))];
  const x = superCoverTick({ stateRoot: r, super: 'TC', now: at(0), ports: w.ports, policy: POLICY });
  expect(x.open).toEqual(['breach:REVIEW-LOOP']);
  rmSync(r, { recursive: true });
});

test('S6 OP layer (recursion): TC silent → the cover runs as OP on COS\'s tick → relaunch → card to OP (Director box)', () => {
  const r = root(); const w = world(); w.s.relaunchOk = false;
  w.s.stalled.TC = true;
  superCoverTick({ stateRoot: r, super: 'OP', now: at(0), ports: w.ports, policy: POLICY });
  const x = superCoverTick({ stateRoot: r, super: 'OP', now: at(POLICY.coverAfterMin + 1), ports: w.ports, policy: POLICY });
  expect(w.s.relaunched).toEqual(['TC']);
  expect(x.carded).toEqual(['stalled:TC']); expect(w.s.cards[0]!.to).toBe('OP');
  expect(x.open).not.toContain('stalled:COS'); // the runner never covers itself
  rmSync(r, { recursive: true });
});

test('S7 the sub closes its own case inside the window → «closed by sub» · TC acts 0', () => {
  const r = root(); const w = world();
  w.s.stalled['GATE-DESK'] = true;
  superCoverTick({ stateRoot: r, super: 'TC', now: at(0), ports: w.ports, policy: POLICY });
  w.s.stalled['GATE-DESK'] = false;
  const x = superCoverTick({ stateRoot: r, super: 'TC', now: at(5), ports: w.ports, policy: POLICY });
  expect(x.closed).toEqual([{ case: 'stalled:GATE-DESK', by: 'sub' }]); expect(w.s.relaunched).toEqual([]);
  rmSync(r, { recursive: true });
});

test('r1b must 2: a shared usage write that fails = act 0 (the lever is never pulled unseen by the shared cap)', () => {
  const r = root(); const w = world(); w.s.noteFails = true;
  w.s.escalated['TRAIN-MANAGER'] = at(0).toISOString();
  superCoverTick({ stateRoot: r, super: 'TC', now: at(0), ports: w.ports, policy: POLICY });
  superCoverTick({ stateRoot: r, super: 'TC', now: at(POLICY.coverAfterMin + 1), ports: w.ports, policy: POLICY });
  expect(w.s.pulled).toEqual([]);
  expect(rows(r, 'TC').filter(x => x.result === 'cover-failed').map(x => x.why)).toEqual([expect.stringContaining('shared usage write failed — not pulled'), expect.stringContaining('shared usage write failed — not pulled')]);
  rmSync(r, { recursive: true });
});

test('M mutation: a cover that ignores the refusal memory would pull a refused lever — the S2 world catches it', () => {
  const r = root(); const w = world({ subLeverHour: () => ({ refused: null, pulls: 0 }) }); // mutant: refusal memory dropped
  w.s.escalated['TRAIN-MANAGER'] = at(0).toISOString();
  superCoverTick({ stateRoot: r, super: 'TC', now: at(0), ports: w.ports, policy: POLICY });
  superCoverTick({ stateRoot: r, super: 'TC', now: at(POLICY.coverAfterMin + 1), ports: w.ports, policy: POLICY });
  expect(w.s.pulled).toEqual(['land-order-pin']); // RED vs S2 (pulled [] there) — the refusal port is what keeps it out
  // mutant: no cover step (a super without the table) → the S1 world relaunches nothing — RED vs S1
  const w2 = world(); w2.s.stalled['GATE-DESK'] = true;
  const none = { ...POLICY, supers: {} };
  superCoverTick({ stateRoot: r, super: 'TC', now: at(0), ports: w2.ports, policy: none });
  superCoverTick({ stateRoot: r, super: 'TC', now: at(POLICY.coverAfterMin + 1), ports: w2.ports, policy: none });
  expect(w2.s.relaunched).toEqual([]);
  rmSync(r, { recursive: true });
});
