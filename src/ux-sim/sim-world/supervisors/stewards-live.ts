// SIM-WORLD supervisors · STEWARDS-LIVE (대표 11-29 21:0x «우편 집사 포함 세 가지 장치를 빠르게 정착 · 쉐도우 하지 말고 충분한
// 시뮬 월드 테스트 통과 뒤 바로 실전» · 21:5x «그림자는 만들지 마세요»). steward:hq ⊕ steward:<scope> (TC · UX · JUD) run LIVE on the
// REAL node runner (src/steward/space/tick.ts r0 → x) over a seeded world, every pair through the REAL claim-for door
// (kit/work-pull/claim-for claimForHand: the REAL shared wake ledger seat/wake-ledger claimSeatWake on a scene sqlite file →
// the REAL `eln work next` steward/space/work-next workNext with the REAL own-PR WIP reader kit/work-pull/seat-wip), every
// exception card through the REAL kit/incident raise. Per seed (ctx.seed … ctx.seed+4), 6 ticks (10 min apart · 1 h):
//   W1 hands 14 idle · ready cells 30 · scopes 3 → steward:hq pairs across scopes (≥ 1 pair lent from one scope to another)
//   W2 WIP 1 — no hand ever holds two active cells · W3 one cell, one hand — no cell is claimed twice
//   W4 the author of an open PR («작성: HAND-03» naming a board cell) is given no cell (the door's exit 4)
//   W5 dsp claims a hand between R0 and R1 (the same door, by DSP) → steward:hq does not pair it again
//      (the shared wake ledger refuses: one supervisor per hand per window) — the hand holds exactly one cell
//   W6 judge wait — GREEN same-head receipt, no verdict 30 min+ → steward:JUD gives the PRs to idle judge hands (R3) · a PASS
//      on the current head is handed to the poller (R4 row) · no maker cell ever goes to a judge hand
//   W7 exceptions to the decision's owner — a door that throws for one hand → one HQ incident owned by DSP (DECISION-TIERS ·
//      대표 12-02: claim-for-failed = hand-assign → DSP in graphs/policies/decision-routing.yaml) · a sub-scope's incident notice
//      goes to the coordinator of the scope that raised it
//   W8 OP wakes ≤ 20 in the hour (every mail addressed to OP: digests · exception incidents · pool line · degrade alert)
//   W9 a steward restart mid-hour (a run that did r0 → r1 and died before x) — the next run keeps W2/W3 and sends no
//      degrade alert for a single failed tick
// Two engines: legacy = the node list in order · graph = graphs/steward/space.yaml walked by its own entry_node and edges.
// Expected values are literals or counted from how the world was built (rule 11 · never from product constants).
import { readFileSync } from 'node:fs';
import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { join } from 'node:path';
import { loadIncidentPolicy, raise, readIncidents, resolve as resolveIncident, type IncidentIo } from '../../../kit/incident/index.js';
import { claimForHand } from '../../../kit/work-pull/claim-for.js';
import { loadPullPolicy, recentDeclaredPr } from '../../../kit/work-pull/index.js';
import { liveWriterPolicy, ownPrCells } from '../../../kit/work-pull/seat-wip.js';
import { buildFederationLadder } from '../../../msg/hand-raise-ladder.js';
import { claimSeatWake } from '../../../seat/wake-ledger.js';
import type { SnapshotSources } from '../../../steward/space/sources.js';
import { runStewardSpaceNode, STEWARD_SPACE_NODES, type StewardEffects, type StewardSpaceNode, type TickDeps } from '../../../steward/space/tick.js';
import { workNext, type BoardCell, type WorkNextDeps } from '../../../steward/space/work-next.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const T0 = Date.parse('2026-11-29T12:00:00.000Z');
const MIN = 60_000;
const V = '9.9.9';
const iso = (ms: number): string => new Date(ms).toISOString();
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const pad = (n: number): string => String(n).padStart(2, '0');
const HANDS = Array.from({ length: 14 }, (_, i) => `HAND-${pad(i + 1)}`);
const HOME: Record<string, string> = Object.fromEntries(HANDS.map((h, i) => [h, i < 6 ? 'TC' : i < 10 ? 'UX' : 'OP']));
const JUDGES = ['JUD-1', 'JUD-2'];
const PR_AUTHOR = 'HAND-03';
const RACED = 'HAND-08';   // dsp claims it between R0 and R1
const BROKEN = 'HAND-14';  // the door throws for it once
const CONFIG = { scopes: { OP: { mode: 'live' as const }, TC: { mode: 'live' as const }, UX: { mode: 'live' as const }, JUD: { mode: 'live' as const } } };

interface Item { id: string; title: string; status: string; owner?: string; priority: string; updatedAt: string; dispatchKind: string; doneCriterion: string; evidence: string }
interface Mail { to: string; body: string; from: string }

function world(seed: number, root: string) {
  const r = rng(seed);
  // 30 ready cells: 3 held by TC · 22 by UX (coordinator-held = that scope's board) · 5 unowned (HQ backlog) — TC's 6 and HQ's 4
  // hands outnumber their own boards, so staffing them needs cross-scope pairs.
  const board: Item[] = Array.from({ length: 30 }, (_, i) => ({
    id: `SW-${pad(i)}`, title: `steward world cell ${i}`, status: 'yellow', ...(i < 3 ? { owner: 'TC' } : i < 25 ? { owner: 'UX' } : {}),
    priority: r() < 0.4 ? 'P0' : 'P1', updatedAt: iso(T0 - (180 + Math.floor(r() * 600)) * MIN), dispatchKind: 'code', doneCriterion: 'scene', evidence: '' }));
  const idleMin: Record<string, number> = Object.fromEntries(HANDS.map((h) => [h, 3 + Math.floor(r() * 40)]));
  const prCell = board[Math.floor(r() * 3)]!.id; // a TC cell the PR author writes
  const prs = [
    { number: 41000, headRefOid: 'a'.repeat(40), headRefName: 'hand-03/own', title: `feat: ${prCell}`, body: `칸: ${prCell}\n작성: ${PR_AUTHOR}\n`, isDraft: false, updatedAt: iso(T0 - 5 * MIN) },
    ...[1, 2, 3].map((k) => ({ number: 41000 + k, headRefOid: String(k).repeat(40), headRefName: `jud-wait/${k}`, title: `fix: wait ${k}`, body: '', isDraft: false, updatedAt: iso(T0 - 90 * MIN) })),
    { number: 41004, headRefOid: '4'.repeat(40), headRefName: 'jud-pass/4', title: 'fix: passed', body: '', isDraft: false, updatedAt: iso(T0 - 90 * MIN) },
  ];
  const ladder = buildFederationLadder({ hq: 'OP', spaces: [
    { coordinator: 'TC', seats: HANDS.filter((h) => HOME[h] === 'TC') }, { coordinator: 'UX', seats: HANDS.filter((h) => HOME[h] === 'UX') },
    { coordinator: 'JUD', seats: JUDGES }, { coordinator: 'OP', seats: HANDS.filter((h) => HOME[h] === 'OP') }] });
  const w = { seed, board, prs, prCell, now: T0, idleMin, ladder, mails: [] as Mail[], throwFor: new Set<string>([BROKEN]), wakeDb: join(root, 'wakes.sqlite') };
  const owner = (c: Item): string => (c.owner ?? '').split('/')[0]!.toUpperCase();
  const sources = (): SnapshotSources => ({
    panes: () => ({ panes: [
      ...['OP', 'TC', 'UX', 'JUD'].map((seat) => ({ seat, activityState: 'working', lastEventAtMs: w.now })),
      ...JUDGES.map((seat) => ({ seat, activityState: 'idle', lastEventAtMs: w.now - 40 * MIN })),
      ...HANDS.map((seat) => ({ seat, activityState: 'idle', lastEventAtMs: w.now - w.idleMin[seat]! * MIN })),
    ] }),
    checklist: () => ({ version: V, items: w.board.map((i) => ({ ...i })) }),
    prs: () => w.prs, merged: () => [],
    receipts: () => [1, 2, 3, 4].map((k) => ({ pr: 41000 + k, head12: String(k).repeat(12), host: 'sim-host', status: 'LIGHT_PASS_NOT_FULL_GATE', atMs: T0 - 60 * MIN })),
    verdicts: () => [{ pr: 41004, head12: '4'.repeat(12), kind: 'jud' as const, verdict: 'PASS', atMs: T0 - 50 * MIN }],
    util: () => ({ hosts: [], ageMs: null }), ladder: () => ladder, openHands: () => [],
  });
  const writer = liveWriterPolicy();
  const pull = loadPullPolicy();
  const doorDeps = (seat: string): WorkNextDeps => ({
    now: () => w.now, version: V, cells: () => w.board as unknown as readonly BoardCell[],
    scopeOf: (s) => (ladder.parentOf(s) || s).toUpperCase(), isCoordinator: (s) => ['OP', 'TC', 'UX', 'JUD'].includes(s.toUpperCase()),
    isJudge: (s) => s.toUpperCase().startsWith('JUD'), lastActiveMs: () => undefined,
    // The same PR protection `eln work next` reads live (work-next-cli prProtected): a cell an open PR declares is not offered.
    policy: () => pull, prProtected: (cell) => recentDeclaredPr(cell.id, w.prs, w.now, pull),
    ownPrCells: () => ownPrCells(seat, w.prs.map((p) => ({ number: p.number, title: p.title, branch: p.headRefName, body: p.body })), w.board, writer),
    swap: (id, input) => { const c = w.board.find((x) => x.id === id); if (!c) return { outcome: 'missing' }; if ((c.owner ?? null) !== input.expectedOwner) return { outcome: 'lost' }; c.owner = input.to; c.updatedAt = iso(w.now); return { outcome: 'swapped' }; },
  });
  const door = (seat: string, by: string) => claimForHand(seat, { by, nowMs: w.now }, {
    claimWake: ({ seat: s, by: b, nowMs }) => { const c = claimSeatWake(w.wakeDb, { seat: s, by: b, cell: '-', atMs: nowMs }); return c.ok ? { ok: true } : { ok: false, line: c.line }; },
    workNext: (s) => {
      if (w.throwFor.delete(s)) throw new Error('board unreadable (scene fault)');
      const res = workNext(s, doorDeps(s));
      return res.code === 0 ? { code: 0, cell: res.cell.id, line: res.line, ...(res.lentTo ? { lentTo: res.lentTo } : {}) } : { code: res.code, line: res.line };
    },
  });
  const policy = loadIncidentPolicy().policy;
  const io: IncidentIo | null = policy ? { stateRoot: root, policy, notify: (n) => { w.mails.push({ to: n.to, body: n.body, from: 'incident' }); } } : null;
  const effects: StewardEffects = {
    mail: (m) => { w.mails.push({ to: m.to, body: m.body, from: 'steward' }); },
    // `eln seat assign` as the world sees it: WIP 1 at the door · an owner wake leaves the owner.
    assignCell: ({ cellId, seat, why }) => {
      const c = w.board.find((x) => x.id === cellId);
      if (!c) return { ok: false, error: 'unknown-cell:x' };
      if (why.startsWith('wake:')) return { ok: true, via: 'sim' };
      if (w.board.some((x) => x.status === 'yellow' && x.id !== cellId && owner(x) === seat)) return { ok: false, error: 'wip1:holds-another' };
      c.owner = seat; c.updatedAt = iso(w.now); return { ok: true, via: 'sim' };
    },
    claimFor: ({ seat, by }) => { const res = door(seat, by); if (res.ok) w.mails.push({ to: seat, body: `claimed ${res.cell}`, from: by }); return res; },
    claimWake: ({ seat, cell, by }) => { const c = claimSeatWake(w.wakeDb, { seat, by, cell, atMs: w.now }); return c.ok ? { ok: true } : { ok: false, line: c.line }; },
    raiseException: ({ scope, to, hq, title, body, keys, runId }) => {
      if (!io) return { ok: false, line: 'incident policy unreadable' };
      const key = `steward-x:${scope}:${keys.length}:${keys[0]?.slice(0, 40) ?? ''}`;
      const res = raise(io, { key, owner: to, coordinator: hq, by: `steward:${scope}`, detail: title, refs: [`run:${runId}`], why: body.slice(0, 80) }, new Date(w.now));
      return res.outcome === 'refused' ? { ok: false, line: res.error ?? 'refused' } : { ok: true, line: res.outcome, key };
    },
    settleExceptions: ({ incidents, open }) => {
      if (!io) return [];
      const done: string[] = [];
      for (const [key, rows] of Object.entries(incidents)) {
        if (rows.some((x) => open.includes(x))) continue;
        const inc = readIncidents(io).find((i) => i.key === key);
        if (!inc || inc.state === 'resolved' || resolveIncident(io, key, { by: 'steward', why: 'rows gone' }, new Date(w.now))) done.push(key);
      }
      return done;
    },
    dispatchPregate: () => ({ ok: true }), releaseCell: () => ({ ok: true }),
    boardNow: () => w.board.map((c) => ({ id: c.id, status: c.status, ...(c.owner ? { owner: c.owner } : {}) })),
  };
  return Object.assign(w, { sources, effects, door, owner, io });
}
type World = ReturnType<typeof world>;

/** The node order an engine walks: legacy = the list · graph = graphs/steward/space.yaml entry_node → edges (outcome ok). */
function nodeOrder(engine: string): StewardSpaceNode[] {
  if (engine !== 'graph') return [...STEWARD_SPACE_NODES];
  const g = readGraphFile(join(import.meta.dir, '../../../../graphs/steward/space.yaml')) as { entry_node: string; nodes: { node_id: string; recipe?: string }[]; edges: { from: string; map: Record<string, string> }[] };
  const out: StewardSpaceNode[] = [];
  for (let at = g.entry_node, guard = 0; guard < 20; guard++) {
    const n = g.nodes.find((x) => x.node_id === at);
    const recipe = n?.recipe?.replace(/^cmd:steward-space-/u, '');
    if (!recipe || recipe === 'none') break;
    out.push(recipe as StewardSpaceNode);
    const next = g.edges.find((e) => e.from === at)?.map.ok;
    if (!next) break;
    at = next;
  }
  return out;
}

function tick(w: World, deps: TickDeps, runId: string, nodes: readonly StewardSpaceNode[]): string | null {
  for (const node of nodes) { const o = runStewardSpaceNode(node, { runId }, deps); if (o.outcome !== 'ok') return `${node}:${JSON.stringify(o).slice(0, 200)}`; }
  return null;
}

function scene(ctx: SimWorldScenarioContext, seed: number): SimWorldScenarioOutcome | Record<string, unknown> {
  const root = join(ctx.universeRoot, `${ctx.engine}-s${seed}`);
  const w = world(seed, root);
  const nodes = nodeOrder(ctx.engine);
  if (nodes.join(',') !== 'r0,r1,r2,r3,r4,r5,r6,x') return fail('graph-order', `${ctx.engine}: ${nodes.join(',')}`);
  const deps: TickDeps = { root, now: () => new Date(w.now), config: CONFIG, sources: () => w.sources(), effects: w.effects };
  const rows: Array<{ runId: string; scope: string; node: string; action: string; target: string; seat?: string; reason: string; lentFrom?: string; done?: boolean }> = [];
  const ledger = (scope: string): typeof rows => { try { return readFileSync(join(root, 'steward', 'space', scope, 'ledger.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
  let raced: string | null = null;
  for (let k = 0; k < 6; k++) {
    w.now = T0 + k * 10 * MIN;
    const runId = `sw-${ctx.engine}-${seed}-${k}`;
    if (k === 0) {
      // W5 — dsp claims RACED through the same door after R0 read it as free, before R1.
      const err = tick(w, deps, runId, ['r0']); if (err) return fail('tick', err);
      const hs = w.door(RACED, 'DSP');
      if (!hs.ok) return fail('dsp-door', `seed ${seed}: ${hs.reason} ${hs.line}`);
      raced = hs.cell;
      const rest = tick(w, deps, runId, nodes.slice(1)); if (rest) return fail('tick', rest);
    } else if (k === 3) {
      // W9 — a restart: r0 → r1 ran, the process died before x.
      const err = tick(w, deps, runId, ['r0', 'r1']); if (err) return fail('tick', err);
    } else {
      const err = tick(w, deps, runId, nodes); if (err) return fail('tick', err);
    }
    // Hands that got a cell start working on it (their pane leaves idle) — the next tick sees them busy.
    for (const h of HANDS) if (w.board.some((c) => c.status === 'yellow' && w.owner(c) === h)) w.idleMin[h] = 0;
  }
  for (const s of ['OP', 'TC', 'UX', 'JUD']) rows.push(...ledger(s).map((r) => ({ ...r, scope: s })));
  const held = (h: string): string[] => w.board.filter((c) => c.status === 'yellow' && w.owner(c) === h).map((c) => c.id);
  // W2 — WIP 1
  const over = HANDS.filter((h) => held(h).length > 1);
  if (over.length) return fail('wip1', `seed ${seed} ${ctx.engine}: ${over.map((h) => `${h}=${held(h).join('+')}`).join(' ')}`);
  // W3 — one cell, one hand: an executed assign per cell at most once
  const executed = rows.filter((r) => r.node === 'r1' && r.action === 'assign' && r.done === true);
  const cells = executed.map((r) => r.target);
  const dup = cells.filter((c, i) => cells.indexOf(c) !== i);
  if (dup.length) return fail('cell-twice', `seed ${seed} ${ctx.engine}: ${dup.join(' ')}`);
  // W1 — steward:hq paired across scopes
  // A cross-scope move carries lentFrom: steward:hq's direct lend / `hq-pair:` rows, or a scope pair the door lent to another
  // space's board (pool.lend). hqPairs = the HQ scope's executed pairs.
  const hqPairs = executed.filter((r) => r.scope === 'OP');
  const lent = executed.filter((r) => r.lentFrom);
  if (!lent.length) return fail('no-cross-scope-pair', `seed ${seed} ${ctx.engine}: hq pairs ${hqPairs.length} · executed ${executed.length}`);
  const staffed = HANDS.filter((h) => held(h).length === 1).length;
  // 14 hands · 1 PR author (WIP = its PR) · 1 broken door (its next tick may staff it) → at least 12 hands hold a cell after 1 h.
  if (staffed < 12) return fail('idle-left', `seed ${seed} ${ctx.engine}: staffed ${staffed}/14 · ${HANDS.filter((h) => !held(h).length).join(' ')}`);
  // W4 — the open-PR author gets no cell
  if (held(PR_AUTHOR).length) return fail('pr-author-assigned', `seed ${seed} ${ctx.engine}: ${PR_AUTHOR} holds ${held(PR_AUTHOR).join(' ')}`);
  // W5 — the raced hand holds exactly the dsp cell; no steward assign executed for it
  if (held(RACED).join() !== raced) return fail('race-double', `seed ${seed} ${ctx.engine}: ${RACED} holds ${held(RACED).join('+')} (dsp ${raced})`);
  if (executed.some((r) => r.seat === RACED)) return fail('race-steward-assign', `seed ${seed} ${ctx.engine}: ${JSON.stringify(executed.filter((r) => r.seat === RACED))}`);
  // W6 — judge side
  const judged = rows.filter((r) => r.scope === 'JUD' && r.node === 'r3' && r.action === 'judge-assign').map((r) => r.target).sort();
  if (judged.join() !== '#41001,#41002,#41003') return fail('judge-wait', `seed ${seed} ${ctx.engine}: ${judged.join(',')}`);
  if (!rows.some((r) => r.scope === 'JUD' && r.node === 'r4' && r.target === '#41004')) return fail('judge-handoff', `seed ${seed} ${ctx.engine}: no R4 row for #41004`);
  if (executed.some((r) => JUDGES.includes(r.seat ?? '')) || JUDGES.some((j) => held(j).length)) return fail('maker-to-judge', `seed ${seed} ${ctx.engine}`);
  // W7 — the broken door is ONE incident owned by OP; every incident notice goes to the raising scope's coordinator
  const rejects = rows.filter((r) => r.action === 'reject' && r.seat === BROKEN);
  if (!rejects.length) return fail('broken-door-not-rejected', `seed ${seed} ${ctx.engine}`);
  const incs = w.io ? readIncidents(w.io) : [];
  if (!incs.some((i) => i.key.startsWith('steward-x:OP:') && i.owner === 'DSP')) return fail('no-incident', `seed ${seed} ${ctx.engine}: ${incs.map((i) => `${i.key}@${i.owner}`).join(' ')}`);
  // HQ (OP) rows may go to a decision owner (DSP · TRAIN-MANAGER · RUN-DOCTOR · RELEASE-ROCKET · GUARDIAN) · a sub-scope keeps its own
  const HQ_ROUTED = new Set(['OP', 'DSP', 'TRAIN-MANAGER', 'RUN-DOCTOR', 'RELEASE-ROCKET', 'GUARDIAN']);
  const strayCard = incs.find((i) => (i.key.split(':')[1] === 'OP' ? !HQ_ROUTED.has(i.owner) : i.owner !== i.key.split(':')[1]));
  if (strayCard) return fail('card-to-other-coordinator', `seed ${seed} ${ctx.engine}: ${strayCard.key}@${strayCard.owner}`);
  // W8 — OP wakes in the hour
  const toOp = w.mails.filter((m) => m.to === 'OP');
  if (toOp.length > 20) return fail('op-wakes', `seed ${seed} ${ctx.engine}: ${toOp.length} mails to OP`);
  // W9 — the dead run raised no degrade alert (one failed tick)
  if (toOp.some((m) => m.body.includes('steward L1 stopped'))) return fail('degrade-on-one', `seed ${seed} ${ctx.engine}`);
  return { seed, staffed, hqPairs: hqPairs.length, lent: lent.length, judged: judged.length, opMails: toOp.length, incidents: incs.length };
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  if (!liveWriterPolicy()) return fail('writer-policy-unreadable', 'graphs/loop-agents/land-steward/policies.yaml incident:');
  if (!loadIncidentPolicy().policy) return fail('incident-policy-unreadable', 'src/kit/incident/policy.yaml');
  const out: Array<Record<string, unknown>> = [];
  for (let k = 0; k < 5; k++) {
    const r = scene(ctx, (ctx.seed + k) >>> 0);
    if ('ok' in r && r.ok === false) return r as SimWorldScenarioOutcome;
    out.push(r);
  }
  ctx.recorder.event('stewards-live', { engine: ctx.engine, rows: out });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUP-STEWARDS-LIVE',
  title: 'steward:hq ⊕ steward:<scope> live — 14 idle hands × 30 ready cells × 3 scopes paired across scopes through the one claim-for door · WIP 1 · one cell one hand · no cell to an open-PR author · dsp and steward:hq never pair the same hand · judge wait → JUD R3/R4 · exceptions only to the coordinator (kit/incident) · OP ≤ 20 mails/h · restart mid-hour',
  run,
}];
