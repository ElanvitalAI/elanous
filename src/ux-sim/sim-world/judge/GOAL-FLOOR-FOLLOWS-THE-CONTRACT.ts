import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { contractDocumentBlock, type GoalContract } from '../../../kit/goal-contract/index.js';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence-scenes.js';
import { sceneCheckLines } from '../../../kit/requirement-judge/scene-check-line.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { addItem, listChecklist, setItem } from '../../../release-loop/checklist.js';
import type { SimWorldScenario } from '../types.js';

const id = 'GOAL-FLOOR-FOLLOWS-THE-CONTRACT';
const old = 'supervisors/PLANNED-SCENE';
const actual = 'supervisors/SETTLED-FORMULA-ONE';
const file = 'src/kit/requirement-judge/sign-decision.ts';
const proof = (ref: string) => ({ kind: 'sim' as const, ref, status: 'new' as const });
const contract = (ref: string): GoalContract => ({ contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim: 'The result is bound to the head', security4: 'none', proof: proof(ref) }],
  edges: [{ id: 'E1', case: 'A different head', expect: 'fixed', proof: proof(ref) }],
  universe: [{ id: 'U1', universe: 'test', event: 'Load the review ledger', proof: proof(ref) }] });

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id, title: 'A merged goal floor follows its current contract', async run(ctx) {
  const errors: string[] = [];
  const want = (part: string, expected: unknown, observed: unknown) => { if (JSON.stringify(expected) !== JSON.stringify(observed)) errors.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`); };
  const before = getElanousConfigDirOverride(), beforeSource = getElanousConfigDirOverrideSource();
  let boardContract: GoalContract;
  try {
    setElanousConfigDir(join(ctx.universeRoot, 'board'));
    addItem('9.9.9', { id, title: id, doneCriterion: 'The scene passes', contract: contract(old) });
    setItem('9.9.9', id, { contract: contract(actual), reason: 'The proof scene moved' }, 'OP');
    boardContract = listChecklist('9.9.9').items.find(item => item.id === id)!.contract!;
  } finally { if (before) setElanousConfigDir(before, beforeSource); else resetElanousConfigDir(); }
  want('U1 board door moved the core scene', actual, boardContract.core[0]!.proof.ref);
  want('U1 board door moved the edge scene', actual, boardContract.edges[0]!.proof.ref);
  want('U1 board door moved the universe scene', actual, boardContract.universe![0]!.proof.ref);
  const run = async (name: string, opts: { gone?: boolean; open?: boolean; fileMissing?: boolean; newFileMissing?: boolean; optionMissing?: boolean; noContract?: boolean; secondPr?: 'holds the scene' | 'holds another file'; noRow?: boolean; notPassed?: boolean; notRegistered?: boolean; registrationLost?: boolean; sameScene?: boolean } = {}) => {
    const head = 'a'.repeat(40), pr = 101, merged = !opts.open;
    const current = structuredClone(boardContract);
    if (opts.gone) current.edges = [];
    const planned = opts.sameScene ? 'supervisors/FLEET-PR-GOAL-FLOOR' : old;
    if (opts.sameScene) current.core[0]!.proof = proof(planned);
    const goalContract = contract(planned);
    if (opts.noRow) for (const row of [...goalContract.core, ...goalContract.edges, ...goalContract.universe!]) row.proof = proof('supervisors/OTHER');
    const goal = [`필수 장면: ${planned}`, ...(opts.fileMissing ? ['하한 파일: src/missing.ts'] : []), ...(opts.newFileMissing ? ['신설: src/new.ts'] : []), ...(opts.optionMissing ? ['필수 옵션: --missing'] : []), ...(opts.noContract ? [] : [contractDocumentBlock(goalContract)])].join('\n');
    let cell: CellIn = { id, title: id, status: 'yellow', contract: current, evidence: `#${pr}${merged ? ' merged' : ''}${opts.secondPr ? ' · #102 merged' : ''}`, doneCriterion: 'The scene passes', updatedAt: '2026-12-24T00:00:00Z', updatedBy: 'SIM' };
    const facts = new Map<number, PrFacts>([[pr, { pr, merged, landedHead: head, files: [file], securityFindings: [], binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, reviewCoreClear: true, securityClear: true, receipt: { head, dir: 'receipt', focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0, focusedList: [file], grade: 'L2' } }]]);
    // The proof scene landed later, in a pull request of its own.
    if (opts.secondPr) { const head = 'b'.repeat(40), path = `src/ux-sim/sim-world/supervisors/${opts.secondPr === 'holds the scene' ? 'FLEET-PR-GOAL-FLOOR' : 'ANOTHER-SCENE'}.ts`; const first = facts.get(pr)!;
      facts.set(102, { ...first, pr: 102, landedHead: head, files: [path], receipt: { ...first.receipt!, head, focusedList: [path] } }); }
    const scene = 'SETTLED-FORMULA-ONE';
    const summaries = [scene, ...(opts.sameScene ? ['FLEET-PR-GOAL-FLOOR'] : [])].flatMap(s => [1, 2, 3, 4, 5].map(seed => ({ runId: `${pr}-${head.slice(0, 12)}-s${seed}-${s}`, summary: { scenarios: (['legacy', 'graph'] as const).map(engine => ({ world: 'supervisors', scenario: s, engine, seed, expected: 'green' as const, actual: 'pass' as const, verdict: 'pass' as const, diffFirstLine: null, observedReason: null, dir: 'd', wallMs: 1 })) } })));
    let queued = 0, signs = 0, rowRead = false;
    const asked: string[] = [];
    const ports: ButlerPorts = { memory: fileMemory(join(ctx.universeRoot, name)), merged: new Set(merged ? [pr, ...(opts.secondPr ? [102] : [])] : []), freshFacts: () => facts, readCell: () => cell,
      sign: (_id, evidence, _expected, attribution, commit) => commit(() => { signs++; cell = { ...cell, status: 'green', evidence, updatedBy: attribution.decidedBy }; }),
      expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null, simSummaries: () => opts.notPassed ? [] : summaries,
      ...(opts.notRegistered || opts.registrationLost ? { sceneWorlds: (world: string) => opts.notRegistered || rowRead ? new Set<string>() : simWorldScenes(world) } : {}),
      simSourceAt: (_head, path) => readFileSync(join(process.cwd(), path), 'utf8'), judgeCriterion: async input => {
        rowRead = true;
        asked.push(input.requirements[0]!.id);
        const module = input.evidence[0]!.text.includes('FLEET-PR-GOAL-FLOOR') ? 'FLEET-PR-GOAL-FLOOR' : scene;
        return { trusted: true, policyVersion: 'sim', requirements: [{ id: input.requirements[0]!.id, classification: 'must', fulfilled: true, evidenceIds: ['SCENE'], reason: [...sceneCheckLines(input.evidence[0]!.text, sceneModule('supervisors', module)!, head, pr, (_h, path) => readFileSync(join(process.cwd(), path), 'utf8'))][0] ?? '' }] };
      },
      goalFloorInput: (_cell, fact) => fact.pr === pr ? { goal, diff: { files: [file], addedFiles: [], diffText: '+change' } } : null, goalFloorRefusal: () => { queued++; }, doorHoldMs: 0 };
    const result = await runTick({ now: new Date('2026-12-25T00:00:00Z'), version: '0.4.27', cells: [cell], prFacts: facts, holds: [], blocks: [], hands: [] }, ports);
    return { signs, queued, signed: result.signed.includes(id), asked, evidence: cell.evidence ?? '', why: result.signRefused.map(x => x.why).join(' ') };
  };
  const cases = [
    ['row gone', { gone: true }, `scene:${old}`], ['scene without a row', { noRow: true }, `scene:${old}`],
    ['unreadable contract', { noContract: true }, `scene:${old}`], ['planned file missing', { fileMissing: true }, 'file:src/missing.ts'], ['planned new file missing', { newFileMissing: true }, 'newFiles:src/new.ts'],
    ['planned option missing', { optionMissing: true }, 'option:--missing'], ['open pull request', { open: true }, `scene:${old}`],
    ['replacement not passed', { notPassed: true }, `scene:${old}`], ['replacement not registered', { notRegistered: true }, `scene:${old}`],
    ['replacement registration lost', { registrationLost: true }, `scene:${old}`], ['row still names planned scene', { sameScene: true }, 'scene:supervisors/FLEET-PR-GOAL-FLOOR'],
    ['a second pull request without the scene', { sameScene: true, secondPr: 'holds another file' }, 'scene:supervisors/FLEET-PR-GOAL-FLOOR'],
  ] as const;
  const [good, ...results] = await Promise.all([run('good'), ...cases.map(([name, options]) => run(name, options))]);
  want('C1 moved scene signature', 1, good.signs);
  const later = await run('the scene landed on its own', { sameScene: true, secondPr: 'holds the scene' });
  want('C1 a scene of a second landed pull request is there', [1, ''], [later.signs, later.why]);
  const movedNote = good.evidence.split(' · ').find(line => line.startsWith('Goal scene ')) ?? '';
  want('C1 note planned scene', true, movedNote.includes(old));
  want('C1 note current scene', true, movedNote.includes(actual));
  want('U1 signature count', 1, good.signs);
  want('U1 signature verified by the tick', true, good.signed);
  want('U1 core row reviewed', true, good.asked.includes('C1'));
  want('U1 edge row reviewed', true, good.asked.includes('E1'));
  want('U1 universe row reviewed', true, good.asked.includes('U1'));
  want('U1 repair goals queued', 0, good.queued);
  for (const [index, [name, , missing]] of cases.entries()) {
    const result = results[index]!;
    want(`E1 ${name} refusal`, true, result.why.startsWith(`goal-floor-miss: ${missing}`));
    want(`E1 ${name} signature count`, 0, result.signs);
    if (name === 'row still names planned scene') {
      want('E1 unchanged core row reviewed', true, result.asked.includes('C1'));
      want('E1 moved edge row reviewed', true, result.asked.includes('E1'));
      want('E1 moved universe row reviewed', true, result.asked.includes('U1'));
    }
  }
  return errors.length ? { ok: false, diff: errors.join('\u2028') } : { ok: true };
} }];
