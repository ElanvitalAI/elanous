// JUDGE-SIGN-BUDGET-REFUSAL-CACHE (0.4.17 P0 · OP 12-16 01:2x). The 12-16 00:28–00:52 KST judge-butler tick refused 169 cells,
// left 413 «틱 서명 예산 소진 — 다음 틱», signed 0 (queue 725 · median wait 597 min · greens 1/h): every tick re-judged the same
// cells on the same inputs («Complete review_core» 62 · «Complete core» 36 · «Complete sim» 16 — reasons naming no item) and the
// cells whose receipts had just arrived sat behind them past the sign deadline. Scene (test universe · the SAME runTick as live ·
// the butler's real memory under a temp root · agent.yaml policies in force · fakes only at the port boundary: the checklist read,
// the PR facts read and the criterion LLM, each read costing tick-clock time):
//   C1 · tick 2 carries the 200 unchanged refusals with their tick-1 reasons — no read, no judgment, no budget;
//   C2 · the 5 cells with a new scene receipt are judged first — before carried ones and before refusals past the policy age — and
//        signed inside a budget of 20 judgments (the same world with the cache off signs 0 and defers them);
//   C3 · no refusal row is a bare «Complete <slot>»: review_core names the PR heads without the clear r1 review;
//   E1 · past refusal_cache_max_age_min the carried refusals are judged again — a receipt outside the tracked inputs (a PR comment
//        summary) signs then · the tick KPI line carries «refusals carried N (oldest M min)»;
//   U1 · 200 unchanged refused cells ⊕ 5 cells with a new scene receipt · budget for 20 → the 5 signed, the 200 carried with reasons.
// No shadow mode.
import { spyOn } from 'bun:test';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runTick, type ButlerPorts, type ButlerView, type TickReport } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { refusalCarryLine } from '../../../kit/judge-refusal-cache/index.js';
import * as sceneReads from '../../../kit/principles-lint/core-edge-proof.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import type { SimSummaryIn } from '../../../kit/requirement-judge/sim-evidence.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
/** The judge butler's shipped agent.yaml policies (the tick runs under them, as live). */
const shippedPolicies = (): Readonly<Record<string, number>> =>
  lintAgentDir(join(REPO, 'graphs', 'loop-agents', 'judge-butler'), { triggersDir: join(REPO, 'graphs', 'triggers') }).compiled?.policies ?? {};
const SCENE = 'GOAL-JUDGE-SIGN-BUDGET-REFUSAL-CACHE-PROOF';
const REF = `supervisors/${SCENE}`;
const T0 = Date.parse('2026-12-15T15:28:00.000Z'); // 00:28 KST — the tick the cell was written from
const READ_MS = 15_000;                            // one port read (checklist · PR facts) under HQ load
const JUDGE_ROOM = 20;                              // the sign window: 20 judgments
const REFUSED = 200; const NEW = 5;
const head = (pr: number): string => (pr.toString(16).padStart(8, '0') + 'c0ffee').repeat(4).slice(0, 40);
const proof = { kind: 'sim', ref: REF, status: 'exists' } as const;
/** The comparison this scene's own answer hangs on, as it stands below. */
const READ_LINE = "if (rCarried.length !== REFUSED) fails.push(`U1/C1: ${rCarried.length}/${REFUSED} R cells carried`);";
/** One contract per cell: a row three cells share is not signed. */
const contractFor = (pr: number): GoalContract => ({
  contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim: 'carried refusals spend no signing budget', security4: 'none', proof }],
  edges: [{ id: 'E1', case: `an aged refusal is judged again (PR ${pr})`, expect: 'pinned', proof }],
  universe: [{ id: 'U1', universe: 'test', event: `200 unchanged refusals and 5 new scene receipts (PR ${pr})`, proof }],
});
const passRow = (engine: 'legacy' | 'graph', seed: number) => ({ world: 'supervisors', scenario: SCENE, engine, seed, expected: 'green', actual: 'pass', verdict: 'pass', diffFirstLine: null, observedReason: null, dir: 'd', wallMs: 1 });
/** The 5-seed × 2-engine receipt of a PR head («<pr>-<head12>-s<seed>-<scene>»). */
const receipt = (pr: number): SimSummaryIn[] => [1, 2, 3, 4, 5].map(seed =>
  ({ runId: `${pr}-${head(pr).slice(0, 12)}-s${seed}-${SCENE}`, summary: { scenarios: [passRow('legacy', seed), passRow('graph', seed)] } }) as unknown as SimSummaryIn);

interface World { tick(room: number | null): Promise<TickReport>; advance(min: number): void; arrive(prs: readonly number[]): void; comment(pr: number): void;
  cells: Map<string, CellIn>; memory: ReturnType<typeof fileMemory> }

/** R-001…R-200: landed, scenes pass, r1 core review not clear (the 12-16 «Complete review_core» shape) · N-1…N-5: review clear,
 *  no scene receipt yet · P-1: review clear, its receipt will come only as a PR comment (outside the tracked inputs). The N cells
 *  sit at seeded places in the board order (the order the plan walks). */
function world(root: string, seed: number, override: Readonly<Record<string, number>> = {}): World {
  mkdirSync(root, { recursive: true });
  const cells = new Map<string, CellIn>(); const facts = new Map<number, PrFacts>();
  const disk: SimSummaryIn[] = []; const comments = new Map<number, SimSummaryIn[]>();
  const add = (id: string, pr: number, reviewCoreClear: boolean) => {
    const h = head(pr);
    cells.set(id, { id, title: id, status: 'yellow', owner: 'SIM-H-01', evidence: `#${pr} merged`, doneCriterion: 'the scene passes on the landed head',
      contract: contractFor(pr), updatedAt: new Date(T0).toISOString(), updatedBy: 'SIM-H-01' });
    facts.set(pr, { pr, merged: true, landedHead: h, files: ['src/judge-butler/body.ts', 'src/judge-butler/judge-tick-complete.sim.test.ts'], securityFindings: [],
      binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, reviewCoreClear, securityClear: true,
      receipt: { head: h, dir: `PREGATE-GREEN/${pr}-${h.slice(0, 12)}-simhost`, focusedFiles: 1, focused: { pass: 9, fail: 0 }, grade: 'L2', focusedExit: 0, focusedList: ['src/judge-butler/judge-tick-complete.sim.test.ts'] } });
  };
  const newAt = new Set([1, 2, 3, 4, 5].map(i => (i * 37 + seed * 53) % (REFUSED + NEW)));
  for (let i = 0, r = 0, n = 0; i < REFUSED + NEW; i++) {
    if (newAt.has(i) && n < NEW) { n++; add(`N-${n}`, 46900 + n, true); } else { r++; add(`R-${String(r).padStart(3, '0')}`, 46000 + r, false); disk.push(...receipt(46000 + r)); }
  }
  add('P-1', 46990, true);
  let clock = T0; let nowMs = T0;
  const memory = fileMemory(root);
  const read = () => { clock += READ_MS; };
  const ports: ButlerPorts = {
    memory, merged: new Set(facts.keys()), clockMs: () => clock,
    sign(id, evidence, expected, attribution) {
      const c = cells.get(id)!;
      if (c.status !== expected.status || c.evidence !== expected.evidence) throw new Error('snapshot moved');
      cells.set(id, { ...c, status: 'green', evidence, updatedBy: attribution.decidedBy });
    },
    readCell: id => cells.get(id) ?? null,
    freshFacts: c => { read(); return new Map([...facts].filter(([pr]) => (c.evidence ?? '').includes(`#${pr}`))); },
    decomposeCriterion: async (_id, text) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
    // The reader of a scene answers with a line of it that measures; the reader of a promise with its evidence.
    judgeCriterion: async input => input.sceneReview ? { trusted: true, policyVersion: 'sim', requirements: input.requirements.map(q => ({ id: q.id, classification: 'must' as const, fulfilled: true, evidenceIds: ['SCENE'], reason: READ_LINE })) } : ({ trusted: true, policyVersion: 'sim', requirements: input.requirements.map(q => ({ id: q.id, classification: 'must' as const, fulfilled: true, evidenceIds: [input.evidence[0]!.id], reason: 'seeded' })) }),
    simSummaries: () => disk,
    prSimSummaries: pr => comments.get(pr) ?? [],
    // the scene module as committed at the receipt head = this checkout's file (the fixture heads carry this tree)
    simSourceAt: (_head, path) => readFileSync(join(REPO, path), 'utf8'),
    expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
  };
  const policies = { ...shippedPolicies(), ...override };
  return {
    cells, memory,
    async tick(room) {
      clock = nowMs;
      const deadline = room === null ? null : clock + room;
      const view: ButlerView = { now: new Date(nowMs), version: '0.4.17', build: 'b'.repeat(40), cells: [...cells.values()], prFacts: facts, holds: [], blocks: [], hands: [],
        signDeadlineMs: deadline, workDeadlineMs: deadline === null ? null : deadline + 60_000 };
      return withPolicies(policies, () => runTick(view, ports));
    },
    advance(min) { nowMs += min * 60_000; },
    arrive(prs) { for (const pr of prs) disk.push(...receipt(pr)); },
    comment(pr) { comments.set(pr, receipt(pr)); },
  };
}

/** One judgment = the action door's PR facts read ⊕ the sign path's own read (a sign reads once more before it writes). */
const ROOM_MS = JUDGE_ROOM * 2 * READ_MS;
const isNew = (id: string) => id.startsWith('N-');
const isR = (id: string) => id.startsWith('R-');
const bare = (why: string) => /^Complete [a-z_ ]+$/u.test(why.trim());

export const simWorldScenarios: SimWorldScenario[] = [{
  id: SCENE,
  title: 'Judge butler: unchanged refusals carried with reasons · new receipts judged first and signed inside the budget',
  async run(ctx) {
    // The scene files of this checkout do not change while the scene runs. An installed version is checked once for a round; here one check holds
    // for the scene. Without it every cell checks about 20,000 files again, and the run is ended at its limit.
    const kept = sceneReads.sceneReadCache(() => true), once = spyOn(sceneReads, 'sceneReadCache').mockImplementation(() => kept);
    try { return await scene(ctx); } finally { once.mockRestore(); }
  },
}];

async function scene(ctx: Parameters<SimWorldScenario['run']>[0]): ReturnType<SimWorldScenario['run']> {
    const fails: string[] = [];
    const seed = ctx.seed;
    const maxAgeMin = shippedPolicies().refusal_cache_max_age_min;
    if (!(typeof maxAgeMin === 'number' && maxAgeMin > 0)) return { ok: false, diff: `agent.yaml policies.refusal_cache_max_age_min not set: ${String(maxAgeMin)}` };
    const nPrs = [1, 2, 3, 4, 5].map(n => 46900 + n);

    // ── tick 1 (no deadline) — every cell judged once · C3: every refusal names its item ──
    const a = world(join(ctx.universeRoot, 'after'), seed);
    const t1 = await a.tick(null);
    const r1 = new Map(t1.signRefused.map(x => [x.cell, x.why]));
    if (t1.signed.length) fails.push(`tick 1 signed ${t1.signed.join(',')} (nothing is signable yet)`);
    const rWhy = [...r1].filter(([c]) => isR(c));
    if (rWhy.length !== REFUSED) fails.push(`tick 1 refused ${rWhy.length}/${REFUSED} R cells`);
    const bares = t1.signRefused.filter(x => bare(x.why));
    if (bares.length) fails.push(`C3: ${bares.length} bare refusal rows, e.g. ${JSON.stringify(bares[0])}`);
    const sample = r1.get('R-001') ?? '';
    if (!/^Complete review_core — missing r1 core review clear on #46001@[0-9a-f]{12}$/u.test(sample)) fails.push(`C3: R-001 reason ${JSON.stringify(sample)}`);
    for (const id of ['N-1', 'P-1']) if (!/^시뮬 영수 미충족/u.test(r1.get(id) ?? '')) fails.push(`tick 1 ${id}: ${JSON.stringify(r1.get(id) ?? null)} (no scene receipt yet)`);
    if (t1.refusalCache?.written !== REFUSED + NEW + 1) fails.push(`tick 1 cache rows ${t1.refusalCache?.written} (want ${REFUSED + NEW + 1})`);

    // ── tick 2 (+30 min · budget for 20 judgments): 5 new scene receipts · P-1's receipt only as a PR comment ──
    a.advance(30); a.arrive(nPrs); a.comment(46990);
    const t2 = await a.tick(ROOM_MS);
    const carried = t2.signRefused.filter(x => x.carriedMin !== undefined);
    const signedNew = t2.signed.filter(isNew).sort();
    if (JSON.stringify(signedNew) !== JSON.stringify(['N-1', 'N-2', 'N-3', 'N-4', 'N-5'])) fails.push(`U1/C2: tick 2 signed ${JSON.stringify(t2.signed)} (want the 5 new-receipt cells)`);
    const rCarried = carried.filter(x => isR(x.cell));
    if (rCarried.length !== REFUSED) fails.push(`U1/C1: ${rCarried.length}/${REFUSED} R cells carried`);
    const lost = rCarried.filter(x => x.why !== r1.get(x.cell) || x.carriedMin !== 30);
    if (lost.length) fails.push(`C1: carried rows lost their tick-1 reason/age: ${JSON.stringify(lost.slice(0, 2))}`);
    if (!carried.some(x => x.cell === 'P-1')) fails.push('C1: P-1 (a comment receipt is not a tracked input) not carried before its age');
    const starved = t2.notSigned.filter(x => isNew(x.cell));
    if (starved.length) fails.push(`C2: new-receipt cells not signed: ${JSON.stringify(starved)}`);
    if (t2.refusalCache?.carried !== REFUSED + 1 || t2.refusalCache.oldestCarriedMin !== 30 || t2.refusalCache.changedBy.scene !== NEW)
      fails.push(`E1/C2 stats: ${JSON.stringify(t2.refusalCache ?? null)}`);
    const kpiTail = refusalCarryLine(t2.refusalCache);
    if (kpiTail !== ` · refusals carried ${REFUSED + 1} (oldest 30 min)`) fails.push(`E1 KPI line suffix ${JSON.stringify(kpiTail)}`);

    // ── before (the cache off · same world, same budget): the plan walks the 200 first — the 5 wait, signed 0 (the 12-16 shape) ──
    const b = world(join(ctx.universeRoot, 'before'), seed, { refusal_cache_max_age_min: 0 });
    await b.tick(null);
    b.advance(30); b.arrive(nPrs);
    const b2 = await b.tick(ROOM_MS);
    const bDeferred = b2.notSigned.filter(x => x.why === '틱 서명 예산 소진 — 다음 틱').length;
    if (b2.refusalCache) fails.push('before: the cache must be off at refusal_cache_max_age_min 0');
    if (!(bDeferred > REFUSED / 2)) fails.push(`before: deferred ${bDeferred} (the budget must run out on unchanged refusals)`);

    // ── C2 against aged refusals: past the age every R row is due again — the 5 new receipts still go first ──
    const c = world(join(ctx.universeRoot, 'aged'), seed);
    await c.tick(null);
    c.advance(maxAgeMin + 30); c.arrive(nPrs);
    const c2 = await c.tick(ROOM_MS);
    if (JSON.stringify(c2.signed.filter(isNew).sort()) !== JSON.stringify(['N-1', 'N-2', 'N-3', 'N-4', 'N-5'])) fails.push(`C2: aged refusals ran ahead of new receipts: signed ${JSON.stringify(c2.signed)}`);
    if (!(c2.refusalCache && c2.refusalCache.aged >= REFUSED && (c2.budget?.deferredSigns ?? 0) > 0)) fails.push(`C2: aged ${c2.refusalCache?.aged} · deferred ${c2.budget?.deferredSigns} (the room must end inside the aged ones)`);

    // ── E1: tick 3 of the main world, past the age, no deadline — every carried refusal judged again · P-1 signs on its comment receipt ──
    a.advance(maxAgeMin);
    const t3 = await a.tick(null);
    if (!t3.signed.includes('P-1')) fails.push(`E1: P-1 not signed after its refusal aged (signed ${JSON.stringify(t3.signed)} · ${JSON.stringify(t3.signRefused.find(x => x.cell === 'P-1') ?? null)})`);
    if (t3.refusalCache?.carried !== 0 || (t3.refusalCache?.aged ?? 0) < REFUSED) fails.push(`E1: tick 3 stats ${JSON.stringify(t3.refusalCache ?? null)}`);
    const again = t3.signRefused.filter(x => isR(x.cell));
    if (again.length !== REFUSED || again.some(x => x.carriedMin !== undefined || x.why !== r1.get(x.cell))) fails.push(`E1: R cells re-judged ${again.length} · first ${JSON.stringify(again[0] ?? null)}`);
    if (t3.refusalCache?.written !== REFUSED) fails.push(`E1: tick 3 refreshed ${t3.refusalCache?.written} rows (want ${REFUSED})`);
    if ([...a.cells.values()].filter(x => x.status === 'green').length !== NEW + 1) fails.push('U1: board greens ≠ 5 new + P-1');

    ctx.recorder.event('judge.refusal-cache', {
      tick1: { refused: t1.signRefused.length, written: t1.refusalCache?.written ?? null },
      tick2: { signed: t2.signed, carried: t2.refusalCache?.carried ?? null, oldestMin: t2.refusalCache?.oldestCarriedMin ?? null, changedBy: t2.refusalCache?.changedBy ?? null, kpiTail },
      before: { signed: b2.signed.length, deferred: bDeferred },
      aged: { signed: c2.signed.length, aged: c2.refusalCache?.aged ?? null, deferred: c2.budget?.deferredSigns ?? null },
      tick3: { signed: t3.signed, aged: t3.refusalCache?.aged ?? null, written: t3.refusalCache?.written ?? null },
    });
    return fails.length ? { ok: false, diff: fails.join('\n') } : { ok: true };
}
