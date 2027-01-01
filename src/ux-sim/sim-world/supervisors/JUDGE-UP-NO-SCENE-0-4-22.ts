// #48613 — replay the missing-reader refusal and judge the same receipts through the default checkout reader.
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { loadJudgeStandards } from '../../../kit/judge-standards/index.js';
import { refusalCode } from '../../../kit/judge-standards/sign-orders.js';
import { assessSimEvidence, checkoutSourceAtRoot, loadSimEvidencePolicy, readSimSummaries, sceneInjectedResultWhy } from '../../../kit/requirement-judge/sim-evidence.js';
import { runSimWorlds } from '../kernel.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const WORLDS = resolve(import.meta.dir, '../../worlds');
const SCENE_MODULE = 'src/ux-sim/sim-world/supervisors/JUDGE-UP-NO-SCENE-0-4-22.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-UP-NO-SCENE-0-4-22',
  title: 'A passing receipt for CELL-CORE-PROOF-AT-READY survives an omitted source reader',
  async run(ctx) {
    const head = 'ab'.repeat(20);
    const input = {
      cellId: 'CELL-CORE-PROOF-AT-READY', criterion: 'JB-CRIT-EMPTY green', e4Line: null,
      prs: [{ pr: 40700, head, scenes: [] }],
    };
    const policy = { ...loadSimEvidencePolicy(), roots: [ctx.universeRoot] };
    // A genuinely absent receipt is no-scene. Keep this control independent of the checkout fallback.
    const empty = assessSimEvidence(input, {
      summaries: readSimSummaries(policy),
      sourceAt: () => readFileSync(new URL('./judge-criterion.ts', import.meta.url), 'utf8'),
    });
    const code = empty.need === 'missing' && refusalCode(loadJudgeStandards().signRefusal, empty.why);
    ctx.recorder.event('judge.empty', { code, empty });
    if (code !== 'no-scene') return simWorldFailure(JSON.stringify(empty), 'Expected no-scene before receipt delivery');

    for (const seed of [1, 2, 3, 4, 5]) {
      const runId = `40700-abababababab-s${seed}-JB-CRIT-EMPTY`;
      const dir = join(ctx.universeRoot, 'sim-world', runId);
      mkdirSync(dir, { recursive: true });
      const scenarios = ['legacy', 'graph'].map(engine => ({
        world: 'supervisors', scenario: 'JB-CRIT-EMPTY', engine, seed, expected: 'green', actual: 'pass', verdict: 'pass',
        diffFirstLine: null, observedReason: null, dir, wallMs: 1,
      }));
      writeFileSync(join(dir, 'summary.json'), JSON.stringify({ runId, sourceHead: head, seed, scenarios }));
    }
    const producerRoot = join(ctx.universeRoot, 'producer-output');
    for (const seed of [1, 2, 3]) {
      const runId = `40700-abababababab-s${seed}-JB-CRIT-EMPTY`;
      const produced = await runSimWorlds({
        worldId: 'supervisors', stateRoot: producerRoot,
        runId, seed, engine: 'both', only: 'JB-CRIT-EMPTY',
        isolate: 'inline', packRoot: WORLDS, expectFile: join(WORLDS, 'sim-world-expect.json'), expectBaseFile: null,
      });
      if (produced.scenarios.length !== 2 || produced.scenarios.some(r => r.actual !== 'pass' || r.verdict !== 'pass')) {
        return simWorldFailure(JSON.stringify(produced.scenarios), `Expected JB-CRIT-EMPTY producer to pass seed ${seed} on both engines`);
      }
      const measured = join(ctx.universeRoot, 'sim-world', runId, 'summary.json');
      const receipt = JSON.parse(readFileSync(produced.summaryPath, 'utf8')) as { readonly runId: string; readonly sourceHead?: string; readonly scenarios: readonly unknown[] };
      writeFileSync(measured, JSON.stringify({ ...receipt, sourceHead: head }));
    }
    const summaries = readSimSummaries(policy);

    // Before #48613 the kit forwarded the receipt binding without a reader to the real source check.
    const before = assessSimEvidence(input, {
      summaries, injectedWhy: (world, scene, at) => sceneInjectedResultWhy(world, scene, undefined, at),
    });
    ctx.recorder.event('judge.no-reader', { before });
    if (before.need !== 'missing' || !before.why.includes('has no source reader')) {
      return simWorldFailure(JSON.stringify(before), 'Expected the original missing-reader refusal');
    }

    const fixed = assessSimEvidence(input, { summaries });
    ctx.recorder.event('judge.checkout', { fixed });
    if (fixed.need !== 'met' || fixed.note !== 'sim JB-CRIT-EMPTY 시드 5·graph+legacy·regression 0') {
      return simWorldFailure(JSON.stringify(fixed), 'Expected the checkout reader to accept five passing seeds');
    }

    const checkout = checkoutSourceAtRoot(resolve(import.meta.dir, '../../../..'));
    for (const attempt of [1, 2, 3]) {
      const repeated = assessSimEvidence(input, {
        summaries,
        injectedWhy: (world, scene, at) => sceneInjectedResultWhy(world, scene, undefined,
          at ? { ...at, read: checkout } : null),
      });
      const observed = repeated.need === 'met' ? repeated.note : repeated.need === 'missing' ? repeated.why : repeated.need;
      ctx.recorder.event('judge.repeated-checkout', { attempt, expected: 'need=met without no-reader or no-scene', observed });
      if (repeated.need !== 'met' || repeated.note !== 'sim JB-CRIT-EMPTY 시드 5·graph+legacy·regression 0') {
        return simWorldFailure(JSON.stringify({ attempt, expected: 'need=met without no-reader or no-scene', observed }), `Checkout assessment failed on consecutive attempt ${attempt}`);
      }
    }

    const boundaryRoot = join(ctx.universeRoot, 'checkout-boundary');
    const outside = join(ctx.universeRoot, 'outside-scene.ts');
    const internal = join(boundaryRoot, SCENE_MODULE);
    mkdirSync(dirname(internal), { recursive: true });
    writeFileSync(internal, readFileSync(new URL('./JUDGE-UP-NO-SCENE-0-4-22.ts', import.meta.url), 'utf8'));
    writeFileSync(outside, 'outside');
    const escaped = join(boundaryRoot, 'src/escaped-scene.ts');
    mkdirSync(dirname(escaped), { recursive: true });
    symlinkSync(outside, escaped);
    const boundaryReader = checkoutSourceAtRoot(boundaryRoot);
    const boundaryInput = { ...input, requiredScenes: ['supervisors/JUDGE-UP-NO-SCENE-0-4-22'] };
    for (const [label, modulePath] of [
      ['out-of-repo', '../outside-scene.ts'],
      ['escaping-symlink', 'src/escaped-scene.ts'],
      ['missing-file', 'src/missing-scene.ts'],
    ] as const) {
      const rejected = assessSimEvidence(boundaryInput, {
        summaries,
        sourceAt: boundaryReader,
        sceneModule: () => modulePath,
      });
      const observed = rejected.need === 'met' ? rejected.note : rejected.need === 'missing' ? rejected.why : rejected.need;
      ctx.recorder.event('judge.checkout-boundary', { label, expected: 'need=missing with scene absent at all cited PR heads', observed });
      if (rejected.need !== 'missing') {
        return simWorldFailure(JSON.stringify({ label, expected: 'need=missing with scene absent at all cited PR heads', observed }), `Checkout boundary accepted ${label}`);
      }
    }

    const unreadable = assessSimEvidence(input, { summaries, sourceAt: () => null });
    ctx.recorder.event('judge.unreadable', { unreadable });
    if (unreadable.need !== 'missing' || !unreadable.why.includes('at receipt head abababababab (PR #40700) is unreadable')) {
      return simWorldFailure(JSON.stringify(unreadable), 'Expected an explicit unreadable head to block signing');
    }
    return { ok: true };
  },
}];
