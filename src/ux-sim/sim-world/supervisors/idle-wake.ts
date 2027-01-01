// SIM-WORLD supervisors · IDLE-WITH-WORK-WAKE-ELS (0.3.40 P0 · 11-29 07:3x: «idle-with-work» 10–15 seats for hours · four
// kind=request mails woke all four judge seats inside 3 min). The shipped graphs/triggers/idle-with-work-wake.yaml on the
// REAL trigger registry (temp sqlite · real edge dedupe · cooldown · goal check) running the REAL idle-wake node through the
// REAL OP door (opSeatWake → real shared wake ledger in the universe). Only the outside is faked: the clock, els idle panes,
// the checklist cells, the fed-KPI idle-with-work list, the registry runtime and the mail store (a recorder).
//   SEAT-IDLE-WITH-WORK-WAKE  an idle seat with READY work and an idle seat holding a cell → one OP request wake each (its cell
//                             or «eln work next») · a busy seat → none · the same idle episode for an hour → no second wake ·
//                             a person's seat → none · OP's main tab (the YAML's exclude) → none · the shipped declaration has
//                             no shadow stage: the first fire already posts (CEO 11-29 21:0x)
//   OP-ROUTES-WAKE            one request to OP («wake X · let it do cell Y») opens OP's turn (crown) · OP's door posts ONE
//                             request to X that opens X's turn (from above = order) · the idle trigger then finds X already
//                             woken by OP inside the window (no double wake) — one path from OP to the seat
//   IDLE-DEFER-CLAIM-FOR      IDLE-WITH-WORK-CLAIM-FOR ① a hand without WIP woken twice (two idle episodes · no claim) → the
//                             third time the steward's claim-for door (real claimForHand · real wake ledger) gives it the
//                             next READY cell and wakes it — no third OP wake
//   IDLE-MISSING-PARTY-RETURN ② a hand holding WIP that waits on a missing party (REL · no seat) → that cell alone goes back
//                             to the pool (no park · no hand-release ritual) and claim-for gives the next cell at once · a hand
//                             waiting on a live party with a near wake → the plain wake
//   IDLE-WAIT-PARK-REACTIVATE ③ next wake 170 min away / an ask to the steward unanswered 15 min → WAIT PARK: the cell stays the
//                             hand's (waiting-on:<party> · evidence = its ask mail) and leaves the WIP-1 count, claim-for gives
//                             one more cell · an answered ask → plain wake · 2 parks already (max_parked) → refused · the
//                             party's reply re-activates the parked cell · no ritual, no pool return
// Literal expectations (OPS-RULES 11) · placeholder seats only · LLM 0 · no ssh · no mail outside the universe.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { opSeatWake, type OpWakeIo } from '../../../loops/op-next-action-live.js';
import type { ConditionProbes } from '../../../loops/trigger-conditions.js';
import { idleWake } from '../../../loops/trigger-nodes.js';
import { nextWakeFromDir, type IdleEscalateDeps, type MailRow } from '../../../loops/idle-wake-escalate.js';
import { firstBlockReplies } from '../../../steward/space/work-next-cli.js';
import type { CellBlockRow } from '../../../steward/space/cell-block.js';
import { claimForHand } from '../../../kit/work-pull/claim-for.js';
import { claimSeatWake } from '../../../seat/wake-ledger.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, tickTriggers, type TickEvent, type TriggerTickDeps } from '../../../loops/trigger-registry.js';
import { seatMailRoute, senderAboveOnLadder } from '../../../tui/seat-mail-turn-policy.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const shipped = join('graphs', 'triggers', 'idle-with-work-wake.yaml');
const t0 = Date.parse('2026-11-29T00:00:00Z');
const minute = 60_000; // 출처: one minute in ms (scenario clock unit, not a bound)
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });

interface Posted { from: string; to: string; kind: string; body: string; refs: string[]; minute: number }

/** The shipped YAML: its registry declaration, the wake node's input, and the seats it never targets. */
function shippedGraph() {
  const decl = readTriggerDecl(shipped, repo);
  const doc = readGraphFile(join(repo, shipped)) as { entry_node: string; nodes: Array<{ node_id: string; input?: Record<string, unknown> }> };
  const nodeInput = doc.nodes.find(n => n.node_id === doc.entry_node)!.input!; // the YAML's entry node is the wake node
  const exclude = (decl.condition!.predicate as { exclude?: string[] }).exclude ?? [];
  return { decl, nodeInput, exclude };
}

/** One universe: the real registry and wake ledger plus fake, mutable outside data. */
function world(ctx: SimWorldScenarioContext, part: string) {
  const stateRoot = join(ctx.universeRoot, part, 'state'); const seatState = join(ctx.universeRoot, part, 'seat-state');
  mkdirSync(seatState, { recursive: true });
  const db = openTriggerRegistry(stateRoot);
  const g = shippedGraph();
  let clock = t0;
  const idle = new Map<string, number>(); // seat → idle-since (els panes all idle)
  const cells: Array<{ id: string; status: string; owner: string }> = [];
  const ready = new Set<string>(); // fed KPI idle-with-work
  const people = new Set<string>(); // registry runtime human
  const posted: Posted[] = []; const events: TickEvent[] = []; const runs: Array<{ minute: number; stage: string }> = [];
  const io: OpWakeIo = {
    ledgerPath: join(stateRoot, 'steward', 'wake-ledger.sqlite'),
    post: m => { posted.push({ ...m, minute: (clock - t0) / minute }); return posted.length; },
    knock: async () => ({ result: 'skipped-test-universe' }),
  };
  const probes: ConditionProbes = {
    now: () => new Date(clock), watch: async () => null, mtimeMs: () => null, readJson: () => undefined, readLines: () => [],
    cells: async () => cells, idleSeats: async () => [...idle].map(([seat, sinceMs]) => ({ seat, sinceMs })),
    idleWithWork: async () => [...ready].filter(s => idle.has(s)).map(seat => ({ seat, sinceMs: idle.get(seat)! })),
    landedCount: async () => 1, handsUpCount: async () => 0, publishedVersions: async () => [], installedVersion: async () => null,
  };
  // IDLE-WITH-WORK-CLAIM-FOR — the outside of the escalation: the cells a hand holds · missing parties · the mail log · READY
  // cells · the park rows. The rules (idle-wake-escalate.ts), the wakeup-file read, the ask rule, the park reply rule
  // (work-next-cli firstBlockReplies · resolve_on reply-to ⊕ cell-ref) and the claim-for door are the real ones.
  const held = new Map<string, string[]>(); const missing = new Map<string, string>(); const mails: MailRow[] = [];
  const readyCells: string[] = []; const parks: CellBlockRow[] = []; const returned: Array<{ minute: number; seat: string; cell: string }> = [];
  const parkOpen = (seat: string, cell: string): boolean => {
    const p = [...parks].reverse().find(r => r.cell === cell && r.by === seat);
    if (!p) return false;
    const rows = mails.map(m => ({ id: m.id, sender: m.sender, recipient: m.recipient, reply_to: m.replyTo, created_at: m.createdAt }));
    return firstBlockReplies([{ cell, block: p, board: 'OP' }], rows, ['reply-to', 'cell-ref']).get(cell) === undefined;
  };
  const activeOf = (seat: string): string[] => (held.get(seat) ?? []).filter(c => !parkOpen(seat, c));
  const escalate: IdleEscalateDeps = {
    heldWip: (seat) => activeOf(seat),
    parkedCount: (seat) => (held.get(seat) ?? []).filter(c => parkOpen(seat, c)).length,
    waitingMissing: (seat) => (missing.has(seat) ? { party: missing.get(seat)!, why: `nobody answers ${missing.get(seat)!} (address book)` } : null),
    nextWakeMs: (seat, nowMs) => nextWakeFromDir(join(seatState, seat, 'wakeups'), nowMs),
    mailRows: (seat) => mails.filter(m => m.sender === seat || m.recipient === seat),
    park: (seat, cell, on, mailId, reason, nowMs) => { parks.push({ op: 'block', at: new Date(nowMs).toISOString(), version: 'sim', cell, by: seat, on, reason, park: true, ...(mailId !== undefined ? { mailId } : {}) }); return { ok: true, line: `parked ${cell}` }; },
    giveBack: (seat, cell) => { held.set(seat, (held.get(seat) ?? []).filter(c => c !== cell)); returned.push({ minute: (clock - t0) / minute, seat, cell }); return { ok: true, line: `${cell} → pool` }; },
    claimFor: (seat, by, nowMs) => claimForHand(seat, { by, nowMs }, {
      claimWake: (i) => { const c = claimSeatWake(io.ledgerPath!, { ...i, cell: '-', atMs: i.nowMs }); return c.ok ? { ok: true } : { ok: false, line: c.line }; },
      workNext: (s) => {
        const active = activeOf(s);
        if (active.length) return { code: 4, line: `WIP 1 — continue your own cell ${active[0]}` };
        const cell = readyCells.shift();
        if (!cell) return { code: 3, line: '일감 0' };
        held.set(s, [...(held.get(s) ?? []), cell]);
        return { code: 0, cell, line: 'work next' };
      },
    }),
    postClaimed: (seat, cell, body, by) => { posted.push({ from: by, to: seat, kind: 'coord', body, refs: [`cell:${cell}`, 'idle-wake-claim'], minute: (clock - t0) / minute }); return posted.length; },
    wakeClaimed: async () => 'skipped-test-universe',
  };
  const wakeAt = (seat: string, dueMin: number) => { const d = join(seatState, seat, 'wakeups'); mkdirSync(d, { recursive: true }); writeFileSync(join(d, 'sess-1.json'), JSON.stringify([{ id: 'w1', reason: 'check', dueAt: t0 + dueMin * minute, retried: false, fireCount: 0 }])); };
  const nodeDeps = {
    probes, now: () => new Date(clock), runtimeOf: (s: string) => (people.has(s) ? 'human' : 'eln'), lastActivityMs: () => undefined,
    door: (seat: string, lines: readonly string[], opts: Parameters<typeof opSeatWake>[2]) => opSeatWake(seat, lines, opts, io), escalate,
  };
  const deps: TriggerTickDeps = {
    now: () => new Date(clock), vars: { seatState, stateRoot }, probes,
    runGraph: async (decl, input, runId) => {
      runs.push({ minute: (clock - t0) / minute, stage: input.stage });
      const out = await idleWake({ graphId: decl.graphId, runId, input, nodeInput: g.nodeInput }, nodeDeps);
      return { status: out.outcome === 'ok' ? 'done' : 'failed', runId };
    },
    postCard: async () => 'card-none', scheduleAction: async () => {},
  };
  /** Tick every 2 min (the registry tick) over [from, to]; `step(m)` changes the outside first. */
  const run = async (from: number, to: number, step: (m: number) => void = () => {}) => {
    for (let m = from; m <= to; m += 2) { step(m); clock = t0 + m * minute; events.push(...await tickTriggers(db, deps)); }
  };
  const at = (m: number) => { clock = t0 + m * minute; };
  return { db, g, io, idle, cells, ready, people, posted, events, runs, run, at, nodeDeps, stateRoot, seatState, deps, held, missing, mails, readyCells, parks, returned, activeOf, wakeAt, close: () => db.close() };
}

async function idleWithWork(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = world(ctx, 'live');
  try {
    if (w.g.decl.cutoverAfter !== 0) return fail('shipped-cutover-after', w.g.decl.cutoverAfter); // no declared shadow stage
    registerTrigger(w.db, w.g.decl, { now: new Date(t0) }); // the shipped declaration as is — no override
    const late = 2 * Math.floor(ctx.random() * 3); // the busy seat goes idle a little later per seed
    const [op] = w.g.exclude;
    w.idle.set('HAND-A', t0); w.ready.add('HAND-A');                                    // idle · READY work (fed KPI)
    w.idle.set('HAND-C', t0); w.cells.push({ id: 'CELL-1', status: 'yellow', owner: 'HAND-C' }); // idle · holds a cell
    w.ready.add('HAND-B'); w.cells.push({ id: 'CELL-2', status: 'yellow', owner: 'HAND-B' });     // busy (no idle pane)
    w.idle.set('PERSON-A', t0); w.ready.add('PERSON-A'); w.people.add('PERSON-A');      // a person's seat
    if (op) { w.idle.set(op, t0); w.ready.add(op); w.cells.push({ id: 'CELL-3', status: 'yellow', owner: op }); } // OP's main tab
    await w.run(0, 74 + late);
    const wakes = w.posted.map(p => `${p.minute}:${p.to}:${p.kind}:${p.body}`);
    ctx.recorder.event('idle-wake:seat', { wakes, runs: w.runs });
    const want = [
      '16:HAND-A:request:[OP · idle-with-work] HAND-A: idle 16 min with READY work waiting — run `eln work next` and take the top item now',
      '16:HAND-C:request:[OP · idle-with-work] HAND-C: idle 16 min while you hold CELL-1 — continue it now, or hand it back',
    ];
    if (JSON.stringify(wakes) !== JSON.stringify(want)) return fail('wakes', wakes);
    if (w.posted.some(p => p.from !== 'OP' || p.refs.join() !== 'op-idle-wake')) return fail('door', w.posted);
    // the same idle episode stays true for the rest of the hour: one live run, no second wake
    if (JSON.stringify(w.runs) !== '[{"minute":16,"stage":"live"}]') return fail('runs', w.runs);
    // a new idle episode of HAND-A (it worked, then idled at 80) → one more wake for it only
    w.idle.set('HAND-A', t0 + 80 * minute);
    await w.run(76 + late, 100 + late);
    const again = w.posted.slice(2).map(p => `${p.minute}:${p.to}`);
    if (JSON.stringify(again) !== '["96:HAND-A"]') return fail('new-episode', again); // HAND-C: same episode → not again
    return { ok: true };
  } finally { w.close(); }
}

async function opRoutesWake(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = world(ctx, 'route');
  try {
    registerTrigger(w.db, w.g.decl, { now: new Date(t0) });
    const [op] = w.g.exclude;
    if (!op) return fail('yaml-exclude', w.g.exclude);
    // a ladder: OP on top, a coordinator, the hand under it (placeholders)
    const parent: Record<string, string> = { 'COORD-A': op, 'HAND-X': 'COORD-A' };
    const depth: Record<string, number> = { [op]: 0, 'COORD-A': 1, 'HAND-X': 2 };
    const ladder = { depthOf: (s: string) => depth[s] ?? 9, parentOf: (s: string) => parent[s] ?? op };
    // ① the request reaches OP once — a crown directive opens OP's turn at once
    const toOp = seatMailRoute({ kind: 'request', crownDirective: 'CD-SIM-1', senderAbove: undefined });
    if (toOp.route !== 'turn' || toOp.reason !== 'crown') return fail('op-turn', toOp);
    // ② OP acts through its door: one request to HAND-X naming the cell
    const m = 4 + 2 * Math.floor(ctx.random() * 3);
    w.at(m);
    const r = await opSeatWake('HAND-X', ['HAND-X: crown asks — take CELL-9 now (eln work next)'], { kind: 'request', cause: 'crown:CELL-9', tag: 'OP · route', ref: 'op-route-wake', now: t0 + m * minute }, w.io);
    if (!r.posted || w.posted.length !== 1) return fail('door', { r, posted: w.posted });
    const mail = w.posted[0]!;
    const atX = seatMailRoute({ kind: mail.kind, refs: mail.refs, senderAbove: senderAboveOnLadder(ladder, mail.from, mail.to) });
    if (atX.route !== 'turn' || atX.reason !== 'order') return fail('hand-turn', atX);
    // ③ X idles before picking it up: the idle trigger fires, but X was woken by OP inside the window → no second mail
    w.idle.set('HAND-X', t0); w.ready.add('HAND-X');
    await w.run(m + 2, 30);
    if (JSON.stringify(w.runs) !== '[{"minute":16,"stage":"live"}]') return fail('trigger-runs', w.runs);
    if (w.posted.length !== 1) return fail('double-wake', w.posted.map(p => `${p.minute}:${p.to}:${p.refs.join()}`));
    const last = JSON.parse(readFileSync(join(w.stateRoot, 'loops', 'idle-wake.jsonl'), 'utf8').trim().split('\n').pop()!) as { stage: string; skipped: Array<{ seat: string; why: string }> };
    const why = `${last.stage} ${last.skipped.map(x => `${x.seat}: ${x.why}`).join()}`;
    if (!why.startsWith('live HAND-X: already woken by OP at ')) return fail('skip-reason', why);
    ctx.recorder.event('idle-wake:op-routes', { posted: w.posted, runs: w.runs });
    return { ok: true };
  } finally { w.close(); }
}


const wakeLines = (posted: readonly Posted[]) => posted.map(p => `${p.minute}:${p.from}>${p.to}:${p.kind}:${p.body.slice(0, 72)}`);

async function deferClaimFor(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = world(ctx, 'defer');
  try {
    registerTrigger(w.db, w.g.decl, { now: new Date(t0) });
    w.readyCells.push('READY-1');
    const late = 2 * Math.floor(ctx.random() * 3); // the hand's second «no» lands a little later per seed
    w.idle.set('HAND-D', t0); w.ready.add('HAND-D');
    // wake 1 at 16 → it answers (busy 20–34) and idles again → wake 2 at 50 → it answers again (busy 56–60+) → the next edge = claim-for
    await w.run(0, 120 + late, (m) => {
      if (m === 20) w.idle.delete('HAND-D');
      if (m === 34) w.idle.set('HAND-D', t0 + 34 * minute);
      if (m === 56) w.idle.delete('HAND-D');
      if (m === 60 + late) w.idle.set('HAND-D', t0 + (60 + late) * minute);
    });
    const got = wakeLines(w.posted);
    ctx.recorder.event('idle-wake:defer-claim', { got, runs: w.runs });
    const want = [
      '16:OP>HAND-D:request:[OP · idle-with-work] HAND-D: idle 16 min with READY work waiting — run ',
      '50:OP>HAND-D:request:[OP · idle-with-work] HAND-D: idle 16 min with READY work waiting — run ',
      `${76 + late}:DSP>HAND-D:coord:[DSP · 대신 잡음] HAND-D: READY-1 를 네 이름으로 잡았다(claim-for · defers: 2 wakes i`,
    ];
    if (JSON.stringify(got) !== JSON.stringify(want)) return fail('defer-claim', got);
    if (!w.posted[2]!.body.includes('defers: 2 wakes in a row without a claim (≥ 2)')) return fail('defer-why', w.posted[2]!.body);
    if (JSON.stringify(w.held.get('HAND-D')) !== '["READY-1"]') return fail('claimed-cell', w.held.get('HAND-D'));
    return { ok: true };
  } finally { w.close(); }
}

async function missingPartyReturn(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = world(ctx, 'missing');
  try {
    registerTrigger(w.db, w.g.decl, { now: new Date(t0) });
    w.readyCells.push('READY-2');
    const near = 20 + 2 * Math.floor(ctx.random() * 5); // the live-party hand's next check: 20–28 min after the edge
    for (const s of ['HAND-E', 'HAND-G']) { w.idle.set(s, t0); w.ready.add(s); }
    w.held.set('HAND-E', ['CELL-E']); w.missing.set('HAND-E', 'REL');   // waits on a party with no seat
    w.held.set('HAND-G', ['CELL-G']); w.wakeAt('HAND-G', 16 + near);     // waits on a live party, checks soon
    await w.run(0, 30);
    const got = wakeLines(w.posted);
    ctx.recorder.event('idle-wake:missing-return', { got, returned: w.returned });
    const want = [
      '16:DSP>HAND-E:coord:[DSP · 대신 잡음] HAND-E: READY-2 를 네 이름으로 잡았다(claim-for · missing-party: wa',
      '16:OP>HAND-G:request:[OP · idle-with-work] HAND-G: idle 16 min with READY work waiting — run ',
    ];
    if (JSON.stringify(got) !== JSON.stringify(want)) return fail('missing-return', got);
    if (JSON.stringify(w.returned) !== '[{"minute":16,"seat":"HAND-E","cell":"CELL-E"}]') return fail('returned', w.returned);
    if (JSON.stringify(w.held.get('HAND-E')) !== '["READY-2"]') return fail('missing-held', w.held.get('HAND-E'));
    if (w.parks.length !== 0) return fail('no-park', w.parks); // a missing party is never parked (no ritual door exists in IdleEscalateDeps)
    if (JSON.stringify(w.held.get('HAND-G')) !== '["CELL-G"]') return fail('live-party-kept', w.held.get('HAND-G'));
    return { ok: true };
  } finally { w.close(); }
}

async function waitParkReactivate(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = world(ctx, 'park');
  try {
    registerTrigger(w.db, w.g.decl, { now: new Date(t0) });
    w.readyCells.push('READY-3', 'READY-4', 'READY-5');
    const sent = Math.floor(ctx.random() * 2); // the asks leave at minute 0 or 1 (16 or 15 min before the edge)
    const answer = 40 + 2 * Math.floor(ctx.random() * 4); // the steward answers HAND-H at 40–46
    const iso = (m: number) => new Date(t0 + m * minute).toISOString();
    for (const s of ['HAND-F', 'HAND-H', 'HAND-I', 'HAND-J']) { w.idle.set(s, t0); w.ready.add(s); }
    // far wake: HAND-F checks again in 170 min and asked TC (#21) — park on TC with #21 as evidence
    w.held.set('HAND-F', ['CELL-F']); w.wakeAt('HAND-F', 186);
    w.mails.push({ id: 21, sender: 'HAND-F', recipient: 'TC', kind: 'request', createdAt: iso(sent), replyTo: null });
    // silent steward: HAND-H's conflict mail #11 to the OLD address HAND-STEWARD (the mail-door alias of DSP) unanswered ≥ 15 min —
    // it counts as an ask to DSP and the park names DSP (DSP-RENAME: no new row carries the old name)
    w.held.set('HAND-H', ['CELL-H']);
    w.mails.push({ id: 11, sender: 'HAND-H', recipient: 'HAND-STEWARD', kind: 'coord', createdAt: iso(sent), replyTo: null });
    // answered steward: the same mail with a reply → no escalation (plain wake)
    w.held.set('HAND-I', ['CELL-I']);
    w.mails.push({ id: 12, sender: 'HAND-I', recipient: 'HAND-STEWARD', kind: 'coord', createdAt: iso(sent), replyTo: null });
    w.mails.push({ id: 13, sender: 'DSP', recipient: 'HAND-I', kind: 'reply', createdAt: iso(8), replyTo: 12 });
    // park cap: HAND-J already has 2 open parks beside its active cell (max_parked 2) → refused, plain wake
    w.held.set('HAND-J', ['CELL-J1', 'CELL-J2', 'CELL-J3']); w.wakeAt('HAND-J', 186);
    for (const c of ['CELL-J1', 'CELL-J2']) w.nodeDeps.escalate.park('HAND-J', c, 'TC', 31, 'earlier park', t0);
    w.mails.push({ id: 31, sender: 'HAND-J', recipient: 'TC', kind: 'request', createdAt: iso(0), replyTo: null });
    await w.run(0, 30);
    const got = wakeLines(w.posted);
    ctx.recorder.event('idle-wake:wait-park', { got, parks: w.parks });
    const want = [
      '16:DSP>HAND-F:coord:[DSP · 대신 잡음] HAND-F: READY-3 를 네 이름으로 잡았다(claim-for · far-wake: next wa',
      '16:DSP>HAND-H:coord:[DSP · 대신 잡음] HAND-H: READY-4 를 네 이름으로 잡았다(claim-for · steward-silent: m',
      '16:OP>HAND-I:request:[OP · idle-with-work] HAND-I: idle 16 min with READY work waiting — run ',
      '16:OP>HAND-J:request:[OP · idle-with-work] HAND-J: idle 16 min with READY work waiting — run ',
    ];
    if (JSON.stringify(got) !== JSON.stringify(want)) return fail('wait-park', got);
    const newParks = w.parks.slice(2).map(p => `${p.by}:${p.cell}:${p.on}:${p.mailId ?? '-'}:${p.park}`);
    if (JSON.stringify(newParks) !== '["HAND-F:CELL-F:TC:21:true","HAND-H:CELL-H:DSP:11:true"]') return fail('parks', newParks);
    if (!w.posted[1]!.body.includes(`mail #11 to DSP unanswered ${16 - sent} min (≥ 15) · CELL-H 는 네 칸 그대로 waiting-on:DSP (#11)`)) return fail('park-why', w.posted[1]!.body);
    // the parked cell stays the hand's (no pool · no ritual); the new cell is its one active cell
    if (JSON.stringify(w.held.get('HAND-H')) !== '["CELL-H","READY-4"]' || JSON.stringify(w.activeOf('HAND-H')) !== '["READY-4"]') return fail('kept', { held: w.held.get('HAND-H'), active: w.activeOf('HAND-H') });
    if (w.returned.length !== 0) return fail('no-return', w.returned); // a park keeps the cell (and IdleEscalateDeps has no ritual door)
    if (JSON.stringify(w.activeOf('HAND-J')) !== '["CELL-J3"]' || w.readyCells.join() !== 'READY-5') return fail('cap', { active: w.activeOf('HAND-J'), ready: w.readyCells });
    // the steward answers #11 → the park closes → CELL-H is active again (beside READY-4)
    w.at(answer); w.mails.push({ id: 41, sender: 'DSP', recipient: 'HAND-H', kind: 'reply', createdAt: iso(answer), replyTo: 11 });
    if (JSON.stringify(w.activeOf('HAND-H')) !== '["CELL-H","READY-4"]') return fail('reactivate', w.activeOf('HAND-H'));
    // HAND-F's party has not answered: still parked
    if (JSON.stringify(w.activeOf('HAND-F')) !== '["READY-3"]') return fail('still-parked', w.activeOf('HAND-F'));
    return { ok: true };
  } finally { w.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'SEAT-IDLE-WITH-WORK-WAKE', title: 'shipped idle-with-work-wake.yaml: idle with READY work / a held cell → one OP request wake each · busy → none · same idle episode → no spam · person / OP main tab → none · live from the first fire (no shadow stage) · a new episode after the window → one more', run: idleWithWork },
  { id: 'OP-ROUTES-WAKE', title: 'one request to OP («wake X · do cell Y») opens OP\'s turn · OP\'s door posts one request that opens X\'s turn · the idle trigger then sees X already woken by OP (no double wake)', run: opRoutesWake },
  { id: 'IDLE-DEFER-CLAIM-FOR', title: 'a hand without WIP woken twice with no claim → the third time claim-for gives it the next READY cell (steward mail · no third OP wake)', run: deferClaimFor },
  { id: 'IDLE-MISSING-PARTY-RETURN', title: 'WIP waiting on a missing party (REL · no seat) → that cell alone back to the pool (no park · no ritual) + claim-for at once · a live party with a near wake → the plain wake, WIP kept', run: missingPartyReturn },
  { id: 'IDLE-WAIT-PARK-REACTIVATE', title: 'far wake (asked TC #21) / steward silent 15 min (#11) → wait park (the cell stays the hand\'s · waiting-on:<party> · evidence = the ask) + claim-for the next cell · answered steward → plain wake · 2 parks already → refused, plain wake · the steward\'s reply re-activates the cell · ritual 0', run: waitParkReactivate },
];
