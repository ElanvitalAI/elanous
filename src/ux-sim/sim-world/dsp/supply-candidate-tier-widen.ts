// dsp/SUPPLY-CANDIDATE-TIER-WIDEN — the DSP supply refill widens past P0/P1 when they cannot reach the supply line (kit/supply-refill).
// S: 12-11 23:50 KST conductor_queue 2 (line 6) with 7 idle spot hosts · the board held 255 ready cells — measured: P0/P1 fresh 0
//    (carded 209 · excluded-id 345 · landed 156) while 267 P2/unset cells passed every other filter; `priorities: [P0, P1]` skipped
//    all of them as «priority» (1021 per tick).
// Real entry: runSupplyRefill (the DSP tick node `dsp.supply-refill`) over a test-universe state root with the policy file as it
// ships · stand-ins only at the outer edges (clock · board · open-PR list · `git` against origin/main).
// Steps: C1 255 ready P2/unset cells ⊕ 3 P0/P1 · queue 0 → ONE tick → queue ≥ line · the 3 P0/P1 first · the rest from P2 ·
//        OLD the same board with the policy before (one tier P0/P1) → 3 < line (RED) · E1-NO-WIDEN P0/P1 alone reach the line → P2
//        never authored · E2-UNSET no P2 → next-board cells with no priority (tier `none`) fill it · E3-UNTIERED a priority in no
//        tier (P3) stays out as «priority» · E4-STARVE a P0/P1 tier of unpinnable cells (low · no ladder) keeps its own author
//        budget → P2 still fills the line · E5-LIVE-FILES (real tick · conductor ledger rows with files) a pin on a file a live row
//        holds is skipped at authoring (`live-files`) so the tick keeps going instead of losing the goal at the inject lock ·
//        L-TIER a promotable P1 low cell goes in ahead of P2 pins (the ladder runs per tier) · D-DUP a cell on two boards is authored
//        once and the tier's grep set has no duplicates · E2 also: an unset priority is recorded as unset on the real conductor row ·
//        L-TIER-PENDING (real tick · brain) a P1 low cell with no recorded answer is asked first and placed before P2 widens.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { verifyGoal } from '../../../kit/fleet-conductor/index.js';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { contractFromGoal, type GoalContract } from '../../../kit/goal-contract/index.js';
import type { ChecklistItem } from '../../../release-loop/checklist.js';
import { loadRefillPolicy, refillTick, type PinRepo, type PromoteAnswer, type RefillGoal, type RefillPolicy, type RefillResult } from '../../../kit/supply-refill/index.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { runSupplyRefill, supplyLine } from '../../../kit/supply-refill/live.js';
import type { SimWorldScenario } from '../types.js';

const BOARD = 'sim-board';
const NEXT = 'sim-board-next';
const NOW = new Date('2026-12-11T15:00:00Z');

const cell = (id: string, priority: string | undefined, body: string): ChecklistItem => ({
  id, title: `${id} 제목`, status: 'yellow', ...(priority ? { priority } : {}), owner: 'DSP', dispatchKind: 'code', body,
  doneCriterion: `${id} 완료 관찰`, updatedAt: '', updatedBy: 'BRD',
} as ChecklistItem);

/** origin/main as the scene sees it — one file per ready cell (its declared path → a high pin) */
const MAIN: Record<string, string> = Object.fromEntries([
  ...Array.from({ length: 300 }, (_, i) => [`src/kit/tierpool/t${i + 1}.ts`, `export const t${i + 1} = ${i + 1};`]),
  ...Array.from({ length: 300 }, (_, i) => [`src/kit/tierpool/t${i + 1}.test.ts`, `test("t${i + 1}", () => {});`]),
  // one rare identifier, no cell-id word in the path → a low pin (ladder material)
  ['src/kit/qlow/throttle.ts', 'export function qlowThrottleWindow() {}'],
  ['src/kit/qlow/throttle.test.ts', 'test("throttle", () => {});'],
  ['src/kit/tierpool/no-sibling.ts', 'export const noSibling = true;'],
]);
const tree = new Set(Object.keys(MAIN));
const repo: PinRepo = { tree, grepMany: terms => new Map(terms.map(t => [t, Object.entries(MAIN).filter(([, x]) => x.includes(t)).map(([f]) => f)])) };
let n = 0;
const ready = (prefix: string, priority: string | undefined) => cell(`${prefix}-${++n}`, priority, `대상 경로: src/kit/tierpool/t${n}.ts\n작은 수리`);

/** the pure tick with this scene's board · queue 0 · nothing landed / open / in the conductor */
function pureTick(boards: { version: string; items: ChecklistItem[] }[], need: number, policy: RefillPolicy, liveFiles?: string[],
  promotion?: (cell: string, textHash: string) => PromoteAnswer | undefined, out: RefillGoal[] = []): RefillResult {
  return refillTick({ queue: 0, need, idleHosts: 7 }, policy, {
    ...(promotion ? { promotion } : {}),
    boards: () => boards,
    exclusions: () => ({ mainLog: '', openPrCells: new Set(), conductorLive: new Set(), recentlyInjected: new Set(), ...(liveFiles ? { liveFiles } : {}) }),
    repo: () => repo, hot: () => new Set(), clock: () => 0,
    inject: (goals, k) => { out.push(...goals.slice(0, k)); return { ok: true, injected: goals.slice(0, k).map(g => g.id) }; }, recordPins: () => {}, ledgerLine: () => {},
  });
}

/** the real tick (runSupplyRefill) over a fresh test-universe root · queue 0 · 7 idle hosts → its result ⊕ the conductor ledger */
async function realTick(root: string, boards: { version: string; items: ChecklistItem[] }[], brain?: (route: string, prompt: string) => string | null) {
  const pipeline = loadPipelineCheckPolicy();
  const conductor = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(conductor, { recursive: true });
  mkdirSync(join(root, pipeline.run.stateDir), { recursive: true });
  writeFileSync(join(conductor, 'ledger.json'), JSON.stringify({ goals: {} }));
  writeFileSync(join(root, pipeline.run.stateDir, 'last.json'), JSON.stringify({ facts: { at: NOW.toISOString(), measures: { conductor_queue: 0 }, idleHosts: Array.from({ length: 7 }, (_, i) => `synthetic-idle-${i}`) } }));
  const { result } = await runSupplyRefill(root, {
    now: () => NOW, boards: () => boards, openPrs: () => [],
    git: args => args[0] === 'ls-tree' ? Object.keys(MAIN).join('\n') : args[0] === 'log' ? '' : args[0] === 'grep'
      ? Object.entries(MAIN).flatMap(([f, text]) => args.flatMap((a, i) => args[i - 1] === '-e' && text.includes(a) ? [`origin/main:${f}:${a}`] : [])).join('\n') : null,
    setCellBody: () => {}, hotFiles: () => [],
    ...(brain ? { brain: async (route: string, prompt: string) => brain(route, prompt) } : {}),
  });
  const ledger = JSON.parse(readFileSync(join(conductor, 'ledger.json'), 'utf8')) as { goals: Record<string, { status: string; goal: string; contract?: GoalContract; priority?: string; title?: string }> };
  return { result, ledger };
}

function verifyRows(rows: Record<string, { status: string; goal: string; contract?: GoalContract }>): string | null {
  const policy = loadFleetConductorPolicy();
  for (const [id, row] of Object.entries(rows)) {
    if (row.status !== 'verified') return `${id}: unexpected status ${row.status}`;
    const errors = verifyGoal(id, row.goal, policy);
    if (errors.length) return `${id}: entered verified with ${errors.join(' · ')}`;
    if (!row.contract || 'error' in contractFromGoal(row)) return `${id}: ledger contract missing or different from goal text`;
  }
  return null;
}

export async function checkContractlessRefill(root: string): Promise<string | null> {
  const id = 'NO-OWN-CONTRACT';
  const item = cell(id, 'P1', '대상 경로: src/kit/tierpool/t1.ts');
  const newTest = cell('NEW-TEST-PROOF', 'P1', '대상 경로: src/kit/tierpool/no-sibling.ts');
  const { ledger } = await realTick(root, [{ version: BOARD, items: [item, newTest] }]);
  const row = ledger.goals[id];
  if (!row) return `${id}: pinned cell did not enter the conductor`;
  const invalid = verifyRows(ledger.goals);
  if (invalid) return invalid;
  const proof = row.contract?.core[0]?.proof;
  if (row.contract?.edges[0]?.expect !== 'pinned' || proof?.kind !== 'test' || proof.status !== 'new' || proof.ref !== 'src/kit/tierpool/t1.test.ts')
    return `${id}: fallback contract did not pin the sibling test`;
  const universe = row.contract.universe?.[0]?.proof;
  if (universe?.kind !== 'synthetic' || universe.ref !== 'bun test src/kit/tierpool/t1.test.ts')
    return `${id}: fallback synthetic proof did not name the runnable command`;
  const proposed = ledger.goals['NEW-TEST-PROOF']?.contract;
  for (const proof of [proposed?.core[0]?.proof, proposed?.edges?.[0]?.proof]) {
    if (proof?.kind !== 'test' || proof.status !== 'new' || proof.ref !== 'src/kit/tierpool/new-test-proof.test.ts'
      || proof.command !== 'bun test src/kit/tierpool/new-test-proof.test.ts')
      return 'NEW-TEST-PROOF: fallback contract did not pin the proposed test';
  }
  const proposedUniverse = proposed?.universe?.[0]?.proof;
  if (proposedUniverse?.kind !== 'synthetic' || proposedUniverse.ref !== 'bun test src/kit/tierpool/new-test-proof.test.ts')
    return 'NEW-TEST-PROOF: synthetic proof did not name the proposed test command';
  return null;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUPPLY-CANDIDATE-TIER-WIDEN',
  title: 'DSP supply refill widens to the next priority tier (P2 · unset) when P0/P1 cannot reach the supply line',
  async run(ctx) {
    const line = supplyLine(loadPipelineCheckPolicy());
    if (line === null || line < 4) return { ok: false, diff: `pipeline-check supply line unreadable or too small for this scene: ${line}` };
    const policy = loadRefillPolicy();
    if (policy.priority_tiers.length < 2) return { ok: false, diff: `policy priority_tiers has one tier: ${JSON.stringify(policy.priority_tiers)}` };
    n = 0;
    const top = [ready('TOP', 'P0'), ready('TOP', 'P1'), ready('TOP', 'P1')];
    const p2 = Array.from({ length: 200 }, () => ready('READY-P2', 'P2'));
    const unset = Array.from({ length: 55 }, () => ready('READY-NEXT', undefined));
    const invalid = { ...ready('INVALID', 'P0'), doneCriterion: '{{unfilled}}' };
    const boards = [{ version: BOARD, items: [...p2, ...top] }, { version: NEXT, items: unset }];

    // C1 — the real tick (runSupplyRefill · policy file) · queue 0 · 7 idle hosts → queue ≥ line · P0/P1 first · then P2
    ctx.recorder.step('C1');
    const root = join(ctx.universeRoot, 'C1');
    const pipeline = loadPipelineCheckPolicy();
    const conductor = join(root, 'loop-agents', 'fleet-conductor');
    mkdirSync(conductor, { recursive: true });
    mkdirSync(join(root, pipeline.run.stateDir), { recursive: true });
    writeFileSync(join(conductor, 'ledger.json'), JSON.stringify({ goals: {} }));
    writeFileSync(join(root, pipeline.run.stateDir, 'last.json'), JSON.stringify({ facts: { at: NOW.toISOString(), measures: { conductor_queue: 0 }, idleHosts: Array.from({ length: 7 }, (_, i) => `synthetic-idle-${i}`) } }));
    const { result } = await runSupplyRefill(root, {
      now: () => NOW,
      boards: () => [{ version: BOARD, items: [invalid, ...boards[0]!.items] }, boards[1]!],
      openPrs: () => [],
      git: args => args[0] === 'ls-tree' ? Object.keys(MAIN).join('\n') : args[0] === 'log' ? '' : args[0] === 'grep' ? '' : null,
      setCellBody: () => {},
      hotFiles: () => [],
    });
    const ledger = JSON.parse(readFileSync(join(conductor, 'ledger.json'), 'utf8')) as { goals: Record<string, { status: string; goal: string; contract?: GoalContract; priority?: string }> };
    const queued = Object.values(ledger.goals).filter(g => g.status === 'verified');
    ctx.recorder.event('supply.refill', { step: 'C1', status: result.status, injected: result.injected, tiers: result.tiers });
    if (queued.length < line || result.status !== 'filled') return { ok: false, diff: `C1: queue ${queued.length} < line ${line} · ${result.reason}` };
    if (ledger.goals[invalid.id] || !result.lintRefused?.[invalid.id]?.includes('unfilled {{unfilled}}'))
      return { ok: false, diff: `${invalid.id}: verifier refusal did not keep the row out of the queue` };
    const unverified = verifyRows(ledger.goals);
    if (unverified) return { ok: false, diff: unverified };
    if (JSON.stringify(result.injected.slice(0, 3)) !== JSON.stringify(top.map(c => c.id))) return { ok: false, diff: `C1: P0/P1 not first: ${JSON.stringify(result.injected)}` };
    if (!result.injected.slice(3).every(id => id.startsWith('READY-P2-'))) return { ok: false, diff: `C1: the widened goals are not P2 (P2 before unset): ${JSON.stringify(result.injected)}` };
    const t1 = result.tiers?.[1];
    if (!t1?.reached || t1.goals !== line - 3 || result.tiers?.[2]?.reached) return { ok: false, diff: `C1: tier rows ${JSON.stringify(result.tiers)}` };
    if (!result.reason.includes('tiers ')) return { ok: false, diff: `C1: reason carries no tier line: ${result.reason}` };

    // OLD — the same board with the policy before this cell (one tier · P0/P1) → 3 goals < line (the 23:50 reading)
    ctx.recorder.step('OLD');
    const old = pureTick(boards, line, { ...policy, priority_tiers: [['P0', 'P1']] });
    if (old.injected.length !== 3 || (old.skipped['priority'] ?? 0) !== p2.length + unset.length) return { ok: false, diff: `OLD: injected ${old.injected.length} priority-skipped ${old.skipped['priority']}` };

    // E1-NO-WIDEN — P0/P1 alone reach the line → P2 is never reached (no authoring cost behind a met line)
    ctx.recorder.step('E1-NO-WIDEN');
    const many = Array.from({ length: line + 2 }, () => ready('TOP-MANY', 'P0'));
    const e1 = pureTick([{ version: BOARD, items: [...p2, ...many] }], line, policy);
    if (e1.injected.length !== line || !e1.injected.every(id => id.startsWith('TOP-MANY-')) || e1.tiers?.[1]?.reached || e1.tiers?.[1]?.authored)
      return { ok: false, diff: `E1-NO-WIDEN: ${JSON.stringify({ injected: e1.injected, tiers: e1.tiers })}` };

    // E2-UNSET — no P2 cell · next-board cells with no priority (tier «none») fill the line
    ctx.recorder.step('E2-UNSET');
    const e2goals: RefillGoal[] = [];
    const e2 = pureTick([{ version: BOARD, items: top }, { version: NEXT, items: unset }], line, policy, undefined, undefined, e2goals);
    if (e2.injected.length !== line || e2.injected.slice(3).some(id => !id.startsWith('READY-NEXT-'))) return { ok: false, diff: `E2-UNSET: ${JSON.stringify(e2.injected)}` };
    // an unset priority stays unset on the real conductor row and in its goal title (never recorded as P1 · never «undefined»)
    const e2real = await realTick(join(ctx.universeRoot, 'E2'), [{ version: BOARD, items: top }, { version: NEXT, items: unset }]);
    const nextRow = Object.entries(e2real.ledger.goals).find(([id]) => id.startsWith('READY-NEXT-'))?.[1];
    if (e2goals.length !== line || nextRow?.priority !== policy.unset_priority_as || !nextRow.title || nextRow.title.includes('undefined') || !nextRow.title.includes(` ${policy.unset_priority_as} · `))
      return { ok: false, diff: `E2-UNSET: conductor row priority ${nextRow?.priority} · title «${nextRow?.title}»` };

    // E3-UNTIERED — a priority in no tier stays out as «priority»
    ctx.recorder.step('E3-UNTIERED');
    const p3 = Array.from({ length: line }, () => ready('LOW-P3', 'P3'));
    const e3 = pureTick([{ version: BOARD, items: p3 }], line, policy);
    if (e3.injected.length || e3.skipped['priority'] !== p3.length) return { ok: false, diff: `E3-UNTIERED: ${JSON.stringify({ injected: e3.injected, skipped: e3.skipped })}` };

    // E4-STARVE — a whole author budget of unpinnable P0/P1 cells (low · ladder off) → the P2 tier keeps its own budget and fills
    ctx.recorder.step('E4-STARVE');
    const vague = Array.from({ length: policy.author_max_per_tick + 5 }, (_, i) => cell(`VAGUE-${i}`, 'P1', '어딘가 느리다'));
    const noLadder = { ...policy, ladder: { ...policy.ladder, promote: { ...policy.ladder.promote, enabled: false }, allow_low_when_exhausted: false } };
    const e4 = pureTick([{ version: BOARD, items: [...vague, ...p2] }], line, noLadder);
    if (e4.injected.length !== line || !e4.injected.every(id => id.startsWith('READY-P2-')) || e4.tiers?.[0]?.authored !== policy.author_max_per_tick)
      return { ok: false, diff: `E4-STARVE: ${JSON.stringify({ injected: e4.injected, tiers: e4.tiers })}` };

    // E5-LIVE-FILES — live conductor rows (placed · done) already pin the P0/P1 cells' files → the real tick reads them from the
    // conductor ledger, skips those pins at authoring as `live-files` and fills the line from the next tier (before: the goals
    // counted toward the line, the inject lock dropped them, P2 was never reached)
    ctx.recorder.step('E5-LIVE-FILES');
    const held = top.map(c => (c.body ?? '').split('\n')[0]!.replace('대상 경로: ', ''));
    const e5root = join(ctx.universeRoot, 'E5');
    const e5conductor = join(e5root, 'loop-agents', 'fleet-conductor');
    mkdirSync(e5conductor, { recursive: true });
    mkdirSync(join(e5root, pipeline.run.stateDir), { recursive: true });
    writeFileSync(join(e5conductor, 'ledger.json'), JSON.stringify({ goals: Object.fromEntries(held.map((f, i) => [`HELD-${i}`, { id: `HELD-${i}`, status: i ? 'placed' : 'done', files: [f], ...(i ? {} : { pr: 9001 }) }])) }));
    writeFileSync(join(e5root, pipeline.run.stateDir, 'last.json'), JSON.stringify({ facts: { at: NOW.toISOString(), measures: { conductor_queue: 0 }, idleHosts: ['synthetic-idle-0'] } }));
    // the done row's PR 9001 is still open → it holds its file (SUPPLY-LIVE-FILES-DONE-HOLD)
    const e5 = (await runSupplyRefill(e5root, { now: () => NOW, boards: () => boards, openPrs: () => [{ number: 9001, title: 'held', state: 'OPEN' }],
      git: args => args[0] === 'ls-tree' ? Object.keys(MAIN).join('\n') : args[0] === 'log' ? '' : args[0] === 'grep' ? '' : null,
      setCellBody: () => {}, hotFiles: () => [] })).result;
    if (e5.injected.length !== line || e5.injected.some(id => id.startsWith('TOP-')) || e5.skipped['live-files'] !== top.length)
      return { ok: false, diff: `E5-LIVE-FILES: ${JSON.stringify({ injected: e5.injected, skipped: e5.skipped })}` };

    // E6-DONE-RELEASED (SUPPLY-LIVE-FILES-DONE-HOLD) — the same ledger, but the done row's PR is no longer open (merged · closed) →
    // its file is free: that P0/P1 cell is injected, the placed rows still hold theirs (12-12: done rows held forever → 228 promoted
    // pins dropped as live-files · P0/P1 0 goals)
    ctx.recorder.step('E6-DONE-RELEASED');
    rmSync(join(e5root, 'loop-agents', 'dsp'), { recursive: true, force: true });
    writeFileSync(join(e5conductor, 'ledger.json'), JSON.stringify({ goals: Object.fromEntries(held.map((f, i) => [`HELD-${i}`, { id: `HELD-${i}`, status: i ? 'placed' : 'done', files: [f], ...(i ? {} : { pr: 9001 }) }])) }));
    const e6 = (await runSupplyRefill(e5root, { now: () => NOW, boards: () => boards, openPrs: () => [],
      git: args => args[0] === 'ls-tree' ? Object.keys(MAIN).join('\n') : args[0] === 'log' ? '' : args[0] === 'grep' ? '' : null,
      setCellBody: () => {}, hotFiles: () => [] })).result;
    if (!e6.injected.includes(top[0]!.id) || e6.skipped['live-files'] !== top.length - 1)
      return { ok: false, diff: `E6-DONE-RELEASED: ${JSON.stringify({ injected: e6.injected, skipped: e6.skipped })}` };

    // L-TIER — a promotable P1 low cell (recorded brain answer) ⊕ plenty of high P2 pins → the P1 goes in first (its tier's ladder
    // runs before the next tier is authored)
    ctx.recorder.step('L-TIER');
    const lowTop = cell('ZZQ-PRIOR-MISS', 'P1', 'qlowThrottleWindow 이 창을 놓친다');
    const answer = (id: string, textHash: string): PromoteAnswer | undefined => id === lowTop.id
      ? { ok: true, route: 'scene', files: ['src/kit/qlow/throttle.ts'], tests: ['src/kit/qlow/throttle.test.ts'], world: 'dsp', textHash } : undefined;
    const lt = pureTick([{ version: BOARD, items: [lowTop, ...p2] }], line, policy, undefined, answer);
    if (lt.injected[0] !== lowTop.id || lt.injected.length !== line || !lt.ladder?.promoted.includes(lowTop.id))
      return { ok: false, diff: `L-TIER: ${JSON.stringify({ injected: lt.injected, ladder: lt.ladder, pins: lt.pins })}` };

    // L-TIER-PENDING — the same P1 low cell with NO recorded answer (the real tick asks the brain this tick) ⊕ 200 P2 pins → the
    // first pass stops at the tier with pending promotions · the second pass places the promoted P1 before any P2
    ctx.recorder.step('L-TIER-PENDING');
    const asked: string[] = [];
    const lp = await realTick(join(ctx.universeRoot, 'L-TIER-PENDING'), [{ version: BOARD, items: [lowTop, ...p2] }], (route, prompt) => {
      asked.push(route);
      return prompt.includes(`CELL ${lowTop.id}`) ? '{"files": ["src/kit/qlow/throttle.ts"], "tests": ["src/kit/qlow/throttle.test.ts"], "world": "dsp"}' : '{"files": []}';
    });
    if (lp.result.injected[0] !== lowTop.id || !asked.length || Object.values(lp.ledger.goals).filter(g => g.status === 'verified').length < line)
      return { ok: false, diff: `L-TIER-PENDING: ${JSON.stringify({ injected: lp.result.injected, asked: asked.length, reason: lp.result.reason })}` };

    const invalidPromotion = verifyRows(lp.ledger.goals);
    if (invalidPromotion) return { ok: false, diff: invalidPromotion };

    // D-DUP — the same cell id on two boards is authored once and the grep set holds only cells the tier will author
    ctx.recorder.step('D-DUP');
    const greps: string[][] = [];
    const dupRepo: PinRepo = { tree, grepMany: terms => { greps.push([...terms]); return repo.grepMany(terms); } };
    const vagueDup = Array.from({ length: policy.author_max_per_tick }, (_, i) => cell(`VAGUE-DUP-${i}`, 'P1', `vagueDupTerm${i}x 어딘가`));
    const dd = refillTick({ queue: 0, need: line, idleHosts: 7 }, { ...policy, ladder: { ...policy.ladder, allow_low_when_exhausted: false } }, {
      boards: () => [{ version: BOARD, items: vagueDup }, { version: NEXT, items: [...vagueDup, ...p2] }],
      exclusions: () => ({ mainLog: '', openPrCells: new Set(), conductorLive: new Set(), recentlyInjected: new Set() }),
      repo: () => dupRepo, hot: () => new Set(), clock: () => 0,
      inject: (goals, k) => ({ ok: true, injected: goals.slice(0, k).map(g => g.id) }), recordPins: () => {}, ledgerLine: () => {},
    });
    const tier0Terms = greps[0] ?? [];
    if (dd.tiers?.[0]?.authored !== vagueDup.length || tier0Terms.length !== new Set(tier0Terms).size || tier0Terms.filter(t => t.startsWith('vagueDupTerm')).length !== vagueDup.length || dd.injected.length !== line)
      return { ok: false, diff: `D-DUP: ${JSON.stringify({ tiers: dd.tiers, terms: tier0Terms.length, injected: dd.injected.length })}` };
    return { ok: true };
  },
}];
