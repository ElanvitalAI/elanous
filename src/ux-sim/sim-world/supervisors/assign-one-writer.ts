// SIM-WORLD supervisors · ASSIGN-ONE-WRITER (ASSIGN-SINGLE-WRITER-AT-DOOR · 0.3.40 P0 · Claude OP 11-29) — 11-29 05:4x the
// fed snapshot showed 9 / 3 / 19 hands blocked on three cells that each already had ONE writer: every assign door kept handing
// the held cell to the next idle hand, the hand found the writer, parked it (`eln work block --on <writer>`) and waited.
// Per seed (ctx.seed … ctx.seed+4): nine idle hands ⊕ one working writer · ten coordinator-held P0 cells — one HELD (oldest,
// so it sorts first) by the seed's hold kind (an unanswered work block · a live writer event · an open draft PR naming it
// from the writer) and nine FREE. Three REAL doors over the same world:
//   steward R1 (planMatch)  → nine assign rows, nine distinct hands, exactly the nine FREE cells · one `single-writer` record
//                             row naming HELD→writer · nothing to HELD
//   eln work next (workNext) → each hand, in turn, claims a different FREE cell (exit 0 · none blocked) · nobody gets HELD
//   eln seat assign          → HELD to a hand: refused `single-writer` (no owner write · no mail) · a FREE cell: assigned
// Control (the same world with the hold fact removed): R1 and work next hand HELD out — the scene measures the door.
// Expected sets come from how the world was built (not from product code).
import { legacyPullPolicy, loadPullPolicy, openPrHolder, writerHold, type PullPolicy, type WriterHold } from '../../../kit/work-pull/index.js';
import { resolveScope } from '../../../steward/space/config.js';
import { blockState } from '../../../steward/space/cell-block.js';
import { DEFAULT_LIVE_R1, emptyScopeState, planMatch, type CellView, type PrView, type Snapshot } from '../../../steward/space/model.js';
import { workNext, type BoardCell } from '../../../steward/space/work-next.js';
import { seatAssign, type SeatAssignDeps } from '../../../seat/seat-assign.js';
import type { ChecklistItem } from '../../../release-loop/checklist.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const AT = Date.parse('2026-11-29T05:40:00.000Z');
const HQ = 'OP';
const WRITER = 'HAND-W';
const HELD = 'ONE-WRITER-HELD';
const hands = Array.from({ length: 9 }, (_, i) => `HAND-A${i + 1}`);
const free = Array.from({ length: 9 }, (_, i) => `ONE-WRITER-FREE-${i + 1}`);
type Kind = 'block' | 'writer' | 'open-pr';
const kinds: readonly Kind[] = ['block', 'writer', 'open-pr'];
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const ago = (min: number): string => new Date(AT - min * 60_000).toISOString();
const same = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && [...a].sort().every((x, i) => x === [...b].sort()[i]);

/** mulberry32 — one reproducible stream per seed. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

interface World {
  readonly kind: Kind;
  readonly cells: CellView[];
  readonly idleMin: Record<string, number>;
  readonly prs: PrView[];
  readonly blocks: Snapshot['blocks'];
  /** The hand that parked HELD (block kind). */
  readonly parkedBy: string;
}

function world(seed: number, withHold: boolean): World {
  const r = rng(seed);
  const kind = kinds[seed % 3]!;
  const parkedBy = hands[Math.floor(r() * hands.length)]!;
  const idleMin: Record<string, number> = {};
  for (const h of hands) idleMin[h] = 3 + Math.floor(r() * 50);
  // HELD is the oldest cell, so without the door it is the first one handed out.
  const cells: CellView[] = [
    { id: HELD, title: 'carry the next dev version', status: 'yellow', owner: HQ, priority: 'P0', updatedAt: ago(300 + Math.floor(r() * 60)), updatedBy: parkedBy,
      ...(withHold && kind === 'writer' ? { writer: { seat: WRITER, at: ago(5 + Math.floor(r() * 20)) } } : {}) },
    ...free.map((id) => ({ id, title: `free cell ${id}`, status: 'yellow', owner: HQ, priority: 'P0', updatedAt: ago(10 + Math.floor(r() * 200)) })),
  ];
  const prs: PrView[] = withHold && kind === 'open-pr'
    ? [{ number: 40000 + Math.floor(r() * 900), head: 'a'.repeat(40), branch: `${WRITER.toLowerCase()}/carry-dev`, title: `fix: ${HELD} carry`, draft: true, updatedAt: ago(20 + Math.floor(r() * 120)) }]
    : [];
  const blocks = withHold && kind === 'block' ? { [HELD]: { on: WRITER, by: parkedBy, at: ago(15) } } : undefined;
  return { kind, cells, idleMin, prs, ...(blocks ? { blocks } : {}), parkedBy } as World;
}

function snapshot(w: World, policy: PullPolicy): Snapshot {
  const parent: Record<string, string> = { [WRITER]: HQ };
  for (const h of hands) parent[h] = HQ;
  return {
    nowMs: AT, hq: HQ, coordinators: [], parent, version: '0.3.40',
    seats: [...hands.map((seat) => ({ seat, activity: 'idle', idleForMs: w.idleMin[seat]! * 60_000 })), { seat: WRITER, activity: 'working', idleForMs: null }],
    cells: w.cells, prs: w.prs, merged: [], receipts: [], verdicts: [], hosts: [], utilAgeMs: null, openHands: [], sourceErrors: [],
    pull: { policy }, ...(w.blocks ? { blocks: w.blocks } : {}),
  };
}

/** steward R1 (HQ live scope · cap above the hand count). */
function r1(w: World, policy: PullPolicy) {
  const scope = resolveScope(HQ, HQ, { scopes: { [HQ]: { mode: 'live', caps: { assign: 20 } } } });
  return planMatch(snapshot(w, policy), { scope, state: emptyScopeState(), r1: DEFAULT_LIVE_R1 }).rows;
}

/** Every hand pulls once, longest idle first, on an in-memory compare-and-set board. */
function pullAll(w: World, policy: PullPolicy): { claims: Record<string, string>; codes: number[] } {
  const board = new Map(w.cells.map((c) => [c.id, { ...c } as BoardCell & { writer?: { seat: string; at: string } }]));
  const claims: Record<string, string> = {};
  const codes: number[] = [];
  for (const seat of [...hands].sort((a, b) => w.idleMin[b]! - w.idleMin[a]! || a.localeCompare(b))) {
    const r = workNext(seat, {
      now: () => AT, version: '0.3.40', cells: () => [...board.values()], scopeOf: () => HQ, lastActiveMs: () => undefined,
      isCoordinator: (s) => s === HQ, isJudge: () => false, policy: () => policy,
      swap: () => ({ outcome: 'lost' }),
      setWriter: (id, input) => {
        const c = board.get(id);
        if (!c || (c.owner ?? null) !== input.expectedOwner || (c.writer?.seat ?? null) !== input.expectedWriter) return { outcome: 'lost' };
        board.set(id, { ...c, writer: { seat: input.to!, at: new Date(AT).toISOString() }, updatedBy: input.actor });
        return { outcome: 'swapped' };
      },
      blockOf: (cell) => { const b = w.blocks?.[cell.id]; return b ? blockState({ op: 'block', at: b.at, version: '0.3.40', cell: cell.id, by: b.by, on: b.on }, seat, undefined, AT) : undefined; },
      prProtected: (cell) => openPrHolder(cell.id, seat, w.prs.map((pr) => ({ ...pr, author: WRITER })), AT, policy) !== undefined,
    });
    codes.push(r.code);
    if (r.code === 0) claims[seat] = r.cell.id;
  }
  return { claims, codes };
}

/** `eln seat assign` with the door fed from the same world facts. */
async function assignDoor(w: World, policy: PullPolicy, cellId: string, seat: string): Promise<{ ok: boolean; code?: string; writes: number }> {
  let writes = 0;
  const hold = (id: string, s: string): WriterHold | undefined => {
    const c = w.cells.find((x) => x.id === id);
    if (!c) return undefined;
    const b = w.blocks?.[id];
    return writerHold(c, s, { nowMs: AT, ...(c.writer ? { liveWriter: c.writer.seat } : {}),
      ...(b ? { block: { on: b.on, by: b.by, state: blockState({ op: 'block', at: b.at, version: '0.3.40', cell: id, by: b.by, on: b.on }, s, undefined, AT) } } : {}),
      prs: w.prs.map((pr) => ({ ...pr, author: WRITER })) }, policy);
  };
  const deps: SeatAssignDeps = {
    now: () => new Date(AT), coordinators: () => ({ hq: HQ, spaces: [] }), federationSeats: () => new Set([HQ, WRITER, ...hands]),
    findCell: (id) => { const c = w.cells.find((x) => x.id === id); return c ? { version: '0.3.40', item: c as unknown as ChecklistItem } : undefined; },
    writers: () => [], assign: () => { writes += 1; return { from: HQ, outcome: 'assigned' }; }, post: () => { writes += 1; return { id: 1 }; },
    wake: async () => ({ result: 'skipped' }), pool: () => ({ hosts: [], scope: 'sim', source: 'code-default' }),
    writerHold: (id, s) => hold(id, s) ?? null,
  };
  const r = await seatAssign({ seat, cellId, actor: HQ, steward: true }, deps);
  return r.ok ? { ok: true, writes } : { ok: false, code: r.code, writes };
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  let policy: PullPolicy;
  try { policy = loadPullPolicy(); } catch { policy = legacyPullPolicy(); }
  const rows: Array<Record<string, unknown>> = [];
  for (let k = 0; k < 5; k++) {
    const seed = (ctx.seed + k) >>> 0;
    const w = world(seed, true);
    // ① steward R1
    const plan = r1(w, policy);
    const assigns = plan.filter((r) => r.action === 'assign');
    if (assigns.some((r) => r.target === HELD)) return fail('r1-held-assigned', `seed ${seed} ${w.kind}: ${assigns.map((r) => `${r.target}→${r.seat}`).join(' ')}`);
    if (!same(assigns.map((r) => r.target), free)) return fail('r1-free-not-all', `seed ${seed} ${w.kind}: ${assigns.map((r) => r.target).join(',')}`);
    if (new Set(assigns.map((r) => r.seat)).size !== hands.length) return fail('r1-hand-twice', `seed ${seed} ${w.kind}: ${assigns.map((r) => r.seat).join(',')}`);
    const record = plan.find((r) => r.action === 'defer' && r.target === 'single-writer');
    if (!record || !record.reason.includes(`${HELD}→${WRITER}(${w.kind}`)) return fail('r1-no-record', `seed ${seed} ${w.kind}: ${record?.reason ?? 'none'}`);
    // ② eln work next
    const pulled = pullAll(w, policy);
    const got = Object.values(pulled.claims);
    if (pulled.codes.some((c) => c !== 0)) return fail('pull-not-all-claimed', `seed ${seed} ${w.kind}: codes ${pulled.codes.join(',')}`);
    if (got.includes(HELD)) return fail('pull-held-claimed', `seed ${seed} ${w.kind}: ${JSON.stringify(pulled.claims)}`);
    if (!same(got, free)) return fail('pull-cell-twice', `seed ${seed} ${w.kind}: ${got.join(',')}`);
    // ③ eln seat assign
    const refused = await assignDoor(w, policy, HELD, hands[0]!);
    if (refused.ok || refused.code !== 'single-writer' || refused.writes !== 0) return fail('door-not-refused', `seed ${seed} ${w.kind}: ${JSON.stringify(refused)}`);
    const okFree = await assignDoor(w, policy, free[0]!, hands[0]!);
    if (!okFree.ok) return fail('door-free-refused', `seed ${seed} ${w.kind}: ${JSON.stringify(okFree)}`);
    // control — the same world without the hold fact: the held cell is handed out (the door is what changed it)
    const c = world(seed, false);
    const ctrlR1 = r1(c, policy).filter((r) => r.action === 'assign').map((r) => r.target);
    const ctrlPull = Object.values(pullAll(c, policy).claims);
    if (!ctrlR1.includes(HELD) || !ctrlPull.includes(HELD)) return fail('control-did-not-hand-out', `seed ${seed} ${c.kind}: r1 ${ctrlR1.includes(HELD)} pull ${ctrlPull.includes(HELD)}`);
    rows.push({ seed, kind: w.kind, r1Assigned: assigns.length, pulled: got.length, doorRefused: refused.code, controlHandedHeld: true });
  }
  ctx.recorder.event('assign-one-writer', { rows });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ASSIGN-ONE-WRITER',
  title: '9 idle hands · 1 cell with a writer (block · writer event · open PR) + 9 free: R1 · work next · seat assign each give every hand a different free cell, never the held one · control without the hold hands it out',
  run,
}];
