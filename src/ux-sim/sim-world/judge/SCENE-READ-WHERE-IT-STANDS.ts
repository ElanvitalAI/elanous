// 12-24 18:05: the judge asks «does this scene measure this row» of the scene source, and read it at every cited pull request. A cell mostly has
// its product pull request first and the scene in a later one. The first head has no such file, so the sources «differed», nobody was asked, and
// no cell proven by a scene could be signed. Real: the judge's round, the git reader of the scene source. Synthetic: the two landings, the brain.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gitAt, SMART_MERGE_IDENTITY } from '../../../git-fs/smart-run.js';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import type { BoardJudgmentInput, SplitJudgment } from '../../../kit/requirement-judge/index.js';
import { reviewSceneRows } from '../../../kit/requirement-judge/scene-row-review.js';
import { gitSceneSourceAt, sceneModule } from '../../../kit/requirement-judge/sim-evidence-scenes.js';
import type { SimWorldScenario } from '../types.js';

const ID = 'SCENE-READ-WHERE-IT-STANDS', SCENE = 'SETTLED-FORMULA-ONE';
const proof = { kind: 'sim', ref: `supervisors/${SCENE}`, status: 'exists' } as const;
const contract: GoalContract = { contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim: 'The result is bound to the head', security4: 'none', proof }],
  edges: [{ id: 'E1', case: 'A different head', expect: 'pinned', proof }],
  universe: [{ id: 'U1', universe: 'test', event: 'Load the review ledger', proof }] };
type Answer = 'quote' | 'not-measured' | 'fails';
type TrustedSplitJudgment = Extract<SplitJudgment, { trusted: true }>;

/** A stand-in for the brain that answers the scene question with a line that really stands in the source it was given. */
export const quotingReader = async (input: BoardJudgmentInput): Promise<TrustedSplitJudgment> => {
  if (!input.sceneReview) throw new Error('only the scene question is asked here');
  // The shape of a measuring line that the judge takes as a quote.
  const line = input.evidence[0]!.text.split('\n').map(l => l.trim()).find(l => /^if\s*\(/u.test(l))!;
  return { trusted: true, policyVersion: 'sim', requirements: [{ id: input.requirements[0]!.id, classification: 'must', fulfilled: true, evidenceIds: ['SCENE'], reason: line }] };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: ID, title: 'The judge asks about a scene that landed after its product code', async run(ctx) {
  const root = mkdtempSync(join(ctx.universeRoot, 'scene-stands-')), module = sceneModule('supervisors', SCENE)!, text = readFileSync(join(process.cwd(), module), 'utf8');
  const failures: string[] = [];
  const want = (label: string, expected: unknown, actual: unknown) => { if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`); };

  /** Each landing writes its own files; the judge runs `rounds` times. `gone` takes the commit of that pull request out of reach. */
  const judge = async (name: string, landed: readonly Record<string, string>[], answer: Answer = 'quote', rounds = 1, gone?: number) => {
    const repo = join(root, name, 'repo'); mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => { const r = gitAt(repo)([...SMART_MERGE_IDENTITY, ...args]); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
    git('init', '-q');
    const prs = landed.map((files, i) => {
      for (const [path, body] of Object.entries({ [`src/part-${i}.ts`]: `export const part = ${i};\n`, ...files })) { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), body); }
      git('add', '.'); git('commit', '-qm', `landing (#${101 + i})`); return { pr: 101 + i, head: 101 + i === gone ? 'd'.repeat(40) : git('rev-parse', 'HEAD') };
    });
    // The different-forms case still refuses: main has a third form that neither cited PR measured.
    if (name === 'differ') { writeFileSync(join(repo, module), `${text}\n// main has a third form\n`); git('add', '.'); git('commit', '-qm', 'unmeasured main form'); }
    let cell: CellIn = { id: ID, title: ID, status: 'yellow', contract, evidence: `${prs.map(p => `#${p.pr}`).join('\n')}\nE4 test 층 — runId ${ID} · 칸 ${ID} · 명령: bun test src/kit/requirement-judge/contract-review.test.ts · rc 0` };
    const file = 'src/kit/requirement-judge/contract-evidence.ts';
    // The receipt of a scene belongs to the last landing; the pull request without the scene has none.
    const summaries = prs.slice(-1).flatMap(({ pr, head }) => [1, 2, 3, 4, 5].map(seed => ({ runId: `${pr}-${head.slice(0, 12)}-s${seed}-${SCENE}`, summary: { scenarios: (['legacy', 'graph'] as const).map(engine => ({ world: 'supervisors', scenario: SCENE, engine, seed, expected: 'green' as const, actual: 'pass' as const, verdict: 'pass' as const, diffFirstLine: null, observedReason: null, dir: 'd', wallMs: 1 })) } })));
    const facts = new Map<number, PrFacts>(prs.map(({ pr, head }) => [pr, { pr, merged: true, landedHead: head, files: [file], securityFindings: [],
      binding: { declared: [ID], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, reviewCoreClear: true, securityClear: true,
      receipt: { head, dir: root, focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0, focusedList: [file], grade: 'L2' } } as PrFacts]));
    const asked: string[] = [], sources = new Set<string>();
    const ports = { memory: fileMemory(join(root, name, 'state')), merged: new Set(facts.keys()), freshFacts: () => facts, readCell: () => cell,
      sign: (_id: string, evidence: string, _expected: unknown, _by: unknown, commit: (write: () => void) => void) => { commit(() => { cell = { ...cell, status: 'green', evidence, updatedBy: 'JUDGE-BUTLER' }; }); },
      expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null, simSourceAt: gitSceneSourceAt(repo), simSummaries: () => summaries, doorHoldMs: 0,
      ...(name === 'differ' ? { cellReviewContext: { stateRoot: join(root, name, 'review'), repo, main: git('rev-parse', 'HEAD') } } : {}),
      judgeCriterion: async (input: BoardJudgmentInput): Promise<SplitJudgment> => {
        const said = await quotingReader(input), row = said.requirements[0]!; asked.push(row.id); sources.add(input.evidence[0]!.text);
        if (answer === 'fails') throw new Error('the reader did not answer');
        return answer === 'quote' ? said : { ...said, requirements: [{ ...row, fulfilled: false, reason: 'nothing here measures it' }] };
      } } satisfies ButlerPorts;
    let why = '';
    for (let i = 0; i < rounds; i++) {
      const r = await runTick({ now: new Date(Date.UTC(2026, 11, 24 + i, 9)), version: '9.9.9', cells: [cell], prFacts: facts, holds: [], blocks: [], hands: [] }, ports);
      why = [...r.signRefused.map(x => x.why), ...r.notSigned.map(x => x.why)].join(' ');
    }
    ctx.recorder.event('scene-question', { name, asked, status: cell.status, why });
    return { asked: asked.sort(), green: cell.status === 'green', why, sources: [...sources] };
  };

  const later = await judge('later', [{}, { [module]: text }]);
  want(`product first, scene later (${later.why})`, [['C1', 'E1', 'U1'], true], [later.asked, later.green]);
  want('the source that was asked about is the scene that landed', true, later.sources.length === 1 && later.sources[0] === text);
  const single = await judge('single', [{ [module]: text }]);
  want(`one pull request with its scene (${single.why})`, [['C1', 'E1', 'U1'], true], [single.asked, single.green]);
  const nowhere = await judge('nowhere', [{}, {}]);
  want(`a scene that is in no pull request (${nowhere.why})`, [[], false], [nowhere.asked, nowhere.green]);
  const says = await judge('not-measured', [{}, { [module]: text }], 'not-measured');
  want(`the reader says «not measured» (${says.why})`, [['C1', 'E1', 'U1'], false], [says.asked, says.green]);
  const failed = await judge('failed', [{}, { [module]: text }], 'fails', 2);
  want(`a question that failed (${failed.why})`, false, failed.green); want('a failed question is asked again in the next round', 2, failed.asked.filter(r => r === 'C1').length);
  const unread = await judge('unread', [{}, { [module]: text }], 'quote', 1, 101);
  want(`a head that cannot be read is not a head without the scene (${unread.why})`, [[], false], [unread.asked, unread.green]);
  // The round above stops earlier, at the receipts; the question itself must not take a failed read for an absent scene either.
  let half = 0; const evidence = { passedProofs: new Set([`sim:${proof.ref}`]) };
  const passed = await reviewSceneRows(contract, evidence, [{ pr: 101, head: 'a'.repeat(40) }, { pr: 102, head: 'b'.repeat(40) }], (_head, _path, pr) => { if (pr === 101) throw new Error('fetch failed'); return text; }, async input => { half++; return quotingReader(input); }, {}, ID);
  want('one head unread, one with the scene', [0, 0], [passed.size, half]);
  const differ = await judge('differ', [{ [module]: text }, { [module]: `${text}\n// a later form\n` }]);
  want(`two different forms of the scene (${differ.why})`, [[], false], [differ.asked, differ.green]);
  return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
} }];
