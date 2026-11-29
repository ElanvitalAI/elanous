// SIM-WORLD supervisors · DEV-REVIEW-FU-ONE (SUPPLY-UNBLOCK ④ ⊕ CELL-REVIEW-FU-ONE-PER-PARENT · Claude OP 11-29) — 16:52 and
// 16:55 the review opened an FU for every «edge / failure path» clause of a criterion and FUs of FUs; a parent-unfinished
// FU reached the pool with no predecessor, a hand claimed it and parked it (`work block`) at once.
// Per seed (ctx.seed … ctx.seed+4) a seeded parent cell with three edge clauses, run on the REAL review handlers
// (createDevReviewHandlers 'dev-review-split' → 'dev-review-open-fu' · 'dev-review-record-post') with the SHIPPED policy file
// (graphs/policies/dev-review.yaml) and the REAL claim (workNext) over an in-memory board:
//   E1 a FU cell («<parent>-FU-<sha8>») reviewed with edges → FU opened 0 (no FU of a FU)
//   E2 the parent with three edges → exactly one FU (the first edge's judge id) · its predecessor = the parent
//   E3 the parent again, once it already has an FU on the board → pre-impl opens 0 · post-impl with two edge FUs opens 0
//   E4 the board: parent yellow ⊕ its FU yellow → a hand claims the parent, a second hand gets exit 3 (the FU is not offered)
//      · after the parent goes green the FU is claimable
// Expected ids are computed here with node:crypto (not the product's edgeFuCell) · counts are literals.
import { createHash } from 'node:crypto';
import { createDevReviewHandlers, loadDevReviewPolicy, type DevReviewLedgerRow, type DevReviewPorts, type FuCell, type PostImplResult } from '../../../kit/dev-review/index.js';
import { workNext, type BoardCell } from '../../../steward/space/work-next.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const AT = Date.parse('2026-11-29T16:55:00.000Z');
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const fuId = (cell: string, text: string) => `${cell}-FU-${createHash('sha256').update(text).digest('hex').slice(0, 8).toUpperCase()}`;
const WORDS = ['hold ledger', 'land receipt', 'seat mail', 'pool lease', 'rail watch', 'board roster'] as const;

type Cell = BoardCell & { owner?: string; status: string };
interface Board { cells: Map<string, Cell>; added: Array<{ id: string; predecessors: readonly string[] }>; ledger: DevReviewLedgerRow[] }

/** The board behind the kit's ports: addFollowUp writes the FU with its parent as predecessor (the live port's shape). */
function ports(b: Board): DevReviewPorts {
  return {
    write: true, now: () => new Date(AT),
    writeCriterion: () => false,
    addFollowUp: (fu: FuCell) => {
      if (b.cells.has(fu.id)) return 'exists';
      const predecessors = fu.parent ? [fu.parent] : [];
      b.cells.set(fu.id, { id: fu.id, title: fu.title, status: 'yellow', priority: 'P2', updatedAt: new Date(AT).toISOString(), predecessors });
      b.added.push({ id: fu.id, predecessors });
      return 'added';
    },
    fusOf: (parent) => [...b.cells.keys()].filter((id) => id.startsWith(`${parent}-FU-`) && id.length === parent.length + 12),
    appendEvidence: () => true,
    record: (row) => { b.ledger.push(row); },
  };
}

async function preImpl(b: Board, cell: string, edges: readonly string[]): Promise<string> {
  const { policy } = loadDevReviewPolicy();
  const h = createDevReviewHandlers({ ports: ports(b), policy });
  const requirements = [{ id: 'R1', text: `${cell} must`, classification: 'must' as const }, ...edges.map((t, i) => ({ id: `E${i + 1}`, text: t, classification: 'edge' as const }))];
  const split = await h['dev-review-split']!({ input: { cell, requirements }, outputs: {} } as never);
  const open = await h['dev-review-open-fu']!({ input: {}, outputs: { 'core-edge': { result: (split as { result: unknown }).result } } } as never);
  return String(open.outcome);
}

function claim(b: Board, seat: string): { code: number; cell?: string } {
  const r = workNext(seat, {
    now: () => AT, version: '9.9.9', cells: () => [...b.cells.values()], scopeOf: () => 'TC', lastActiveMs: () => AT, // every hand is active now: a claimed cell stays its holder's
    isCoordinator: (s) => s === 'TC', isJudge: () => false, requireDoneWhen: () => false,
    swap: (id, input) => {
      const c = b.cells.get(id);
      if (!c) return { outcome: 'missing' };
      if ((c.owner ?? null) !== input.expectedOwner) return { outcome: 'lost' };
      b.cells.set(id, { ...c, owner: input.to ?? undefined, updatedAt: new Date(AT).toISOString() });
      return { outcome: 'swapped' };
    },
  });
  return r.code === 0 ? { code: 0, cell: r.cell.id } : { code: r.code };
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const loaded = loadDevReviewPolicy();
  if (loaded.source !== 'yaml') return fail('policy-unreadable', loaded.error ?? 'dev-review.yaml not read');
  const rows: Array<Record<string, unknown>> = [];
  for (let k = 0; k < 5; k++) {
    const seed = (ctx.seed + k) >>> 0;
    const words = WORDS[seed % WORDS.length]!;
    const parent = `SIM-FU1-${seed.toString(36).toUpperCase()}`;
    const edges = [`엣지(FU): ${words} 화면 문구`, `실패 경로: ${words} 쓰기 실패`, `엣지(FU): ${words} 재기동`];
    // E1 — an FU cell (judge id form) with edges of its own opens none
    const b1: Board = { cells: new Map(), added: [], ledger: [] };
    const fuCell = fuId(parent, 'earlier edge');
    b1.cells.set(fuCell, { id: fuCell, title: `${parent} — earlier edge`, status: 'yellow', updatedAt: new Date(AT - 600_000).toISOString(), predecessors: [parent] });
    await preImpl(b1, fuCell, edges.map((e) => `${e} (of the FU)`));
    if (b1.added.length !== 0) return fail('fu-of-fu', `seed ${seed}: FU cell ${fuCell} opened ${b1.added.map((a) => a.id).join(',')}`);
    // E2 — the parent with three edges opens exactly one FU, the first edge's id, parent as predecessor
    const b2: Board = { cells: new Map(), added: [], ledger: [] };
    b2.cells.set(parent, { id: parent, title: `${parent} — ${words}`, status: 'yellow', priority: 'P0', updatedAt: new Date(AT - 3_600_000).toISOString() });
    const exit2 = await preImpl(b2, parent, edges);
    const want = fuId(parent, edges[0]!);
    if (exit2 !== 'split') return fail('parent-not-split', `seed ${seed}: pre-impl → ${exit2} (want split)`);
    if (JSON.stringify(b2.added) !== JSON.stringify([{ id: want, predecessors: [parent] }])) return fail('one-fu-with-parent', `seed ${seed}: ${JSON.stringify(b2.added)} (want [{id:${want},predecessors:[${parent}]}])`);
    // E3 — a parent that already has an FU: pre-impl opens none, post-impl with two edge FUs opens none
    await preImpl(b2, parent, [`엣지(FU): ${words} 다른 엣지`]);
    const post: PostImplResult = { outcome: 'fu', cell: parent, pr: 1000 + seed, head: 'a'.repeat(40), predicted: 'sign', why: 'edges unmet', line: '[post-impl@1] fu',
      fus: [`엣지(FU): ${words} post A`, `엣지(FU): ${words} post B`].map((t) => ({ id: fuId(parent, t), title: `${parent} — ${t}`, text: t, parent })) };
    await createDevReviewHandlers({ ports: ports(b2), policy: loaded.policy })['dev-review-record-post']!({ input: {}, outputs: { check: { result: post } } } as never);
    if (b2.added.length !== 1) return fail('parent-second-fu', `seed ${seed}: ${b2.added.length} FUs on ${parent} (want 1)`);
    const skipRow = b2.ledger.find((r) => r.unit === 'post-impl' && r.outcome === 'fu' && Array.isArray(r.skipped));
    if (!skipRow || !String(skipRow.why ?? '').includes(`parent already has FU ${want}`)) return fail('skip-not-recorded', `seed ${seed}: ${JSON.stringify(b2.ledger.filter((r) => r.unit === 'post-impl'))}`);
    // E4 — the board: the FU waits for its parent
    const first = claim(b2, 'TC-H-1');
    const second = claim(b2, 'TC-H-2');
    if (first.code !== 0 || first.cell !== parent) return fail('parent-not-first', `seed ${seed}: TC-H-1 → ${JSON.stringify(first)}`);
    if (second.code !== 3) return fail('fu-before-parent', `seed ${seed}: TC-H-2 → ${JSON.stringify(second)} (want exit 3 — FU ${want} waits for ${parent})`);
    b2.cells.set(parent, { ...b2.cells.get(parent)!, status: 'green' });
    const third = claim(b2, 'TC-H-2');
    if (third.code !== 0 || third.cell !== want) return fail('fu-not-after-parent', `seed ${seed}: after ${parent} green TC-H-2 → ${JSON.stringify(third)} (want ${want})`);
    rows.push({ seed, parent, fu: want, fuOfFu: b1.added.length, fus: b2.added.length, beforeParent: second.code, afterParent: third.cell });
  }
  ctx.recorder.event('dev-review-fu-one', { rows });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DEV-REVIEW-FU-ONE',
  title: 'dev-review opens at most one FU per parent (parent as predecessor) · an FU cell opens none · the FU is not offered before its parent is done',
  run,
}];
