// Real: the shipped judge round and git reader. Synthetic: two cited landings, their receipts, and the scene reader.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gitAt, SMART_MERGE_IDENTITY } from '../../../git-fs/smart-run.js';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import type { BoardJudgmentInput, SplitJudgment } from '../../../kit/requirement-judge/index.js';
import { sceneCheckLines } from '../../../kit/requirement-judge/scene-check-line.js';
import { reviewSceneRows } from '../../../kit/requirement-judge/scene-row-review.js';
import { gitSceneSourceAt, sceneModule } from '../../../kit/requirement-judge/sim-evidence-scenes.js';
import { assessSimEvidence, type SimSummaryIn } from '../../../kit/requirement-judge/sim-evidence.js';
import type { SimWorldScenario } from '../types.js';

const ID = 'SCENE-IMPROVED-LATER-STILL-COUNTS', SCENE = 'SETTLED-FORMULA-ONE';
const proof = { kind: 'sim', ref: `supervisors/${SCENE}`, status: 'exists' } as const;
const contract: GoalContract = { contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim: 'The result is bound to the head', security4: 'none', proof }],
  edges: [{ id: 'E1', case: 'A different head', expect: 'pinned', proof }],
  universe: [{ id: 'U1', universe: 'test', event: 'Load the review ledger', proof }] };
type Answer = 'quote' | 'not-measured' | 'fails';

/** A stand-in for the brain that answers the scene question with a line that really stands in the source it was given. */
export const quotingReader = async (input: BoardJudgmentInput): Promise<SplitJudgment> => {
  if (!input.sceneReview) throw new Error('only the scene question is asked here');
  // A brain quotes a line that measures. Which lines do is the judge's own rule; a contract row with the word «expect» in it is none.
  const text = input.evidence[0]!.text, [line] = sceneCheckLines(text, 'src/ux-sim/sim-world/supervisors/scene.ts', 'a'.repeat(40), 0, () => null);
  if (!line) throw new Error('the scene has no line that measures');
  return { trusted: true, policyVersion: 'sim', requirements: [{ id: input.requirements[0]!.id, classification: 'must', fulfilled: true, evidenceIds: ['SCENE'], reason: line }] };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: ID, title: 'The judge measures the improved scene on main', async run(ctx) {
  const root = mkdtempSync(join(ctx.universeRoot, 'scene-stands-')), module = sceneModule('supervisors', SCENE)!, text = readFileSync(join(process.cwd(), module), 'utf8');
  const failures: string[] = [];
  const want = (label: string, expected: unknown, actual: unknown) => { if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`); };

  /** Each landing writes its own files; the judge runs `rounds` times. `gone` takes the commit of that pull request out of reach. */
  const judge = async (name: string, landed: readonly Record<string, string>[], answer: Answer = 'quote', rounds = 1, gone?: number, mainForm: 'improved' | 'other' | 'gone' | 'unread' | 'no-main' = 'improved', receipt: 'improved' | 'old' | 'red' | 'none' | 'split' | 'carried' | 'same-carried' | 'rejected-carry' | 'one-engine' = 'improved') => {
    const repo = join(root, name, 'repo'); mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => { const r = gitAt(repo)([...SMART_MERGE_IDENTITY, ...args]); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
    git('init', '-q');
    const prs = landed.map((files, i) => {
      for (const [path, body] of Object.entries({ [`src/part-${i}.ts`]: `export const part = ${i};\n`, ...files })) { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), body); }
      git('add', '.'); git('commit', '-qm', `landing (#${101 + i})`); return { pr: 101 + i, head: 101 + i === gone ? 'd'.repeat(40) : git('rev-parse', 'HEAD') };
    });
    if (mainForm === 'other') writeFileSync(join(repo, module), `${text}\n// main alone\n`);
    if (mainForm === 'gone') { const { unlinkSync } = await import('node:fs'); unlinkSync(join(repo, module)); }
    if (mainForm === 'other' || mainForm === 'gone') { git('add', '-A'); git('commit', '-qm', 'change after landings'); }
    const main = git('rev-parse', 'HEAD');
    let cell: CellIn = { id: ID, title: ID, status: 'yellow', contract, evidence: `${prs.map(p => `#${p.pr}`).join('\n')}\nE4 test 층 — runId ${ID} · 칸 ${ID} · 명령: bun test src/kit/requirement-judge/contract-review.test.ts · rc 0` };
    const file = 'src/kit/requirement-judge/contract-evidence.ts';
    // The receipt of a scene belongs to the last landing; the pull request without the scene has none.
    // source: #54762 — the judge requires five seeds on both engines.
    const summaries: SimSummaryIn[] = (receipt === 'none' ? [] : receipt === 'old' ? prs.slice(0, 1) : receipt === 'split' ? prs.slice(1) : prs.slice(-1)).flatMap(({ pr, head }, index) => [1, 2, 3, 4, 5].filter(seed => receipt !== 'split' || (index === 0 ? seed <= 2 : seed > 2)).map(seed => ({ runId: `${pr}-${(receipt === 'carried' ? prs[0]!.head : receipt === 'same-carried' || receipt === 'rejected-carry' ? prs[1]!.head : head).slice(0, 12)}-s${seed}-${SCENE}`, summary: { scenarios: (['legacy', 'graph'] as const).filter(engine => receipt !== 'one-engine' || engine === 'legacy').map(engine => ({ world: 'supervisors' as const, scenario: SCENE, engine, seed, expected: 'green' as const, actual: receipt === 'red' ? 'fail' as const : 'pass' as const, verdict: receipt === 'red' ? 'regression' as const : 'pass' as const, diffFirstLine: null, observedReason: null, dir: 'd', wallMs: 1 })) } })));
    const facts = new Map<number, PrFacts>(prs.map(({ pr, head }) => [pr, { pr, merged: true, landedHead: head, files: [file], securityFindings: [],
      binding: { declared: [ID], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, reviewCoreClear: true, securityClear: true,
      receipt: { head, dir: root, focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0, focusedList: [file], grade: 'L2' } } as PrFacts]));
    const asked: string[] = [], sources = new Set<string>();
    const reviewContext = { stateRoot: join(root, name, 'review'), repo, main: mainForm === 'no-main' ? null : main };
    const ports = { memory: fileMemory(join(root, name, 'state')), merged: new Set(facts.keys()), freshFacts: () => facts, readCell: () => cell,
      sign: (_id: string, evidence: string, _expected: unknown, _by: unknown, commit: (write: () => void) => void) => { commit(() => { cell = { ...cell, status: 'green', evidence, updatedBy: 'JUDGE-BUTLER' }; }); },
      expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null, cellReviewContext: reviewContext, simSourceAt: (head: string, path: string, pr: number) => { if (mainForm === 'unread' && pr === 0) throw new Error('main read failed'); if (name === 'generic-head-unread' && pr === 101) throw new Error('head read failed'); return gitSceneSourceAt(repo)(head, path, pr); }, simCarries: () => ({ ok: receipt !== 'rejected-carry' }), simSummaries: () => summaries, doorHoldMs: name === 'main-moves' ? 60_000 : 0, // source: #54762
      judgeCriterion: async (input: BoardJudgmentInput): Promise<SplitJudgment> => {
        const said = await quotingReader(input); if (!said.trusted) return said; const row = said.requirements[0]!; asked.push(row.id); sources.add(input.evidence[0]!.text);
        if (answer === 'fails') throw new Error('the reader did not answer');
        return answer === 'quote' ? said : { ...said, requirements: [{ ...row, fulfilled: false, reason: 'nothing here measures it' }] };
      } } as unknown as ButlerPorts;
    let why = '';
    for (let i = 0; i < rounds; i++) {
      if (name === 'main-moves' && i > 0) { writeFileSync(join(repo, module), `${text}\n// later repaired form\n`); git('add', '.'); git('commit', '-qm', 'restore measured scene'); reviewContext.main = git('rev-parse', 'HEAD'); }
      const r = await runTick({ now: new Date(Date.UTC(2026, 11, 24, 9) + i * 1000), version: '9.9.9', cells: [cell], prFacts: facts, holds: [], blocks: [], hands: [] }, ports);
      why = [...r.signRefused.map(x => x.why), ...r.notSigned.map(x => x.why)].join(' ');
    }
    ctx.recorder.event('scene-question', { name, asked, status: cell.status, why });
    const assessed = assessSimEvidence({ cellId: ID, criterion: '', e4Line: null, prs, requiredScenes: [proof.ref] }, { summaries, sourceAt: ports.simSourceAt, mainHead: main });
    return { asked: asked.sort(), green: cell.status === 'green', why, sources: [...sources], target: assessed.need === 'missing' ? assessed.runs?.pr : undefined };
  };

  const old = text, improved = `${text}\n// later repaired form\n`;
  const heads = [{ [module]: old }, { [module]: improved }];
  const green = await judge('improved', heads);
  want(`improved landing is green (${green.why})`, [['C1', 'E1', 'U1'], true, [improved]], [green.asked, green.green, green.sources]);
  const emptyHead = await judge('empty-head', [{ [module]: '' }, { [module]: improved }]);
  want(`an empty earlier file is a different text (${emptyHead.why})`, [true, [improved]], [emptyHead.green, emptyHead.sources]);
  const emptyOld = await judge('empty-old', [{ [module]: '' }, { [module]: improved }], 'quote', 1, undefined, 'improved', 'old');
  want(`a run of an empty earlier file cannot prove main (${emptyOld.why})`, [false, [], true], [emptyOld.green, emptyOld.asked, emptyOld.why.includes('older text')]);
  const moved = await judge('main-moves', heads, 'quote', 2, undefined, 'other');
  want(`a changed main reopens a refusal (${moved.why})`, [true, ['C1', 'E1', 'U1']], [moved.green, moved.asked]);
  const cases = [
    ['unmatched', 'other', 'improved', 'no cited landing holds'],
    ['missing', 'improved', 'none', 'no green run'],
    ['red', 'improved', 'red', 'scene-red'],
    ['old-only', 'improved', 'old', 'older text has passing results'],
    ['old-carried', 'improved', 'carried', 'no green run'],
    ['gone', 'gone', 'improved', 'gone from main'],
    ['main-unread', 'unread', 'improved', 'main cannot be read'],
    ['main-missing', 'no-main', 'improved', 'main cannot be read'],
    ['one-engine', 'improved', 'one-engine', 'no green run'],
  ] as const;
  for (const [name, form, receipt, reason] of cases) {
    const result = await judge(name, heads, 'quote', 1, undefined, form, receipt);
    want(`${name} refuses without asking (${result.why})`, [[], false, true], [result.asked, result.green, result.why.includes(reason)]);
    want(`${name} names a PR (${result.why})`, true, result.why.includes('#10'));
  }
  const unread = await judge('head-unread', heads, 'quote', 1, 101);
  want(`unread head refuses without asking (${unread.why})`, [[], false], [unread.asked, unread.green]);
  want(`unread head identifies the PR (${unread.why})`, true, unread.why.includes('#101'));
  const genericUnread = await judge('generic-head-unread', heads);
  want(`a generic head read failure identifies the PR (${genericUnread.why})`, [false, [], true], [genericUnread.green, genericUnread.asked, genericUnread.why.includes('#101')]);
  const inherited = [...heads, {}];
  const second = await judge('second-matching', inherited);
  want(`a second matching landing can supply the run (${second.why})`, [true, ['C1', 'E1', 'U1']], [second.green, second.asked]);
  const sameCarried = await judge('same-carried', inherited, 'quote', 1, undefined, 'improved', 'same-carried');
  want(`a valid carried receipt of the same text still counts (${sameCarried.why})`, [true, ['C1', 'E1', 'U1']], [sameCarried.green, sameCarried.asked]);
  const rejectedCarry = await judge('rejected-carry', inherited, 'quote', 1, undefined, 'improved', 'rejected-carry');
  want(`a receipt the carry rule rejects stays refused (${rejectedCarry.why})`, [false, []], [rejectedCarry.green, rejectedCarry.asked]);
  const split = await judge('split', inherited, 'quote', 1, undefined, 'improved', 'split');
  want(`partial runs at matching landings cannot be combined (${split.why})`, [false, [], true], [split.green, split.asked, split.why.includes('#102') && split.why.includes('#103')]);
  want('the repair landing is requested when its receipt is incomplete', 102, split.target);
  const cache: Record<string, string> = {}, seen: string[] = [];
  const evidence = { passedProofs: new Set([`sim:${proof.ref}`]) };
  const ask = (source: string) => reviewSceneRows(contract, evidence, [{ pr: 101, head: 'a'.repeat(40) }], () => source,
    async input => { seen.push(input.evidence[0]!.text); return quotingReader(input); }, cache, ID);
  await ask(old); await ask(improved); await ask(improved);
  want('answers are cached by row and exact scene text', [3, 3], [seen.filter(s => s === old).length, seen.filter(s => s === improved).length]);
  return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
} }];
