import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { readRefusalCache } from '../../../kit/judge-refusal-cache/index.js';
import { contractDocumentBlock, type GoalContract } from '../../../kit/goal-contract/index.js';
import type { SimSummaryIn } from '../../../kit/requirement-judge/sim-evidence.js';
import { sceneModule } from '../../../kit/requirement-judge/sim-evidence-scenes.js';
import { sceneCheckLines } from '../../../kit/requirement-judge/scene-check-line.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { addItem, listChecklist, setItem } from '../../../release-loop/checklist.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');

const id = 'GOAL-FLOOR-KEEPS-THE-FAILURE';
const plannedScene = 'supervisors/PLANNED-SCENE';
const substituteScene = 'supervisors/SETTLED-FORMULA-ONE';
const unreplacedScene = 'supervisors/FLEET-PR-GOAL-FLOOR';
const file = 'src/kit/requirement-judge/sign-decision.ts';
const proof = (ref: string) => ({ kind: 'sim' as const, ref, status: 'new' as const });
const makeContract = (ref: string): GoalContract => ({
  contract: 'goal-contract@1',
  sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim: 'The result is bound to the head', security4: 'none', proof: proof(ref) }],
  edges: [{ id: 'E1', case: 'A different head', expect: 'fixed', proof: proof(ref) }],
  universe: [{ id: 'U1', universe: 'test', event: 'Load the review ledger', proof: proof(ref) }],
});

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'When a scene standing in for a planned scene fails, the waiting reason names that scene and why it failed',
  async run(ctx) {
    const errors: string[] = [];
    const want = (part: string, expected: unknown, observed: unknown) => {
      if (JSON.stringify(expected) !== JSON.stringify(observed)) {
        errors.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
      }
    };
    const wantIncludes = (part: string, needle: string, haystack: string) => {
      if (!haystack.includes(needle)) {
        errors.push(`${part}: expected ${JSON.stringify(haystack)} to include ${JSON.stringify(needle)}`);
      }
    };

    const policies = lintAgentDir(join(repo, 'graphs/loop-agents/judge-butler'), { triggersDir: join(repo, 'graphs/triggers') }).compiled!.policies;
    const before = getElanousConfigDirOverride();
    const beforeSource = getElanousConfigDirOverrideSource();
    let boardContract: GoalContract;
    try {
      setElanousConfigDir(join(ctx.universeRoot, 'board'));
      addItem('9.9.9', { id, title: id, doneCriterion: 'The scene passes', contract: makeContract(plannedScene) });
      setItem('9.9.9', id, { contract: makeContract(substituteScene), reason: 'The proof scene moved' }, 'OP');
      boardContract = listChecklist('9.9.9').items.find(item => item.id === id)!.contract!;
    } finally {
      if (before) setElanousConfigDir(before, beforeSource);
      else resetElanousConfigDir();
    }

    const head = 'a'.repeat(40);
    const pr = 101;
    const makeSummaries = (sceneName: string, verdict: 'pass' | 'regression', tag = ''): SimSummaryIn[] =>
      [1, 2, 3, 4, 5].map(seed => ({
        runId: `${pr}-${head.slice(0, 12)}-s${seed}-${sceneName}${tag}`,
        summary: {
          scenarios: (['legacy', 'graph'] as const).map(engine => ({
            world: 'supervisors',
            scenario: sceneName,
            engine,
            seed,
            expected: 'green',
            actual: verdict === 'pass' ? 'pass' : 'fail',
            verdict,
            diffFirstLine: verdict === 'regression' ? 'expected green, got red' : null,
            observedReason: verdict === 'regression' ? 'substitute-regression' : null,
            dir: 'd',
            wallMs: 1,
          })),
        },
      }));

    const runCase = async (
      dirName: string,
      opts: { unreplaced?: boolean; summaries: SimSummaryIn[] },
      existingCell?: CellIn,
    ) => {
      const memRoot = join(ctx.universeRoot, dirName);
      const planned = opts.unreplaced ? unreplacedScene : plannedScene;
      const contract = opts.unreplaced ? makeContract(unreplacedScene) : structuredClone(boardContract);
      const goal = [`필수 장면: ${planned}`, contractDocumentBlock(makeContract(planned))].join('\n');
      let cell: CellIn = existingCell ?? {
        id,
        title: id,
        status: 'yellow',
        contract,
        evidence: `#${pr} merged`,
        doneCriterion: 'The scene passes',
        updatedAt: '2026-12-24T00:00:00Z',
        updatedBy: 'SIM',
      };
      const facts = new Map<number, PrFacts>([[pr, {
        pr,
        merged: true,
        landedHead: head,
        files: [file],
        securityFindings: [],
        binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
        reviewCoreClear: true,
        securityClear: true,
        receipt: { head, dir: 'receipt', focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0, focusedList: [file], grade: 'L2' },
      }]]);
      let signs = 0;
      const moduleName = opts.unreplaced ? 'FLEET-PR-GOAL-FLOOR' : 'SETTLED-FORMULA-ONE';
      const memory = fileMemory(memRoot);
      const ports: ButlerPorts = {
        memory,
        merged: new Set([pr]),
        freshFacts: () => facts,
        readCell: () => cell,
        sign: (_id, evidence, _expected, attribution, commit) => commit(() => {
          signs++;
          cell = { ...cell, status: 'green', evidence, updatedBy: attribution.decidedBy };
        }),
        expireHolds: () => [],
        post: () => null,
        answerHand: () => null,
        escalateHand: () => null,
        simSummaries: () => opts.summaries,
        simSourceAt: (_head, path) => readFileSync(join(process.cwd(), path), 'utf8'),
        judgeCriterion: async input => ({
          trusted: true,
          policyVersion: 'sim',
          requirements: [{
            id: input.requirements[0]!.id,
            classification: 'must',
            fulfilled: true,
            evidenceIds: ['SCENE'],
            reason: [...sceneCheckLines(
              input.evidence[0]!.text,
              sceneModule('supervisors', moduleName)!,
              head,
              pr,
              (_h, path) => readFileSync(join(process.cwd(), path), 'utf8'),
            )][0] ?? '',
          }],
        }),
        goalFloorInput: () => ({ goal, diff: { files: [file], addedFiles: [], diffText: '+change' } }),
        doorHoldMs: 0,
      };
      const result = await withPolicies(policies, () => runTick({
        now: new Date('2026-12-25T00:00:00Z'),
        version: '0.4.27',
        cells: [cell],
        prFacts: facts,
        holds: [],
        blocks: [],
        hands: [],
      }, ports));
      const cachedWhy = readRefusalCache(memory.root).get(id)?.why ?? '';
      return {
        signs,
        signed: result.signed.includes(id),
        cell,
        refusedWhy: result.signRefused.find(x => x.cell === id)?.why ?? '',
        cachedWhy,
      };
    };

    // C1a: Substitute scene fails with regression -> waiting reason names substitute scene and failure reason
    const c1Red = await runCase('c1-red', { summaries: makeSummaries('SETTLED-FORMULA-ONE', 'regression') });
    want('C1 regression sign count', 0, c1Red.signs);
    want('C1 regression refusal starts with goal-floor-miss', true, c1Red.refusedWhy.startsWith(`goal-floor-miss: scene:${plannedScene}`));
    wantIncludes('C1 regression refusal names substitute scene', substituteScene, c1Red.refusedWhy);
    wantIncludes('C1 regression refusal names failure reason', 'scene-red supervisors/SETTLED-FORMULA-ONE regression', c1Red.refusedWhy);
    wantIncludes('C1 regression waiting reason in refusal cache names substitute scene', substituteScene, c1Red.cachedWhy);
    wantIncludes('C1 regression waiting reason in refusal cache names failure reason', 'scene-red supervisors/SETTLED-FORMULA-ONE regression', c1Red.cachedWhy);

    // C1b: Substitute scene has no receipt -> waiting reason still names full substitute scene and missing receipt reason
    const c1Missing = await runCase('c1-missing', { summaries: [] });
    want('C1 missing-receipt sign count', 0, c1Missing.signs);
    wantIncludes('C1 missing-receipt waiting reason names substitute scene', substituteScene, c1Missing.cachedWhy);
    wantIncludes('C1 missing-receipt waiting reason names missing receipt', '영수 없음', c1Missing.cachedWhy);

    // E1: Unreplaced planned scene still says goal-floor-miss with its own name only
    const e1 = await runCase('e1-unreplaced', { unreplaced: true, summaries: makeSummaries('FLEET-PR-GOAL-FLOOR', 'pass') });
    want('E1 unreplaced sign count', 0, e1.signs);
    want('E1 unreplaced refusal', `goal-floor-miss: scene:${unreplacedScene}`, e1.refusedWhy);
    want('E1 unreplaced waiting reason', `goal-floor-miss: scene:${unreplacedScene}`, e1.cachedWhy);

    // U1: Merged PR has a moved scene that fails in round 1 and passes in round 2
    const u1Round1 = await runCase('u1-rounds', { summaries: makeSummaries('SETTLED-FORMULA-ONE', 'regression') });
    want('U1 round 1 sign count', 0, u1Round1.signs);
    wantIncludes('U1 round 1 waiting reason names substitute scene', substituteScene, u1Round1.cachedWhy);
    wantIncludes('U1 round 1 waiting reason names failure reason', 'regression', u1Round1.cachedWhy);

    const u1Round2 = await runCase('u1-rounds', { summaries: makeSummaries('SETTLED-FORMULA-ONE', 'pass', '-r2') }, u1Round1.cell);
    want('U1 round 2 sign count', 1, u1Round2.signs);
    want('U1 round 2 signed', true, u1Round2.signed);
    want('U1 round 2 cell status', 'green', u1Round2.cell.status);
    wantIncludes('U1 round 2 evidence notes substitute scene', substituteScene, u1Round2.cell.evidence ?? '');

    ctx.recorder.event('simkit.metric', { tasks: 4, completed: errors.length === 0 ? 4 : 0, hints: 0, calls: 5 });
    return errors.length ? { ok: false, diff: errors.join('\u2028') } : { ok: true };
  },
}];
