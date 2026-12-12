// ELAN-ORGANS sims (대표 12-04 00:2x «세포가 뭉쳐서 기관» · 00:4x «TA 7동사 · 스케일아웃 · 신호 체계 · 캡틴 엘란»). The organ engine on
// literal organ declarations (independent of the shipped template — rule 11), a scripted world clock and scripted facts; one
// store scene on a temp state root. Every expectation is a literal written out here.
//   ORG-SURGE           a refused-PR surge of 5 (two share a file) forms the organ · channel opens · captain = the convener ·
//                       hot-file lanes split 4 lanes over max 3 task Elans (one queued) · hands claimed · each slot walks
//                       collect → research → make → verify → remember · the captain goes down mid-run → re-elected (the repair
//                       Elan with the most headroom) · the queued lane starts when a slot frees · all done → dissolves · memory note
//   ORG-MEMBER-DOWN     a task Elan dies → the doctor reaps it · its units re-split onto a new task Elan · contract = action reap
//   ORG-DOCTOR-DOWN     the same with the doctor down → the reap is a missing-organ row with the reason (never silence)
//   ORG-HAND-CONTEST    two organs, one free hand at a time: the first takes it · the next free hand is left for the organ with
//                       the lower priority number even when the other ticks first · no hand ever has two claims
//   ORG-BUDGET-OUT      runs budget 2 for 3 units → the third waits (missing-organ «budget exhausted») · both fail → the
//                       captain's closed choice (extend-budget fenced as paid) → dissolve-keep-memory · units left in the note
//   ORG-NO-CONVENER     surge with the convener down → no formation · missing-organ «convene»
//   ORG-SOURCE-BLIND    the source unreadable → no move · typed unobservable (never a guess)
//   ORG-STORE           runOrganTick on a temp state root: memory note kept · channel removed · missing-organ rows · view
import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { shippedVerbCatalog } from '../../graph-runner/verb-catalog.js';
import { emptyBoard, liveOrganFacts, loadOrgans, withVerbCalls, organChannelPath, organTick, organViewLines, organViewRow, parseOrganSpec, readOrganMemory, readOrganState, runOrganTick,
  type HandBoard, type OrganFacts, type OrganSpec, type OrganState, type OrganTickResult } from './index.js';

const T0 = Date.parse('2026-12-04T00:30:00.000Z');
const at = (m: number): Date => new Date(T0 + m * 60_000);
const since = (m: number): string => at(m).toISOString();

const yaml = (o: { id: string; priority: number; max: number; runs: number; surge: number; hands?: boolean; doctor?: boolean }): string => `
apiVersion: elanous/elan-organ@1
id: ${o.id}
title: t
goal: g
level: shadow
priority: $policies.priority
members:
  - { role: convener, kind: resident, agent: dsp, duty: d }
${o.doctor === false ? '' : '  - { role: doctor, kind: resident, agent: run-doctor, duty: d }\n'}  - { role: repairer, kind: task, template: land-repair-task, isolation: worktree, max: $policies.max, duty: d }
${o.hands === false ? '' : '  - { role: hand, kind: hand, per_slot: $policies.one, duty: d }\n'}form: { source: land-ledger-refused, units_at_least: $policies.surge, window_min: $policies.window }
dissolve: { when_all_done: true, on_budget_exhausted: true, idle_min: $policies.idle }
budget: { elan_runs_max: $policies.runs, wall_min: $policies.wall }
members_fresh_min: $policies.fresh
captain: { order: [convener, repairer, doctor] }
verbs:
  - { verb: collect }
  - { verb: research }
  - { verb: make, variant: make-code@1 }
  - { verb: verify }
  - { verb: remember }
signals: { topics: [organ.formed, organ.split], subscribers: [convener, repairer] }
supervisor: { ref: run-doctor, arg: { max_edits: $policies.edits, allowed_kinds: [agent], authority: [repair, add-node] } }
contract:
  kpis: [{ name: organ_backlog, at_most: $policies.zero }, { name: organ_members_down, at_most: $policies.zero }]
  organs: { organ_backlog: [split, resplit, claim-hand], organ_members_down: [reap, rebind] }
policies: { priority: ${o.priority}, max: ${o.max}, runs: ${o.runs}, surge: ${o.surge}, one: 1, window: 120, idle: 60, wall: 600, fresh: 30, zero: 0, edits: 2 }
`;
const CATALOG = shippedVerbCatalog().catalog;
const spec = (o: Parameters<typeof yaml>[0]): OrganSpec => { const r = parseOrganSpec(yaml(o)); if (!r.spec) throw new Error(r.errors.join(' · ')); return withVerbCalls(r.spec, CATALOG); };
const LR = { id: 'land-repair', priority: 2, max: 3, runs: 6, surge: 3 };
const UP = { convener: 'up', doctor: 'up' } as const;
const kinds = (r: OrganTickResult): string[] => r.moves.map(m => `${m.kind}${m.slot ? `:${m.slot}` : ''}${m.hand ? `:${m.hand}` : ''}`);
const stagesFor = (...slots: string[]): Record<string, 'done'> => Object.fromEntries(slots.map(s => [s, 'done' as const]));

/** A small driver: one organ, one board, ticks in order. */
function world(s: OrganSpec) {
  let state: OrganState | null = null; let board: HandBoard = emptyBoard();
  return {
    async tick(m: number, facts: OrganFacts, deps = {}) { const r = await organTick(s, state, facts, board, at(m), deps); state = r.state; board = r.board; return r; },
    get state() { return state!; }, get board() { return board; }, set board(b: HandBoard) { board = b; },
  };
}

test('ORG-SURGE: form · channel · captain · hot-file split over 3 task Elans · 5 verbs · captain down → re-elected · queued lane · dissolve with memory', async () => {
  const w = world(spec(LR));
  const pending = [
    { id: '101', since: since(-10), files: ['src/a.ts'] }, { id: '102', since: since(-9), files: ['src/a.ts', 'src/b.ts'] },
    { id: '103', since: since(-8), files: ['src/c.ts'] }, { id: '104', since: since(-7) }, { id: '105', since: since(-6) },
  ];
  const hands = ['h1', 'h2', 'h3', 'h4'];
  const r0 = await w.tick(0, { pending, members: UP, hands });
  expect(kinds(r0)).toEqual(['convene', 'open-channel', 'elect', 'split:slot-1', 'split:slot-2', 'split:slot-3', 'claim-hand:slot-1:h1', 'claim-hand:slot-2:h2', 'claim-hand:slot-3:h3']);
  expect(r0.moves[2]!.by).toBe('convener:convener');
  expect(w.state.slots.map(s => `${s.id}=${s.units.join('+')}@${s.lane}`)).toEqual(['slot-1=101+102@hot:src/a.ts', 'slot-2=103@lane:103', 'slot-3=104@lane:104']);
  expect(w.state.units['105']!.slot).toBe(null);
  expect(w.state.channel?.name).toBe('organ.land-repair.g1');
  expect(r0.missing).toEqual([]);
  expect(r0.contract!.records.map(x => x.kind)).toEqual(['action', 'action', 'action', 'action', 'action', 'action']);
  expect(r0.contract!.defects).toBe(0);

  const r1 = await w.tick(1, { pending, members: UP, hands, stages: stagesFor('slot-1', 'slot-2', 'slot-3') });
  expect(r1.moves.map(m => m.why)).toEqual([
    'collect done via subgraph verb-watch@1 → research', 'collect done via subgraph verb-watch@1 → research', 'collect done via subgraph verb-watch@1 → research',
  ]);
  // the captain (the convening DSP) goes down mid-run → the repair Elan with the most headroom takes over
  const headroom = { 'slot-1': 0.2, 'slot-2': 0.9, 'slot-3': 0.5 };
  const r2 = await w.tick(2, { pending, members: { convener: 'down', doctor: 'up' }, headroom, hands, stages: stagesFor('slot-1', 'slot-2', 'slot-3') });
  expect(r2.moves[0]).toEqual({ kind: 'elect', by: 'repairer:slot-2', why: 'captain convener:convener down → repairer:slot-2 (order convener → repairer → doctor)', shadow: true });
  expect(r2.moves.slice(1).map(m => m.why)).toEqual([
    'research done via subgraph verb-research@1 → make', 'research done via subgraph verb-research@1 → make', 'research done via subgraph verb-research@1 → make',
  ]);
  await w.tick(3, { pending, members: { convener: 'down', doctor: 'up' }, headroom, hands, stages: stagesFor('slot-1', 'slot-2', 'slot-3') });
  await w.tick(4, { pending, members: { convener: 'down', doctor: 'up' }, headroom, hands, stages: stagesFor('slot-1', 'slot-2', 'slot-3') });
  // remember done · the source stops listing 101-104 (ready) → slots done · hands back · 105 starts on a 4th task Elan
  const r5 = await w.tick(5, { pending: [pending[4]!], members: { convener: 'down', doctor: 'up' }, headroom, hands, stages: stagesFor('slot-1', 'slot-2', 'slot-3') });
  expect(kinds(r5)).toEqual(['stage:slot-1', 'release-hand:slot-1:h1', 'stage:slot-2', 'release-hand:slot-2:h2', 'stage:slot-3', 'release-hand:slot-3:h3', 'split:slot-4', 'claim-hand:slot-4:h1']);
  expect(r5.moves[0]!.why).toBe('remember done via subgraph verb-remember@1');
  expect(r5.moves[6]!.by).toBe('repairer:slot-2');
  // slot-2 (the captain) finished → the captain is re-elected again: slot-4 is the only running repair Elan
  const r6 = await w.tick(6, { pending: [pending[4]!], members: { convener: 'down', doctor: 'up' }, hands });
  expect(kinds(r6)).toEqual(['elect']);
  expect(r6.moves[0]!.by).toBe('repairer:slot-4');
  const r7 = await w.tick(7, { pending: [], members: { convener: 'down', doctor: 'up' }, hands });
  expect(kinds(r7)).toEqual(['release-hand:slot-4:h1', 'dissolve', 'close-channel']);
  expect(r7.moves[2]!.why).toBe('organ.land-repair.g1 closed · subscriptions 2 removed');
  expect(r7.note).toEqual({
    at: '2026-12-04T00:37:00.000Z', organ: 'land-repair', generation: 1, formedAt: '2026-12-04T00:30:00.000Z', reason: 'goal met — every unit done',
    unitsDone: ['101', '102', '103', '104', '105'], unitsLeft: [], taskElans: 4, resplits: 0, handWaits: 0, reelections: 2,
    captains: ['convener:convener', 'repairer:slot-2', 'repairer:slot-4'], membersDown: ['convener'], verbsRun: { collect: 3, research: 3, make: 3, verify: 3, remember: 3 },
    signals: 34, lesson: '5 done · 0 left over 4 task Elan run(s) · 0 resplit · 2 re-election · 0 hand wait — goal met — every unit done',
  });
  expect(w.state.phase).toBe('dormant');
  expect(w.board).toEqual({ claims: {}, requests: {} });
});

test('ORG-MEMBER-DOWN: a dead task Elan is reaped by the doctor and its units re-split onto a new one', async () => {
  const w = world(spec(LR));
  const pending = [{ id: '201', since: since(-5) }, { id: '202', since: since(-5) }, { id: '203', since: since(-5) }];
  await w.tick(0, { pending, members: UP, hands: null });
  const r = await w.tick(1, { pending, members: { ...UP, 'slot-2': 'down' }, hands: null });
  expect(kinds(r)).toEqual(['reap:slot-2', 'resplit:slot-4']);
  expect(r.moves[0]!.why).toBe('slot-2 down — 1 unit(s) back to the board');
  expect(r.moves[1]!.units).toEqual(['202']);
  expect(r.contract!.records).toEqual([
    { kind: 'action', kpi: 'organ_backlog', organ: 'resplit', target: 'slot-4', via: 'acted' },
    { kind: 'action', kpi: 'organ_members_down', organ: 'reap', target: 'slot-2', via: 'acted' },
  ]);
  expect(w.state.stats.resplits).toBe(1);
});

test('ORG-HETERO-BODIES: three body kinds in one organ (the door picks by need) · one body dies · another takes over the same lease', async () => {
  const w = world(spec(LR));
  const pool = ['subagent:s1', 'child-harness:c1', 'pod:p1', 'child-harness:c2'];
  const inUse = new Set<string>(); const asked: string[] = [];
  const assign = (n: { lease: string; isolation: string; verbs: readonly string[]; exclude: readonly string[] }) => {
    asked.push(`${n.lease}/${n.isolation}/${n.verbs.length}/${n.exclude.join(',') || '-'}`);
    const b = pool.find(x => !inUse.has(x) && !n.exclude.includes(x)) ?? null; if (b) inUse.add(b); return b;
  };
  const pending = [{ id: '251', since: since(-5) }, { id: '252', since: since(-5) }, { id: '253', since: since(-5) }];
  const r0 = await w.tick(0, { pending, members: UP, hands: null }, { assign });
  expect(kinds(r0)).toEqual(['convene', 'open-channel', 'elect', 'split:slot-1', 'bind:slot-1', 'split:slot-2', 'bind:slot-2', 'split:slot-3', 'bind:slot-3']);
  expect(r0.moves.filter(m => m.kind === 'bind').map(m => m.body)).toEqual(['subagent:s1', 'child-harness:c1', 'pod:p1']);
  const r1 = await w.tick(1, { pending, members: UP, hands: null, stages: { 'slot-1': 'done', 'slot-2': 'done', 'slot-3': 'done' } }, { assign });
  expect(kinds(r1)).toEqual(['stage:slot-1', 'stage:slot-2', 'stage:slot-3']);
  const r2 = await w.tick(2, { pending, members: UP, hands: null, bodies: { 'child-harness:c1': 'down' } }, { assign });
  expect(r2.moves).toEqual([{ kind: 'rebind', by: 'convener:convener', slot: 'slot-2', body: 'child-harness:c2', units: ['252'],
    why: 'child-harness:c1 down → child-harness:c2 on the same lease slot-2 (verb research kept · no new run)', shadow: true }]);
  expect(asked).toEqual(['slot-1/worktree/5/-', 'slot-2/worktree/5/-', 'slot-3/worktree/5/-', 'slot-2/worktree/5/child-harness:c1']);
  expect(w.state.runsUsed).toBe(3);
  expect(w.state.slots.map(s => `${s.id}:${s.status}:${s.body}:v${s.verb}`)).toEqual(['slot-1:running:subagent:s1:v1', 'slot-2:running:child-harness:c2:v1', 'slot-3:running:pod:p1:v1']);
  expect(r2.contract!.records).toEqual([{ kind: 'action', kpi: 'organ_members_down', organ: 'rebind', target: 'slot-2', via: 'acted' }]);
  // no body left for the need → the Elan on that lease is down: reaped, its unit re-split (a new lease)
  const r3 = await w.tick(3, { pending, members: UP, hands: null, bodies: { 'pod:p1': 'down' } }, { assign: () => null });
  expect(kinds(r3)).toEqual(['reap:slot-3', 'resplit:slot-4']);
});

test('ORG-DOCTOR-DOWN: no doctor to reap → a missing-organ row with the reason, never silence', async () => {
  const w = world(spec(LR));
  const pending = [{ id: '301', since: since(-5) }, { id: '302', since: since(-5) }, { id: '303', since: since(-5) }];
  await w.tick(0, { pending, members: UP, hands: null });
  const r = await w.tick(1, { pending, members: { convener: 'up', doctor: 'down', 'slot-1': 'down' }, hands: null });
  expect(kinds(r)).toEqual(['resplit:slot-4']);
  expect(r.contract!.records.filter(x => x.kpi === 'organ_members_down')).toEqual([
    { kind: 'missing-organ', kpi: 'organ_members_down', organ: 'reap', why: 'organ could not act: slot-1 down and the doctor is down — the captain re-splits without a reap', source: 'contract' },
    { kind: 'missing-organ', kpi: 'organ_members_down', organ: 'rebind', why: 'organ could not act: no assignment door wired (WORKER-UNIFY-ONE-DOOR) — a dead body cannot be replaced on its lease', source: 'contract' },
  ]);
  expect(r.contract!.defects).toBe(0);
});

test('ORG-HAND-CONTEST: one board · the lower priority number gets the next free hand · never two claims on a hand', async () => {
  const lr = world(spec(LR));
  const rel = world(spec({ id: 'release', priority: 1, max: 1, runs: 2, surge: 1 }));
  const lrUnits = [{ id: '401', since: since(-5) }, { id: '402', since: since(-5) }, { id: '403', since: since(-5) }];
  const relUnits = [{ id: 'rel-0.4.4', since: since(-1) }];
  const a = await lr.tick(0, { pending: lrUnits, members: UP, hands: ['h1'] });
  expect(kinds(a).filter(k => k.startsWith('claim') || k.startsWith('hand'))).toEqual(['claim-hand:slot-1:h1', 'hand-wait:slot-2', 'hand-wait:slot-3']);
  rel.board = lr.board;
  const b = await rel.tick(0, { pending: relUnits, members: UP, hands: ['h1'] });
  expect(kinds(b).filter(k => k.startsWith('claim') || k.startsWith('hand'))).toEqual(['hand-wait:slot-1']);
  expect(b.moves.find(m => m.kind === 'hand-wait')!.why).toBe('no free hand (1 claimed)');
  // h2 frees · land-repair ticks FIRST but leaves it for release (priority 1 < 2)
  lr.board = rel.board;
  const c = await lr.tick(1, { pending: lrUnits, members: UP, hands: ['h1', 'h2'] });
  expect(kinds(c)).toEqual(['hand-wait:slot-2', 'hand-wait:slot-3']);
  expect(c.moves[0]!.why).toBe('free hand(s) h2 left for release(priority 1)');
  rel.board = lr.board;
  const d = await rel.tick(1, { pending: relUnits, members: UP, hands: ['h1', 'h2'] });
  expect(kinds(d)).toEqual(['claim-hand:slot-1:h2']);
  expect(Object.entries(rel.board.claims).map(([h, x]) => `${h}=${x.organ}/${x.slot}`)).toEqual(['h1=land-repair/slot-1', 'h2=release/slot-1']);
  expect(rel.board.requests).toEqual({ 'land-repair': { priority: 2, wants: 2, at: '2026-12-04T00:31:00.000Z' } });
});

test('ORG-BUDGET-OUT: the third unit waits on the budget (missing-organ) · both fail → the captain decides · dissolve keeps the memory', async () => {
  const w = world(spec({ id: 'land-repair', priority: 2, max: 3, runs: 2, surge: 3 }));
  const pending = [{ id: '501', since: since(-5) }, { id: '502', since: since(-5) }, { id: '503', since: since(-5) }];
  const r0 = await w.tick(0, { pending, members: UP, hands: null });
  expect(kinds(r0)).toEqual(['convene', 'open-channel', 'elect', 'split:slot-1', 'split:slot-2']);
  expect(r0.contract!.records.filter(x => x.kind === 'missing-organ')).toEqual([]);
  const r1 = await w.tick(1, { pending, members: UP, hands: null, stages: { 'slot-1': 'failed', 'slot-2': 'failed' } });
  expect(kinds(r1)).toEqual(['unit.retry-deferred:slot-1', 'stage:slot-1', 'unit.retry-deferred:slot-2', 'stage:slot-2', 'decide', 'dissolve', 'close-channel']); // ELAN-ORGAN-RUN-RESILIENCE: a failed part records its backoff first
  expect(r1.contract!.records.filter(x => x.kind === 'missing-organ')).toEqual([
    { kind: 'missing-organ', kpi: 'organ_backlog', organ: 'split', why: 'organ could not act: budget exhausted: 2/2 task Elan runs', source: 'contract' },
    { kind: 'missing-organ', kpi: 'organ_backlog', organ: 'resplit', why: 'organ could not act: budget exhausted: 2/2 task Elan runs', source: 'contract' },
    { kind: 'missing-organ', kpi: 'organ_backlog', organ: 'claim-hand', why: 'organ could not act: hand census not read this tick (slots run without a hand claim)', source: 'contract' },
  ]);
  expect(r1.decisions).toEqual([{ site: 'elan.organ.budget-out', choice: 'dissolve-keep-memory', path: 'rule-fallback', confidence: null, why: 'no decide port · rule: dissolve.on_budget_exhausted', fenced: ['extend-budget'] }]);
  expect(r1.note!.reason).toBe('budget exhausted (2/2) — 3 unit(s) left');
  expect(r1.note!.unitsLeft).toEqual(['501', '502', '503']);
});

test('ORG-WALL-OUT: live slots receive stop before the organ dissolves', async () => {
  const base = spec({ id: 'land-repair', priority: 2, max: 1, runs: 2, surge: 1 });
  const w = world({ ...base, level: 'live' });
  const pending = [{ id: '601', since: since(0) }];
  await w.tick(0, { pending, members: UP, hands: null }, { assign: async () => 'elan:test' });
  const expired = await w.tick(601, { pending, members: UP, hands: null });
  expect(kinds(expired)).toContain('stop:slot-1');
  expect(expired.state.phase).toBe('active');
  expect(expired.note).toBeNull();
  const ended = await w.tick(602, { pending, members: { ...UP, 'slot-1': 'down' }, hands: null });
  expect(kinds(ended)).toContain('dissolve');
  expect(ended.note?.reason).toBe('wall budget 600m');
});

test('ORG-BUDGET-OUT: the captain\'s choice goes through the decide port — ask-owner keeps the organ formed', async () => {
  const w = world(spec({ id: 'land-repair', priority: 2, max: 3, runs: 1, surge: 1 }));
  const pending = [{ id: '601', since: since(-5) }];
  await w.tick(0, { pending, members: UP, hands: null });
  const seen: string[] = [];
  const r = await w.tick(1, { pending, members: UP, hands: null, stages: { 'slot-1': 'failed' } }, {
    decide: async (i: { site: string; choices: Record<string, string> }) => { seen.push(Object.keys(i.choices).join(',')); return { site: i.site, choice: 'ask-owner', path: 'jev' as const, confidence: 0.8, why: 'scripted jev', fenced: ['extend-budget'] }; },
  });
  expect(seen).toEqual(['dissolve-keep-memory,ask-owner,extend-budget']);
  expect(kinds(r)).toEqual(['unit.retry-deferred:slot-1', 'stage:slot-1', 'decide']);
  expect(r.note).toBe(null);
  expect(w.state.phase).toBe('active');
});

test('ORG-NO-CONVENER: a surge with the convener down does not form · the missing organ is named', async () => {
  const w = world(spec(LR));
  const r = await w.tick(0, { pending: [{ id: '701', since: since(-1) }, { id: '702', since: since(-1) }, { id: '703', since: since(-1) }], members: { convener: 'down' }, hands: null });
  expect(r.moves).toEqual([]);
  expect(r.missing).toEqual([{ kpi: 'organ_backlog', organ: 'convene', why: 'formation rule fired (3 units) but the convener is down' }]);
  expect(r.line).toBe('dormant · formation rule fired (3 units) but the convener is down');
  const below = await world(spec(LR)).tick(0, { pending: [{ id: '704', since: since(-200) }, { id: '705', since: since(-1) }], members: UP, hands: null });
  expect(below.line).toBe('dormant · 1 unit(s) in 120m < 3');
});

test('ORG-SOURCE-BLIND: an unreadable source = no move and a typed unobservable reading', async () => {
  const w = world(spec(LR));
  await w.tick(0, { pending: [{ id: '801', since: since(-1) }, { id: '802', since: since(-1) }, { id: '803', since: since(-1) }], members: UP, hands: null });
  const r = await w.tick(1, { pending: null, members: UP, hands: null });
  expect(r.moves).toEqual([]);
  expect(r.contract!.records).toEqual([
    { kind: 'unobservable', kpi: 'organ_backlog', reason: 'source land-ledger-refused unreadable this tick' },
    { kind: 'unobservable', kpi: 'organ_members_down', reason: 'source land-ledger-refused unreadable this tick' },
  ]);
  expect(r.contract!.defects).toBe(0);
});

test('ORG-STORE: on a state root — memory note kept · channel removed at dissolution · missing-organ rows · the view', async () => {
  const root = mkdtempSync(join(tmpdir(), 'elan-organ-'));
  try {
    const s = spec(LR);
    const pending = [{ id: '901', since: since(-2) }, { id: '902', since: since(-2) }, { id: '903', since: since(-2) }];
    await runOrganTick(s, root, { pending, members: UP, hands: null }, at(0));
    expect(existsSync(organChannelPath(root, 'land-repair', 1))).toBe(true);
    expect(readFileSync(organChannelPath(root, 'land-repair', 1), 'utf8').trim().split('\n').length).toBe(6);
    await runOrganTick(s, root, { pending: [], members: UP, hands: null }, at(1));
    expect(existsSync(organChannelPath(root, 'land-repair', 1))).toBe(false);
    expect(readOrganMemory(root, 'land-repair').map(n => `${n.generation} ${n.reason} ${n.unitsDone.join(',')}`)).toEqual(['1 goal met — every unit done 901,902,903']);
    expect(existsSync(join(root, 'elan', 'missing-organs.jsonl'))).toBe(false);
    const loaded = loadOrgans(resolve(import.meta.dir, '..', '..', '..')).find(o => o.name === 'land-repair');
    const view = organViewLines(organViewRow(loaded!, readOrganState(root, 'land-repair'), readOrganMemory(root, 'land-repair')));
    expect(view[0]).toBe('land-repair  live · dormant g1');
    expect(view.at(-1)).toBe('  memory   g1 2026-12-04T00:31:00.000Z — 3 done · 0 left over 3 task Elan run(s) · 0 resplit · 0 re-election · 0 hand wait — goal met — every unit done');
    // a verb the catalog does not know → a missing-organ row (agent organ:<id>) at formation
    const odd = withVerbCalls(parseOrganSpec(yaml(LR).replace('{ verb: verify }', '{ verb: juggle }')).spec!, CATALOG);
    await runOrganTick(odd, root, { pending, members: UP, hands: null }, at(2));
    const missing = readFileSync(join(root, 'elan', 'missing-organs.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { agent: string; organ: string; why: string });
    expect(missing.map(m => `${m.agent} ${m.organ} ${m.why}`)).toEqual(['organ:land-repair verb:juggle no catalog entry for «juggle» (graphs/units/verbs/verbs.yaml) — the task Elans cannot run this step']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the shipped land-repair organ loads: members resolve to the existing Elans · every verb resolves through the verb catalog', () => {
  const all = loadOrgans(resolve(import.meta.dir, '..', '..', '..'));
  expect(all.map(o => `${o.name}:${o.errors.length}`)).toEqual(['booth-studio:0', 'desktop-debug:0', 'dev-mission:0', 'elanous-design:0', 'event-prep:0', 'fed-health-sweep:0', 'land-repair:0', 'land-stage:0', 'mk:0', 'op:0', 'tc:0', 'ux:0']);
  const o = all.find(x => x.name === 'land-repair')!;
  expect(o.members.map(m => `${m.role}=${m.ref}:${m.resolved}`)).toEqual(['convener=resident:dsp:true', 'doctor=resident:run-doctor:true', 'repairer=task:land-repair-task:true', 'hand=hand:hand:true']);
  expect(o.verbs.map(v => `${v.verb}=${v.call}`)).toEqual(['collect=verb-watch@1', 'research=verb-research@1', 'make=make-code@1', 'verify=verb-verify@1', 'remember=verb-remember@1']);
  expect(o.spec!.level).toBe('live'); // 대표 12-06 «쉐도우 모드 금지 · 바로 실전»
  expect([o.spec!.form.unitsAtLeast, o.spec!.budget.elanRunsMax, o.spec!.members.find(m => m.kind === 'task')!.max]).toEqual([3, 6, 3]);
});

test('a bare number in a knob is refused (numbers live in policies:)', () => {
  const r = parseOrganSpec(yaml(LR).replace('units_at_least: $policies.surge', 'units_at_least: 3'));
  expect(r.spec).toBe(null);
  expect(r.errors).toEqual(['form.units_at_least: must be a $policies ref (numbers live in policies:)']);
});

test('ORG-CROSS-HOST: a host outage re-elects the captain and recovers work without disturbing the other host', async () => {
  const w = world(spec({ id: 'cross-host', priority: 1, max: 2, runs: 4, surge: 2 }));
  const pending = [{ id: 'a', since: since(-1) }, { id: 'b', since: since(-1) }];
  const placement = { convener: 'host-a', doctor: 'host-b', 'body:a': 'host-a', 'body:b': 'host-b' };
  await w.tick(0, { pending, members: UP, hands: ['h1', 'h2'], hosts: { 'host-a': 'up', 'host-b': 'up' }, placement },
    { assign: (need: { lease: string }) => need.lease === 'slot-1' ? 'body:a' : 'body:b' });
  const exclusions: string[][] = [];
  const r = await w.tick(1, { pending, members: UP, hands: ['h1', 'h2'], hosts: { 'host-a': 'down', 'host-b': 'up' }, placement },
    { assign: async (need: { lease: string; exclude: readonly string[] }) => { exclusions.push([...need.exclude]); return need.lease === 'slot-1' ? 'body:a' : 'body:c'; } });
  expect(exclusions).toEqual([['body:a'], ['body:a']]);
  expect(r.state.captain).toEqual({ role: 'repairer', key: 'slot-2' });
  expect(r.state.slots.map(s => `${s.id}:${s.status}:${s.body}`)).toEqual(['slot-1:down:null', 'slot-2:running:body:b', 'slot-3:running:body:c']);
  expect(r.board.claims.h1?.slot).toBe('slot-3');
  expect(r.board.claims.h2?.slot).toBe('slot-2');
  expect(r.moves.some(m => m.kind === 'reap' && m.slot === 'slot-1')).toBe(true);
  expect(r.moves.some(m => m.kind === 'elect' && m.by === 'repairer:slot-2')).toBe(true);
});

test('a busy assignment door does not bind a wait object when replacing a dead body', async () => {
  const w = world(spec({ ...LR, surge: 1, max: 1, hands: false }));
  const pending = [{ id: 'p1', since: since(0) }];
  await w.tick(1, { pending, members: UP, hands: null }, { assign: () => 'body:a' });
  const r = await w.tick(2, { pending, members: UP, hands: null, bodies: { 'body:a': 'down' } },
    { assign: () => ({ wait: 'host busy' }) });
  expect(r.moves.some(m => m.kind === 'rebind')).toBe(false);
  expect(r.moves.some(m => m.kind === 'reap')).toBe(true);
  expect(r.state.slots.find(s => s.id === 'slot-1')?.body).toBe(null);
});

test('live facts: the land ledger lists PRs whose latest event is refused · residents by their contract file age · unknown source = a reason', async () => {
  const root = mkdtempSync(join(tmpdir(), 'elan-organ-src-'));
  try {
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    writeFileSync(join(root, 'land-graph', 'ledger.jsonl'), [
      '{"at":"2026-12-04T00:10:00.000Z","pr":11,"head":"a","event":"refused"}',
      '{"at":"2026-12-04T00:11:00.000Z","pr":12,"head":"b","event":"refused"}',
      '{"at":"2026-12-04T00:12:00.000Z","pr":12,"head":"b","event":"landed"}',
      '{"at":"2026-12-04T00:13:00.000Z","pr":13,"head":"c","event":"refused","synthetic":true}',
      'torn {',
    ].join('\n'));
    for (const a of ['dsp', 'run-doctor']) { mkdirSync(join(root, 'loop-agents', a), { recursive: true }); writeFileSync(join(root, 'loop-agents', a, 'elan-contract.json'), '{}'); }
    const old = new Date(Date.now() - 90 * 60_000); utimesSync(join(root, 'loop-agents', 'run-doctor', 'elan-contract.json'), old, old);
    const f = await liveOrganFacts(spec(LR), root, new Date());
    expect(f.pending).toEqual([{ id: '11', since: '2026-12-04T00:10:00.000Z' }]);
    expect(f.members).toEqual({ convener: 'up', doctor: 'down' });
    expect(f.hands).toBe(null);
    const other = parseOrganSpec(yaml(LR).replace('source: land-ledger-refused', 'source: nope')).spec!;
    expect((await liveOrganFacts(other, root, new Date())).unreadable).toBe('no source adapter named nope (known: land-ledger-refused, elan-escalation, land-stage, op-intake, fed-health-sweep, seat-cells:<arg>, immune:<arg>, weave:<arg>)');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
