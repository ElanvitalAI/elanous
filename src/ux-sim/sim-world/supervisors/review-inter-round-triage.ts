// SIM-WORLD supervisors · REVIEW-INTER-ROUND-TRIAGE — GOAL-REVIEW-INTER-ROUND-TRIAGE-PROOF (contract C1 · C2 · E1 · E2 · U1).
// Test universe: the 18 PRs the land train skipped with `round-cap` on 12-08~12-09 (src/kit/review-loop/fixtures/round-cap-1209.json)
// are written back as review-results files into a temporary state root, then read by the REAL reader (readSavedRounds) and judged by
// the REAL triage (triageRound · graphs/policies/review-inter-round.yaml). A capped PR then reaches the REAL green intake
// (createGreenIntake) with the REAL round-cap check (greenIntakeReviewOverCap): it writes ONE prescription row and ONE card per
// PR@head instead of a silent skip; a pass on the head and a DELEGATION row release the cap. LLM 0 · no network · literal expectations.
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fixture from '../../../kit/review-loop/fixtures/round-cap-1209.json';
import { loadInterRoundPolicy, readSavedRounds, triageRound, type InterRoundInput, type RoundVerdict } from '../../../kit/review-loop/inter-round.js';
import { greenIntakeReviewOverCap } from '../../../agent-substrate/self-review-cli.js';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import { createGreenIntake } from '../../../land-graph/train/green-intake.js';
import { fileQueueStore } from '../../../land-graph/train/queue.js';
import { loadLandTrainPolicyFile } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });
const T0 = Date.parse('2026-12-09T04:00:00Z');
const MIN = 60_000; // 출처: one minute in ms (scenario clock unit, not a bound)
const EXPECTED: Partial<Record<RoundVerdict, number>> = { 'security-only': 1, continue: 6, split: 5, prove: 1, 'brain-swap': 2, delegate: 3 };

/** Write a PR's fixture rounds as review-results files (heads made unique per round) — the shape the review door saves. */
function seed(root: string, pr: InterRoundInput): string[] {
  const heads: string[] = [];
  pr.rounds.forEach((r, i) => {
    const head = `${pr.pr.toString(16)}${i}`.padEnd(12, '0') + r.head.padEnd(28, '0').slice(0, 28);
    heads.push(head);
    writeFileSync(join(root, 'review-results', `pr-${pr.pr}-${head.slice(0, 12)}.json`), JSON.stringify({
      pr: String(pr.pr), reviewed: true, headCommit: head, verdict: r.verdict, mustFix: r.mustFix, respondedModel: r.reviewer,
      at: new Date(T0 - (pr.rounds.length - i) * 30 * MIN).toISOString(), reviewedAt: T0 - (pr.rounds.length - i) * 30 * MIN,
      ...(r.diffChars !== undefined ? { reviewInputChars: r.diffChars } : {}), ...(r.diffFiles !== undefined ? { prDiffFiles: r.diffFiles } : {}),
    }));
  });
  if (pr.rejected?.length) writeFileSync(join(root, 'review-results', `triage-${pr.pr}-${heads.at(-1)!.slice(0, 12)}.json`),
    JSON.stringify({ verdict: 'clear', headCommit: heads.at(-1), rejected: pr.rejected.map(text => ({ text, why: 'over-strict' })) }));
  return heads;
}

async function replay(): Promise<SimWorldScenarioOutcome> {
  const root = mkdtempSync(join(tmpdir(), 'sim-inter-round-'));
  try {
    mkdirSync(join(root, 'review-results'));
    const policy = loadInterRoundPolicy();
    const prs = (fixture as { prs: InterRoundInput[] }).prs;
    const counts: Partial<Record<RoundVerdict, number>> = {};
    for (const pr of prs) {
      seed(root, pr);
      const saved = readSavedRounds(pr.pr, root);
      if (saved.rounds.length !== pr.rounds.length) return fail('reader-lost-rounds', { pr: pr.pr, saved: saved.rounds.length, fixture: pr.rounds.length });
      const t = triageRound({ ...pr, ...saved }, policy, new Date(T0));
      if (!t) return fail('no-verdict', pr.pr);
      if (!t.prescription.actor || !t.prescription.verify || Date.parse(t.prescription.due) <= T0) return fail('prescription-row-incomplete', t);
      counts[t.verdict] = (counts[t.verdict] ?? 0) + 1;
    }
    if (JSON.stringify(Object.entries(counts).sort()) !== JSON.stringify(Object.entries(EXPECTED).sort())) return fail('verdict-distribution', { counts, expected: EXPECTED });
    return { ok: true };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

/** C2: a capped PR in the real green intake → one prescription row ⊕ one card; a pass / a DELEGATION on the head releases the cap. */
async function capExecutes(): Promise<SimWorldScenarioOutcome> {
  const root = mkdtempSync(join(tmpdir(), 'sim-inter-round-cap-'));
  try {
    mkdirSync(join(root, 'review-results'));
    const pr = (fixture as { prs: InterRoundInput[] }).prs.find(p => p.pr === 44400)!;
    const six = { ...pr, rounds: [...pr.rounds, ...pr.rounds.slice(0, 2)] };
    const heads = seed(root, six);
    const head = heads.at(-1)!.replace(/^(.{12})/, 'f'.repeat(12)); // a new head after the cap
    if (!greenIntakeReviewOverCap(pr.pr, head, root)) return fail('not-capped', head);
    if (greenIntakeReviewOverCap(pr.pr, head, root, { delegatedHeads: new Set([head]) })) return fail('delegation-did-not-release', head);
    const verdict = triageRound({ pr: pr.pr, ...readSavedRounds(pr.pr, root) }, loadInterRoundPolicy(), new Date(T0));
    const dir = join(root, 'GREEN');
    const receipt = `${pr.pr}-${head.slice(0, 12)}-sim`;
    writePregateReceipt(join(dir, receipt), { pr: pr.pr, head, status: 'LIGHT_PASS_NOT_FULL_GATE' });
    utimesSync(join(dir, receipt, 'receipt.json'), T0 / 1000, T0 / 1000);
    const lp = parseLandTrainPolicy(loadLandTrainPolicyFile());
    const limits = { cap: lp.intake.greenReadmitCap!, tickMs: lp.intake.idleSec * 1000, windowMs: lp.train.receiptMaxAgeMin * MIN };
    const facts = { head, state: 'OPEN', draft: false, roundCap: true, roundVerdict: verdict };
    const rows: Record<string, unknown>[] = [];
    const cards: string[] = [];
    const ledgerFile = join(root, 'train.jsonl');
    const deps = { dir, queue: fileQueueStore(join(root, 'lane.queue')), ledgerFile, now: () => T0, readCurrent: () => facts,
      facts: async () => new Map([[pr.pr, facts]]), ledger: (row: Record<string, unknown>) => { rows.push(row); writeFileSync(ledgerFile, `${JSON.stringify(row)}\n`, { flag: 'a' }); },
      card: (to: string) => { cards.push(to); } };
    await createGreenIntake(deps, limits).sweep();
    await createGreenIntake(deps, limits).sweep();
    const prescribed = rows.filter(r => r.event === 'train.round-cap-verdict');
    if (prescribed.length !== 1 || prescribed[0]!.verdict !== verdict?.verdict || cards.length !== 1) return fail('cap-did-not-execute-verdict', { prescribed, cards });
    return { ok: true };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

/** E1 · E2: scope/edge findings split · the same core finding over brain_swap_same_core_rounds → brain-swap. */
async function edges(): Promise<SimWorldScenarioOutcome> {
  const policy = loadInterRoundPolicy();
  const r = (mustFix: string[]) => ({ head: 'a'.repeat(40), reviewer: 'reviewer-a', verdict: 'fail', mustFix });
  const split = triageRound({ pr: 1, rounds: [r(['`a.ts` drops the cursor when the reply arrives late']), r(['`a.ts` loses the draft on a narrow window under 480px 이하'])] }, policy, new Date(T0));
  if (split?.verdict !== 'split') return fail('E1-not-split', split?.verdict);
  const core = '`ledger.ts` writes the row before the lock is held, so two writers both append the same id';
  const rounds = [r(['`x.ts` another defect']), ...Array.from({ length: policy.brainSwapSameCoreRounds }, () => r([core]))];
  const swap = triageRound({ pr: 2, rounds }, policy, new Date(T0));
  if (swap?.verdict !== 'brain-swap') return fail('E2-not-brain-swap', swap?.verdict);
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REVIEW-INTER-ROUND-TRIAGE-PROOF',
  title: 'Round cap executes the inter-round verdict: 18-PR replay distribution · prescription row and card at the cap · split and brain-swap edges',
  async run() {
    for (const step of [replay, capExecutes, edges]) {
      const out = await step();
      if (!out.ok) return out;
    }
    return { ok: true };
  },
}];
