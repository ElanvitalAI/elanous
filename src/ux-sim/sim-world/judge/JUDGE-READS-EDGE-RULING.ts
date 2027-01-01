// JUDGE-READS-EDGE-RULING — 12-23: DIRECTOR ruled what the reviews of 205 landed PRs left open an edge case, and not one of their cells got
// free: the judge reads the review and never the ruling. Real: the review ledger and the saved review files, the reader of the decision
// rows, the judge's review reading, its tick and the line it signs with. Seeded: the rows, the cells, their receipts and scene runs.
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runTick, type ButlerPorts, type ButlerView } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { gitAt, SMART_MERGE_IDENTITY } from '../../../git-fs/smart-run.js';
import { proofsFile, writeProofRecord, type CellProof } from '../../../kit/cell-proof/index.js';
import { namedSceneGreen } from '../../../kit/cell-proof/named-scene.js';
import { parseGoalContract } from '../../../kit/goal-contract/index.js';
import { contractReviewAtLanded } from '../../../kit/requirement-judge/contract-review.js';
import { edgeRuling } from '../../../kit/requirement-judge/edge-ruling.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import type { SimSummaryIn } from '../../../kit/requirement-judge/sim-evidence.js';
import { recordReviewResult } from '../../../kit/stage-ledger/review.js';
import { liveReviewIo } from '../../../kit/stage-ledger/review-live.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { createChecklistSimForwardPort, ensureLiveDebt } from '../../../release-loop/sim-forward-hole.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const SCENE = 'JUDGE-READS-EDGE-RULING', VERSION = '9.9.32';
const T0 = Date.parse('2026-12-23T06:00:00.000Z'), RULED = '2026-12-23T05:20:26Z', LATER = '2026-12-23T05:56:53Z', REVIEWED = '2026-12-23T04:00:00.000Z';
const OPEN = 'The cache reads an entry that has no office.', PROOF = 'The scene writes the value it expects by itself.';
const proof = { kind: 'sim', ref: `judge/${SCENE}`, status: 'exists' } as const;

type Measured = 'green' | 'red-on-main' | 'green-without-the-change' | 'before-the-landing' | 'not-sealed' | 'not-measured';
export interface Case {
  readonly cell: string; readonly signs: boolean; readonly findings?: readonly Record<string, unknown>[]; readonly security?: readonly string[]; readonly at?: string; readonly ledger?: true;
  /** More fields of the saved review (the first round and its gate). */
  readonly saved?: Readonly<Record<string, unknown>>;
  /** What the cell promises, when that matters. */
  readonly promise?: string;
  /** The security word of its core row (default: none). */
  readonly word?: 'secret' | 'authz' | 'data-loss' | 'unknown';
  /** What its refusal says, when that matters. */
  readonly refusal?: string;
  /** The findings that the signature leaves to follow-up cells of the board. */
  readonly left?: readonly string[];
  /** What the signature says (default: one edge case). */
  readonly says?: readonly string[];
  /** Scenes that every PROOF-OK row of the case names, each with what the store of scene proofs holds about it, oldest first. */
  readonly named?: readonly (readonly Measured[])[];
  /** What stands behind each scene name in the row: the whole word is the name. */
  readonly written?: string;
  /** The decision rows: what is written, for which head, by whom. */
  readonly rows: readonly (readonly [kind: string, head: 'this' | 'other', by?: string, at?: string])[];
}
const ruled = ['EDGE', 'this'] as const, sorted = ['PROOF-OK', 'this'] as const, doubt = ['PROOF-OPEN', 'this', 'a-reviewer'] as const;
const EDGE = ` 엣지로 넘긴 지적 1건(DIRECTOR 행 ${RULED})`, FIXED = ` 고쳐진 지적 1건, 증명은 DIRECTOR 가 읽음(행 ${RULED})`;
/** The reviewer of this head answered «fixed», and the scene it names is registered nowhere. */
const fixed = { text: OPEN, class: 'core', fixed: true } as const;
const weak = { text: '증명 부족: the scene never enters through the shipped entry.', class: 'core' } as const, WEAK = ` 증명이 약하다는 지적 1건, 장면 judge/NAMED-`;
const CASES: readonly Case[] = [
  { cell: 'RULED', signs: true, rows: [ruled, sorted] },
  { cell: 'RULED-LEDGER', signs: true, ledger: true, rows: [ruled, sorted] },
  { cell: 'NO-RULING', signs: false, rows: [sorted] },
  { cell: 'OTHER-HEAD', signs: false, rows: [['EDGE', 'other'], sorted] },
  { cell: 'NOT-DIRECTOR', signs: false, rows: [['EDGE', 'this', 'OP'], sorted] },
  { cell: 'SECURITY', signs: false, security: ['A token is written to the log.'], rows: [ruled, sorted] },
  { cell: 'SECURITY-KIND', signs: false, findings: [{ text: OPEN, class: 'core', category: 'auth' }], rows: [ruled, sorted] },
  { cell: 'DOUBTS-PROOF', signs: false, findings: [{ text: PROOF, class: 'core' }], rows: [ruled, doubt] },
  { cell: 'DOUBT-STAYS', signs: false, findings: [{ text: PROOF, class: 'core' }], rows: [ruled, doubt, sorted] },
  { cell: 'DOUBT-ANSWERED', signs: true, findings: [{ text: PROOF, class: 'core' }], rows: [ruled, doubt, ['PROOF-OK', 'this', 'DIRECTOR', LATER]] },
  { cell: 'DOUBT-AFTER', signs: false, findings: [{ text: PROOF, class: 'core' }], rows: [ruled, sorted, ['PROOF-OPEN', 'this', 'a-reviewer', LATER]] },
  { cell: 'ANSWERED-BY-MAKER', signs: false, findings: [{ text: PROOF, class: 'core' }], rows: [ruled, sorted, ['PROOF-OPEN', 'this', 'a-reviewer', LATER], ['PROOF-OK', 'this', 'OP', '2026-12-23T05:58:00Z']] },
  { cell: 'UNFINISHED', signs: false, findings: [{ text: '새 기능 미완: the new reader is called by nothing.', class: 'core' }], rows: [ruled, sorted] },
  { cell: 'NOT-SORTED', signs: false, rows: [ruled] },
  { cell: 'SORTED-BY-MAKER', signs: false, rows: [ruled, ['PROOF-OK', 'this', 'OP']] },
  { cell: 'REVIEWED-LATER', signs: false, at: '2026-12-23T05:40:00.000Z', rows: [ruled, sorted] },
  { cell: 'FIXED', signs: true, findings: [fixed], rows: [sorted], says: [FIXED] },
  { cell: 'FIXED-LEDGER', signs: true, ledger: true, findings: [fixed], rows: [sorted], says: [FIXED] },
  { cell: 'FIXED-BESIDE-EDGE', signs: true, findings: [fixed, { text: PROOF, class: 'core' }], rows: [ruled, sorted], says: [EDGE, FIXED] },
  { cell: 'FIXED-BESIDE-OPEN', signs: false, findings: [fixed, { text: PROOF, class: 'core' }], rows: [sorted] },
  { cell: 'FIXED-NOT-READ', signs: false, findings: [fixed], rows: [ruled] },
  { cell: 'FIXED-READ-BY-MAKER', signs: false, findings: [fixed], rows: [['PROOF-OK', 'this', 'OP']] },
  { cell: 'FIXED-OTHER-HEAD', signs: false, findings: [fixed], rows: [['PROOF-OK', 'other']] },
  { cell: 'FIXED-DOUBTED', signs: false, findings: [fixed], rows: [sorted, ['PROOF-OPEN', 'this', 'a-reviewer', LATER]] },
  { cell: 'FIXED-SECURITY-KIND', signs: false, findings: [{ ...fixed, category: 'auth' }], rows: [sorted] },
  { cell: 'FIXED-UNFINISHED', signs: false, findings: [{ ...fixed, text: '새 기능 미완: the new reader is called by nothing.' }], rows: [sorted] },
  { cell: 'WEAK-SCENE', signs: true, findings: [weak], rows: [sorted], named: [['green']], says: [WEAK] },
  { cell: 'WEAK-SCENE-LEDGER', signs: true, ledger: true, findings: [weak], rows: [sorted], named: [['green']], says: [WEAK] },
  { cell: 'WEAK-NOT-CORE', signs: true, findings: [{ ...weak, class: 'edge' }], rows: [sorted], named: [['green']], says: [WEAK] },
  { cell: 'WEAK-BESIDE-EDGE', signs: true, findings: [weak, { text: OPEN, class: 'core' }], rows: [ruled, sorted], named: [['green']], says: [EDGE, WEAK] },
  { cell: 'WEAK-REPAIRED-SCENE', signs: true, findings: [weak], rows: [sorted], named: [['green-without-the-change', 'green', 'not-measured']], says: [WEAK] },
  { cell: 'WEAK-NO-SCENE-NAMED', signs: false, findings: [weak], rows: [ruled, sorted] },
  { cell: 'WEAK-NO-MEASUREMENT', signs: false, findings: [weak], rows: [ruled, sorted], named: [[]] },
  { cell: 'WEAK-ONLY-TRIED', signs: false, findings: [weak], rows: [ruled, sorted], named: [['not-measured']] },
  { cell: 'WEAK-RED-ON-MAIN', signs: false, findings: [weak], rows: [ruled, sorted], named: [['red-on-main']] },
  { cell: 'WEAK-RED-SINCE', signs: false, findings: [weak], rows: [ruled, sorted], named: [['green', 'red-on-main']] },
  { cell: 'WEAK-GREEN-WITHOUT-THE-CHANGE', signs: false, findings: [weak], rows: [ruled, sorted], named: [['green-without-the-change']] },
  { cell: 'WEAK-BEFORE-THE-LANDING', signs: false, findings: [weak], rows: [ruled, sorted], named: [['before-the-landing']] },
  { cell: 'WEAK-NOT-SEALED', signs: false, findings: [weak], rows: [ruled, sorted], named: [['not-sealed']] },
  { cell: 'WEAK-ONE-OF-TWO', signs: false, findings: [weak], rows: [ruled, sorted], named: [['green'], ['red-on-main']] },
  { cell: 'WEAK-OTHER-HEAD', signs: false, findings: [weak], rows: [['PROOF-OK', 'other']], named: [['green']] },
  { cell: 'WEAK-READ-BY-MAKER', signs: false, findings: [weak], rows: [['PROOF-OK', 'this', 'OP']], named: [['green']] },
  { cell: 'WEAK-DOUBTED', signs: false, findings: [weak], rows: [sorted, ['PROOF-OPEN', 'this', 'a-reviewer', LATER]], named: [['green']] },
  { cell: 'WEAK-REVIEWED-LATER', signs: false, at: '2026-12-23T05:40:00.000Z', findings: [weak], rows: [sorted], named: [['green']] },
  { cell: 'WEAK-SECURITY', signs: false, findings: [weak], security: ['A token is written to the log.'], rows: [sorted], named: [['green']] },
  { cell: 'WEAK-SECURITY-KIND', signs: false, findings: [{ ...weak, category: 'auth' }], rows: [sorted], named: [['green']] },
  { cell: 'WEAK-BESIDE-SECURITY-KIND', signs: false, findings: [weak, { text: OPEN, class: 'edge', category: 'auth' }], rows: [sorted], named: [['green']] },
  { cell: 'WEAK-LONGER-NAME', signs: false, findings: [weak], rows: [sorted], named: [['green']], written: '.old' },
  { cell: 'WEAK-BESIDE-OPEN', signs: false, findings: [weak, { text: OPEN, class: 'core' }], rows: [sorted], named: [['green']] },
  { cell: 'UNFINISHED-SCENE', signs: false, findings: [{ text: '새 기능 미완: the new reader is called by nothing.', class: 'core' }], rows: [ruled, sorted], named: [['green']] },
  { cell: 'WEAK-BESIDE-UNFINISHED', signs: false, findings: [weak, { text: '새 기능 미완: the new reader is called by nothing.', class: 'edge' }], rows: [sorted], named: [['green']] },
  { cell: 'FIXED-REVIEWED-LATER', signs: false, at: '2026-12-23T05:40:00.000Z', findings: [fixed], rows: [sorted] },
];

/** The judge's round over these cells: which ones it signs, and what its line and the board say. */
export const judgeSigns = (id: string, title: string, CASES: readonly Case[]): SimWorldScenario => ({
  id, title,
  async run(ctx) {
    // The follow-up cells of a signed cell are registered on the board of this run, never on the one of the machine: that one refuses a run with its own state folder.
    const before = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    setElanousConfigDir(ctx.universeRoot);
    try { return await play(ctx, CASES); } finally { if (before) setElanousConfigDir(before, source); else resetElanousConfigDir(); }
  },
});

async function play(ctx: Parameters<SimWorldScenario['run']>[0], CASES: readonly Case[]): Promise<Awaited<ReturnType<SimWorldScenario['run']>>> {
    const root = join(ctx.universeRoot, 'judge'), results = join(root, 'review-results'), decisions = join(root, 'decisions.tsv');
    mkdirSync(results, { recursive: true });
    const io = liveReviewIo(root);
    if (!io) throw new Error('liveReviewIo returned null (review stage policy missing)');
    const rows: string[] = [], cells = new Map<string, CellIn>(), facts = new Map<number, PrFacts>(), disk: SimSummaryIn[] = [];
    const repo = join(root, 'repo');
    mkdirSync(repo, { recursive: true });
    const git = (...args: string[]): string => { const r = gitAt(repo)([...SMART_MERGE_IDENTITY, ...args]); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
    const landed = (subject: string): string => { git('commit', '-q', '--allow-empty', '-m', subject); return git('rev-parse', 'HEAD'); };
    git('init', '-q');
    const before = landed('Before every landing');
    CASES.forEach((c, n) => { if (c.named) landed(`The landing of ${c.cell} (#${9_100_001 + n})`); });
    const main = landed('A later landing (#9200001)');
    const measure = (scene: string, how: Measured): void => {
      const run = (green: boolean) => [{ scene, green, crash: false, line: green ? '' : 'expected true, observed false', seconds: 1 }];
      const record = { v: 1, kind: 'proof', cell: 'ANOTHER-CELL', version: '9.9.32', contractHash: 'c', pr: 9_200_001, commit: main, parent: before, main: how === 'before-the-landing' ? before : main, scenes: [scene],
        reverted: ['src/kit/approval.ts'], kept: [], with: run(true), without: run(how === 'green-without-the-change'), onmain: run(how !== 'red-on-main'), cause: '', seconds: 1,
        outcome: how === 'red-on-main' ? 'main-red' : how === 'green-without-the-change' ? 'scene-does-not-measure' : how === 'not-measured' ? 'cannot-measure' : 'proved' } as unknown as CellProof;
      if (how === 'not-sealed') appendFileSync(proofsFile(root), `${JSON.stringify(record)}\n`); else writeProofRecord(root, record);
    };
    CASES.forEach((c, n) => {
      const names = (c.named ?? []).map((_, i) => `judge/NAMED-${n}-${i}`);
      c.named?.forEach((all, i) => all.forEach(how => measure(names[i]!, how)));
      const pr = 9_100_001 + n, head = (n + 1).toString(16).padStart(2, '0').repeat(20), findings = c.findings ?? [{ text: OPEN, class: 'core' }];
      const must = findings.filter(f => f.fixed !== true && f.class !== 'edge').map(f => String(f.text)), verdict = must.length ? 'fail' : 'warn', security = [...c.security ?? []], at = c.at ?? REVIEWED;
      if (c.ledger) {
        if (!io) throw new Error('review stage policy unavailable; cannot record the review');
        const said = recordReviewResult(io, { pr, head, actor: 'REVIEW-LOOP', via: 'review-loop', reviewed: true, reviewer: 'reviewer-a', model: resourceFacts().review.primary, verdict, findings, must, securityFindings: security } as unknown as Parameters<typeof recordReviewResult>[1], new Date(at));
        if (!said.ok) throw new Error(`the review was not recorded: ${JSON.stringify(said)}`);
      } else writeFileSync(join(results, `pr-${pr}-${head.slice(0, 12)}.json`), `${JSON.stringify({ pr, reviewed: true, headCommit: head, at, verdict, mustFix: must, securityFindings: security, findings, ...c.saved })}\n`);
      for (const [kind, of, by = 'DIRECTOR', written = RULED] of c.rows) {
        const named = of === 'this' ? head : 'e'.repeat(40);
        rows.push([written, `REVIEW-${pr}-${kind}`, `@${named.slice(0, 12)} the review left only this${kind === 'PROOF-OK' ? names.map(name => `; scene: ${name}${c.written ?? ''}`).join('') : ''}`, by, by].join('\t'));
      }
      const parsed = parseGoalContract({ contract: 'goal-contract@1', sim: { device: 'judge', status: 'exists' }, core: [{ id: 'C1', claim: c.promise ?? `${c.cell} works`, security4: c.word ?? 'none', proof }],
        edges: [{ id: 'E1', case: `Input number ${n} is refused`, expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event: `Run number ${n} ends`, proof }] });
      if ('error' in parsed) throw new Error(parsed.error);
      cells.set(c.cell, { id: c.cell, title: c.cell, status: 'yellow', owner: 'SIM-H-01', evidence: `#${pr} merged`, doneCriterion: 'the scene passes on the landed head', contract: parsed.value, updatedAt: new Date(T0).toISOString(), updatedBy: 'SIM-H-01' });
      facts.set(pr, { pr, merged: true, landedHead: head, files: ['src/judge-butler/body.ts'], securityFindings: [], binding: { declared: [c.cell], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
        receipt: { head, dir: `PREGATE-GREEN/${pr}-${head.slice(0, 12)}-simhost`, focusedFiles: 1, focused: { pass: 9, fail: 0 }, grade: 'L2', focusedExit: 0, focusedList: ['src/judge-butler/body.ts'] } });
      for (const seed of [1, 2, 3, 4, 5]) disk.push({ runId: `${pr}-${head.slice(0, 12)}-s${seed}-${SCENE}`, summary: { scenarios: (['legacy', 'graph'] as const).map(engine =>
        ({ world: 'judge', scenario: SCENE, engine, seed, expected: 'green', actual: 'pass', verdict: 'pass', diffFirstLine: null, observedReason: null, dir: 'd', wallMs: 1 })) } } as unknown as SimSummaryIn);
    });
    writeFileSync(decisions, `${rows.join('\n')}\n`);
    for (const [pr, f] of facts) {
      const review = contractReviewAtLanded(root, pr, f.landedHead!, { sceneRegistered: () => true, ruling: (n, h) => edgeRuling(n, h, decisions), sceneGreen: (n, scene) => namedSceneGreen(repo, n, scene, () => root) });
      facts.set(pr, { ...f, ...review, securityClear: true });
    }

    const ports: ButlerPorts = {
      memory: fileMemory(root), merged: new Set(facts.keys()), clockMs: () => T0,
      ensureFollowUp: input => { ensureLiveDebt(VERSION, input); },
      sign(id, evidence, _expected, by) { cells.set(id, { ...cells.get(id)!, status: 'green', evidence, updatedBy: by.decidedBy }); },
      readCell: id => cells.get(id) ?? null, runEvidence: () => ({ rc: 0, out: '' }),
      freshFacts: cell => { const pr = Number(/#(\d+)/u.exec(cell.evidence!)![1]); return new Map([[pr, facts.get(pr)!]]); },
      decomposeCriterion: async (_id, text) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
      judgeCriterion: async input => {
        const source = input.evidence[0]?.text ?? '';
        const quote = source.split(/\r?\n/u).map(line => line.trim()).find(line => line.startsWith('return JSON.stringify(signed) === JSON.stringify(want)') && line.includes('told.every(Boolean)'));
        return { trusted: true, policyVersion: 'sim', requirements: input.requirements.map(q => ({ id: q.id, classification: 'must' as const, fulfilled: quote !== undefined, evidenceIds: [input.evidence[0]!.id], reason: quote ? `Measured by ${quote}` : 'scene assertion line missing' })) };
      },
      simSummaries: () => disk, prSimSummaries: () => [], simSourceAt: (_h, path) => readFileSync(join(REPO, path), 'utf8'),
      expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
    };
    const policies = lintAgentDir(join(REPO, 'graphs', 'loop-agents', 'judge-butler'), { triggersDir: join(REPO, 'graphs', 'triggers') }).compiled?.policies ?? {};
    const view: ButlerView = { now: new Date(T0), version: VERSION, cells: [...cells.values()], factsWaiting: [], prFacts: facts, holds: [], blocks: [], hands: [] };
    const report = await withPolicies(policies, () => runTick(view, ports));
    const want = CASES.filter(c => c.signs).map(c => c.cell).sort(), signed = [...report.signed].sort();
    const told = CASES.filter(c => c.signs).map(c => (c.says ?? [EDGE]).every(line => (cells.get(c.cell)!.evidence ?? '').includes(line)));
    // Each finding that a signature leaves open is a cell of the board now, and the signature names it. No other cell was added.
    const board = CASES.some(c => c.left) ? createChecklistSimForwardPort().list(VERSION).items : [];
    const carried = CASES.flatMap((c, n) => (c.left ?? []).map(finding => {
      const own = board.filter(item => item.doneCriterion === finding && item.source?.startsWith(`review of #${9_100_001 + n}@`));
      return own.length === 1 && own[0]!.status !== 'green' && (cells.get(c.cell)!.evidence ?? '').includes(` leaves an edge finding to ${own[0]!.id} `);
    }));
    if (CASES.some(c => c.left)) carried.push(board.length === carried.length);
    const refusals = CASES.filter(c => c.refusal).map(c => report.signRefused.some(row => row.cell === c.cell && row.why.includes(c.refusal!)));
    ctx.recorder.event('judge.edge-ruling', { signed, told, carried, notSigned: report.notSigned });
    return JSON.stringify(signed) === JSON.stringify(want) && told.every(Boolean) && carried.every(Boolean) && refusals.every(Boolean) ? { ok: true }
      : { ok: false, reason: 'the judge read a ruling wrongly', diff: JSON.stringify({ signed, want, told, carried, notSigned: report.notSigned, refused: report.signRefused, evidence: want.map(id => cells.get(id)!.evidence) }).slice(0, 3000) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [judgeSigns(SCENE, "A landed head that DIRECTOR ruled an edge case frees its cell, unless it touches security or the cell's own proof", CASES)];
