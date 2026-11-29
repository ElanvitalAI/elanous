// SIM-WORLD supervisors · BLOCK-CHURN-AT-DOOR (SUPPLY-UNBLOCK-2 «구조 쪽» · Claude OP 11-29 19:5x) — the block clock (#40858) was
// live, yet hands kept opening new blocks inside its 90 min: HAND-09 30 in 25 min (its own PR's cell among them) · refusing
// kind=wip-return moved the same return to kind=decision/question · `eln work next` did not know an open PR's writer already
// holds work · an answered cell came back to the same hand for 15 min and closed the loop · a block awaiting OP «climbed» to
// OP · the fed KPI counted a hand twice (current name ⊕ its closed old name).
// Per seed (ctx.seed … ctx.seed+4), on the REAL doors with the SHIPPED policies (graphs/policies/work-pull.yaml · the
// land-steward writer rule graphs/loop-agents/land-steward/policies.yaml):
//   E1 own PR — a hand whose open PR (body «작성: <hand>») names a yellow board cell gets exit 4 «your open PR #N» from the
//      REAL workNext (no claim, no write) · the same hand with the PR signed by another seat claims a cell · an old-name
//      signature (alias) is the renamed hand's · a PR waiting on a verdict does not hold the hand
//   E2 kind swap — the REAL workBlock with blockWipRefusal: a hand holding another active cell blocks with kind question ·
//      decision · approval → exit 2 «eln work release», no write · blocking its own PR's cell → exit 2 · control: no WIP → 0
//   E3 cap — the hand's unanswered blocks counted on the REAL block view (a fresh root): cap-1 → the block stands · cap → exit 2
//   E4 re-block — the same hand blocked the cell before: after the awaited seat answers, the REAL view gives no re-offer (it
//      is 'ready' for that hand and for the others) and another hand claims it · control: a first block → reoffer / reserved
//   E5 OP-front block — the REAL syncBlockClock: a block awaiting OP (OP owns the case) climbs to the next rung of the shipped
//      ladder, never to OP itself; a TC-owned case climbs to the first rung
//   E6 alias — the REAL idleWithWorkHands: a hand idle under its old name and its current name is one row (current name) ·
//      a hand that only ever wrote under its old name is one row under its current name
// Expected values are literals or come from how the world was built (the YAML read as data · not from product code).
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { loadPullPolicy, type PullPolicy } from '../../../kit/work-pull/index.js';
import { liveBlockView } from '../../../kit/work-pull/block-view.js';
import { blockWipRefusal, liveWriterPolicy, ownPrCells, type SeatWip } from '../../../kit/work-pull/seat-wip.js';
import { syncBlockClock, type OpenBlockIn } from '../../../fed-state/block-clock.js';
import { idleWithWorkHands } from '../../../fed-state/kpi.js';
import type { Fact } from '../../../fed-state/ledger.js';
import { workBlock, type CellBlockRow } from '../../../steward/space/cell-block.js';
import { workNext, type BoardCell, type WorkNextDeps } from '../../../steward/space/work-next.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const AT = Date.parse('2026-11-29T19:55:00.000Z');
const V = '9.9.9';
const MIN = 60_000;
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const ago = (min: number): string => new Date(AT - min * MIN).toISOString();

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// The world's ladder: OP = HQ · TC = coordinator under OP · HAND-* under TC. OLD-n is the closed old name of HAND-n.
const COORD = new Set(['OP', 'TC']);
const parentOf = (s: string): string => (s === 'OP' ? '' : COORD.has(s) ? 'OP' : 'TC');
const canon = (s: string): string => { const u = s.trim().toUpperCase(); return u.startsWith('OLD-') ? `HAND-${u.slice(4)}` : u; };

/** The world's board: TC holds every cell (the board) · one cell has a PR. */
function board(n: number): Map<string, BoardCell> {
  const cells = new Map<string, BoardCell>();
  for (let i = 0; i < n; i++) cells.set(`CH-${i}`, { id: `CH-${i}`, title: `churn cell ${i}`, status: 'yellow', owner: 'TC', priority: 'P1', doneCriterion: 'scene', updatedAt: ago(300 + i) });
  return cells;
}

function nextDeps(cells: Map<string, BoardCell>, ledger: Array<Record<string, unknown>>, extra: Partial<WorkNextDeps> = {}): WorkNextDeps {
  return {
    now: () => AT, version: V, cells: () => [...cells.values()], scopeOf: (s) => parentOf(s) || s, lastActiveMs: () => undefined,
    isCoordinator: (s) => COORD.has(s), isJudge: () => false,
    swap: (id, input) => { const c = cells.get(id); if (!c) return { outcome: 'missing' }; if ((c.owner ?? null) !== input.expectedOwner) return { outcome: 'lost' }; cells.set(id, { ...c, owner: input.to }); return { outcome: 'swapped' }; },
    record: (row) => ledger.push(row),
    ...extra,
  };
}

function ownPrScene(seed: number): SimWorldScenarioOutcome | Record<string, unknown> {
  const r = rng(seed);
  const writer = liveWriterPolicy();
  if (!writer) return fail('writer-policy-unreadable', 'graphs/loop-agents/land-steward/policies.yaml incident:');
  const n = 3 + Math.floor(r() * 4);
  const hand = `HAND-${1 + Math.floor(r() * 9)}`;
  const target = `CH-${Math.floor(r() * n)}`;
  const pr = 40_000 + Math.floor(r() * 900);
  const prOf = (signer: string) => [{ number: pr, title: `fix: ${target} churn`, branch: `fix/churn-${seed}`, body: `칸: ${target}\n작성: ${signer}\n` }];
  // E1a — signed by the hand → exit 4 on its PR, no claim
  const cells = board(n);
  const ledger: Array<Record<string, unknown>> = [];
  const mine = workNext(hand, nextDeps(cells, ledger, { ownPrCells: () => ownPrCells(hand, prOf(hand), [...cells.values()], writer, canon) }));
  if (mine.code !== 4 || mine.cell.id !== target || !mine.line.includes(`#${pr}`)) return fail('own-pr-new-cell', `seed ${seed}: ${mine.code} ${'cell' in mine ? mine.cell.id : ''} ${mine.line}`);
  if ([...cells.values()].some((c) => c.owner !== 'TC') || ledger.at(-1)?.outcome !== 'wip-pr') return fail('own-pr-wrote', `seed ${seed}: ${JSON.stringify(ledger.at(-1))}`);
  // E1b — the old-name signature is the renamed hand's
  const old = `OLD-${hand.slice(5)}`;
  const aliasRes = workNext(hand, nextDeps(board(n), [], { ownPrCells: () => ownPrCells(hand, prOf(old), [...board(n).values()], writer, canon) }));
  if (aliasRes.code !== 4) return fail('own-pr-alias', `seed ${seed}: ${old} → ${aliasRes.code}`);
  // E1c — control: the same PR signed by another hand → the caller claims a cell as before
  const other = workNext(hand, nextDeps(board(n), [], { ownPrCells: () => ownPrCells(hand, prOf('HAND-0'), [...board(n).values()], writer, canon) }));
  if (other.code !== 0) return fail('own-pr-control', `seed ${seed}: ${other.code} ${other.line}`);
  // E1d — the PR waits on a verdict (land line's) → the hand is free
  const waiting = workNext(hand, nextDeps(board(n), [], { ownPrCells: () => ownPrCells(hand, prOf(hand), [...board(n).values()], writer, canon), waitOf: (c) => (c.id === target ? 'awaiting-verdict' : null) }));
  if (waiting.code !== 0 || waiting.cell.id === target) return fail('own-pr-waiting-holds', `seed ${seed}: ${waiting.code} ${waiting.line}`);
  return { seed, hand, target, pr };
}

function kindSwapScene(seed: number, policy: PullPolicy): SimWorldScenarioOutcome | Record<string, unknown> {
  const cell = `KS-${seed}`;
  const writes: string[] = [];
  const deps = (wip: SeatWip) => ({
    now: () => AT, version: V, scopeOf: (s: string) => parentOf(s) || s, blocks: () => [] as CellBlockRow[],
    cells: () => [{ id: cell, status: 'yellow', owner: 'HAND-1' }],
    swap: () => { writes.push('swap'); return { outcome: 'swapped' as const }; },
    mail: () => { writes.push('mail'); return 7; },
    record: (row: CellBlockRow) => { writes.push(`record:${row.kind}`); },
    defaultKind: policy.blockDefaultKind,
    refuseWip: (s: string, id: string) => blockWipRefusal(s, id, wip, policy),
  });
  const holds: SeatWip = { heldActive: ['KS-OTHER'], prCells: [], activePrCells: [], openBlocksByMe: 0 };
  for (const kind of ['question', 'decision', 'approval']) {
    const r = workBlock('HAND-1', cell, { on: 'OP', reason: '재배정 필요', kind }, deps(holds));
    if (r.code !== 2 || !r.line.includes(`eln work release ${cell}`) || !r.line.includes('KS-OTHER')) return fail('kind-swap-not-refused', `seed ${seed} ${kind}: ${r.code} ${r.line}`);
  }
  const own = workBlock('HAND-1', cell, { on: 'OP', reason: 'needs reassignment', kind: 'decision' }, deps({ heldActive: [], prCells: [{ pr: 40385, cell }], activePrCells: [cell], openBlocksByMe: 0 }));
  if (own.code !== 2 || !own.line.includes('#40385')) return fail('own-pr-cell-block', `seed ${seed}: ${own.code} ${own.line}`);
  const prOther = workBlock('HAND-1', cell, { on: 'TC', reason: 'x', kind: 'question' }, deps({ heldActive: [], prCells: [{ pr: 40001, cell: 'KS-PR' }], activePrCells: ['KS-PR'], openBlocksByMe: 0 }));
  if (prOther.code !== 2 || !prOther.line.includes('#40001')) return fail('other-pr-cell-block', `seed ${seed}: ${prOther.code} ${prOther.line}`);
  if (writes.length) return fail('kind-swap-wrote', `seed ${seed}: ${writes.join(',')}`);
  const ok = workBlock('HAND-1', cell, { on: 'TC', reason: 'waits for the TC receipt rule' }, deps({ heldActive: [], prCells: [], activePrCells: [], openBlocksByMe: 0 }));
  if (ok.code !== 0) return fail('kind-swap-control', `seed ${seed}: ${ok.code} ${ok.line}`);
  return { seed };
}

function capScene(seed: number, root: string, policy: PullPolicy): SimWorldScenarioOutcome | Record<string, unknown> {
  const cap = policy.blockMaxOpenPerHand;
  if (cap === null) return fail('cap-missing', 'block.open_blocks_per_hand');
  const file = join(root, 'steward', 'cell-blocks.jsonl');
  mkdirSync(join(root, 'steward'), { recursive: true });
  const count = (): number => {
    const view = liveBlockView(V, { parentOf }, ['cell-touch'], root, policy.blockClock, policy.reofferAfterReblock);
    return [...view.open.values()].filter((b) => b.by === 'HAND-3' && view.stateOf({ id: b.cell }, 'HAND-3', AT) === 'blocked').length;
  };
  // cap - 1 fresh blocks ⊕ one past release_min (released: does not count) ⊕ one by another hand
  for (let i = 0; i < cap - 1; i++) appendFileSync(file, `${JSON.stringify({ op: 'block', at: ago(5 + i), version: V, cell: `CAP-${i}`, by: 'HAND-3', on: 'TC', reason: 'wait' } satisfies CellBlockRow)}\n`);
  appendFileSync(file, `${JSON.stringify({ op: 'block', at: ago(500), version: V, cell: 'CAP-OLD', by: 'HAND-3', on: 'TC', reason: 'old' } satisfies CellBlockRow)}\n`);
  appendFileSync(file, `${JSON.stringify({ op: 'block', at: ago(3), version: V, cell: 'CAP-X', by: 'HAND-4', on: 'TC', reason: 'other hand' } satisfies CellBlockRow)}\n`);
  const wip = (n: number): SeatWip => ({ heldActive: [], prCells: [], activePrCells: [], openBlocksByMe: n });
  const under = count();
  if (under !== cap - 1) return fail('cap-count', `seed ${seed}: counted ${under} (want ${cap - 1})`);
  if (blockWipRefusal('HAND-3', `CAP-NEW-${seed}`, wip(under), policy) !== undefined) return fail('cap-under-refused', `seed ${seed}`);
  appendFileSync(file, `${JSON.stringify({ op: 'block', at: ago(1), version: V, cell: `CAP-${cap - 1}`, by: 'HAND-3', on: 'TC', reason: 'wait' } satisfies CellBlockRow)}\n`);
  const at = count();
  const refused = blockWipRefusal('HAND-3', `CAP-NEW-${seed}`, wip(at), policy);
  if (at !== cap || !refused?.includes(`max ${cap}`)) return fail('cap-not-refused', `seed ${seed}: ${at} ${refused}`);
  return { seed, cap };
}

function reblockScene(seed: number, root: string, policy: PullPolicy): SimWorldScenarioOutcome | Record<string, unknown> {
  if (policy.reofferAfterReblock) return fail('reblock-policy', 'block.reoffer_after_reblock is not false');
  const file = join(root, 'steward', 'cell-blocks.jsonl');
  mkdirSync(join(root, 'steward'), { recursive: true });
  const rows: CellBlockRow[] = [
    { op: 'block', at: ago(60), version: V, cell: 'RB-LOOP', by: 'HAND-1', on: 'OP', reason: 'first' },
    { op: 'resume', at: ago(50), version: V, cell: 'RB-LOOP', by: 'HAND-1', on: 'OP' },
    { op: 'block', at: ago(40), version: V, cell: 'RB-LOOP', by: 'HAND-1', on: 'OP', reason: 'again' },
    { op: 'block', at: ago(40), version: V, cell: 'RB-ONCE', by: 'HAND-1', on: 'OP', reason: 'once' },
  ];
  for (const row of rows) appendFileSync(file, `${JSON.stringify(row)}\n`);
  // the awaited seat answered both by changing the cell (cell-touch) 2 min ago
  const answered = (id: string): BoardCell => ({ id, title: id, status: 'yellow', owner: 'TC', priority: 'P0', doneCriterion: 'scene', updatedAt: ago(2), updatedBy: 'OP' });
  const view = liveBlockView(V, { parentOf }, ['cell-touch'], root, policy.blockClock, policy.reofferAfterReblock);
  const loop = answered('RB-LOOP'); const once = answered('RB-ONCE');
  const got = [view.stateOf(loop, 'HAND-1', AT), view.stateOf(loop, 'HAND-2', AT), view.stateOf(once, 'HAND-1', AT), view.stateOf(once, 'HAND-2', AT)];
  if (JSON.stringify(got) !== JSON.stringify(['ready', 'ready', 'reoffer', 'reserved'])) return fail('reblock-states', `seed ${seed}: ${JSON.stringify(got)}`);
  const cells = new Map([['RB-LOOP', loop], ['RB-ONCE', once]]);
  const res = workNext('HAND-2', nextDeps(cells, [], { blockOf: (c) => view.stateOf(c, 'HAND-2', AT) }));
  if (res.code !== 0 || res.cell.id !== 'RB-LOOP') return fail('reblock-pool-claim', `seed ${seed}: ${res.code} ${res.line}`);
  return { seed };
}

function climbScene(seed: number, root: string, policy: PullPolicy, ladder: readonly string[]): SimWorldScenarioOutcome | Record<string, unknown> {
  const clock = policy.blockClock!;
  const blocks: OpenBlockIn[] = [
    { version: V, cell: 'UP-OP', by: 'HAND-1', on: 'OP', at: ago(70), reason: 'OP decision', answered: false },
    { version: V, cell: 'UP-TC', by: 'HAND-2', on: 'TC', at: ago(70), reason: 'TC receipt rule', answered: false },
  ];
  const mails: Array<{ key: string; to: string }> = [];
  const deps = (now: number) => ({
    stateRoot: root, now: new Date(now), clock,
    isCoordinator: (s: string) => COORD.has(s.toUpperCase()), coordinatorOf: (s: string) => parentOf(s.toUpperCase()) || null,
    post: (key: string, to: string) => { if (!mails.some((m) => m.key === key)) mails.push({ key, to }); return mails.length; },
    release: () => true, note: () => true,
  });
  syncBlockClock(blocks, deps(AT - 25 * MIN)); // 45 min old: both cases open (owners OP · TC)
  syncBlockClock(blocks, deps(AT)); // 70 min: both climb
  const up = mails.filter((m) => m.key.endsWith(':escalated'));
  const opUp = up.filter((m) => m.key.includes(':UP-OP:')).map((m) => m.to);
  const tcUp = up.filter((m) => m.key.includes(':UP-TC:')).map((m) => m.to);
  if (JSON.stringify(opUp) !== JSON.stringify([ladder[1]])) return fail('op-climb-target', `seed ${seed}: ${JSON.stringify(opUp)} (want [${ladder[1]}])`);
  if (JSON.stringify(tcUp) !== JSON.stringify([ladder[0]])) return fail('tc-climb-target', `seed ${seed}: ${JSON.stringify(tcUp)} (want [${ladder[0]}])`);
  if (up.some((m) => m.to === 'OP' && m.key.includes(':UP-OP:'))) return fail('op-climbs-to-self', `seed ${seed}`);
  return { seed, opUp, tcUp };
}

function aliasScene(seed: number): SimWorldScenarioOutcome | Record<string, unknown> {
  const facts: Fact[] = [
    { ts: ago(200), type: 'hand', seat: 'OLD-1', state: 'idle' } as Fact,
    { ts: ago(10), type: 'hand', seat: 'HAND-1', state: 'idle' } as Fact,
    { ts: ago(90), type: 'hand', seat: 'OLD-2', state: 'idle' } as Fact,
    { ts: ago(30), type: 'hand', seat: 'OLD-3', state: 'idle' } as Fact,
    { ts: ago(5), type: 'hand', seat: 'HAND-3', state: 'working' } as Fact,
  ];
  const rows = idleWithWorkHands(facts, AT, () => true, () => true, canon).map((h) => h.seat);
  if (JSON.stringify(rows) !== JSON.stringify(['HAND-1', 'HAND-2'])) return fail('alias-counted', `seed ${seed}: ${JSON.stringify(rows)}`);
  const control = idleWithWorkHands(facts, AT, () => true, () => true).map((h) => h.seat);
  if (control.length !== 4) return fail('alias-control', `seed ${seed}: ${JSON.stringify(control)}`);
  return { seed, rows };
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const policy = loadPullPolicy();
  // The ladder as the world's YAML spells it (data, not the product parser).
  const raw = parse(readFileSync(join(import.meta.dir, '../../../../graphs/policies/work-pull.yaml'), 'utf8')) as { block?: { clock?: { escalate_to?: unknown } } };
  const ladder = Array.isArray(raw.block?.clock?.escalate_to) ? (raw.block!.clock!.escalate_to as string[]).map((s) => s.toUpperCase()) : [];
  if (ladder.length < 2 || ladder[0] !== 'OP' || !policy.blockClock) return fail('policy-changed', `escalate_to ${JSON.stringify(ladder)} — the scene assumes OP → a second rung`);
  const rows: Array<Record<string, unknown>> = [];
  for (let k = 0; k < 5; k++) {
    const seed = (ctx.seed + k) >>> 0;
    const base = join(ctx.universeRoot, `s${seed}`);
    const parts = [ownPrScene(seed), kindSwapScene(seed, policy), capScene(seed, join(base, 'cap'), policy), reblockScene(seed, join(base, 'reblock'), policy),
      climbScene(seed, join(base, 'climb'), policy, ladder), aliasScene(seed)];
    const bad = parts.find((p) => 'ok' in p && p.ok === false);
    if (bad) return bad as SimWorldScenarioOutcome;
    rows.push({ seed, parts: parts.length });
  }
  ctx.recorder.event('block-churn-at-door', { rows });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUP-BLOCK-CHURN-AT-DOOR',
  title: 'an open PR writer gets no new cell · a return is refused by structure whatever the kind · one hand holds at most the cap of unanswered blocks · a re-blocked cell goes to the pool · an OP-front block climbs past OP · an alias hand counts once',
  run,
}];
