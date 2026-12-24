// MAIN-TYPES-4BE982387155: compile the two real scene modules and exercise the doctor and judge doors.
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { assessSimEvidence, type SimSummaryIn } from '../../../kit/requirement-judge/sim-evidence.js';
import { simWorldScenarios as doctorScenes } from '../mail/doctor-rx-order-repair.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const doctor = 'src/ux-sim/sim-world/mail/doctor-rx-order-repair.ts';
const judge = 'src/ux-sim/sim-world/supervisors/judge-landed-head-review-carry.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-4BE982387155-PROOF',
  title: 'Doctor report and judge summaries retain their types',
  async run(ctx) {
    // A focused compiler invocation still loads real imports, without starting a whole-repository tsc.
    const checked = spawnSync(join(repo, 'node_modules/.bin/tsgo'), ['--ignoreConfig', '--noEmit', '--strict', '--skipLibCheck',
      '--target', 'es2022', '--module', 'esnext', '--moduleResolution', 'bundler', '--types', 'bun-types', doctor, judge],
    { cwd: repo, encoding: 'utf8', timeout: 120_000 });
    const output = `${checked.stdout ?? ''}${checked.stderr ?? ''}`;
    if (checked.error || (checked.status !== 0 && (checked.status !== 1 || !output.includes('error TS'))))
      return simWorldFailure(`Focused type checker did not complete: ${String(checked.error ?? output)}`);
    const targetErrors = output.split('\n').filter(line => (line.startsWith(`${doctor}(`) || line.startsWith(`${judge}(`)) && line.includes('error TS'));
    ctx.recorder.event('main-types.compiler', { status: checked.status, targetErrors });
    if (targetErrors.length !== 0) return simWorldFailure(`Target type errors: ${targetErrors.join(' | ')}`);

    // Exercise the existing real doctor act → order → overdue ledger path, including repeated ticks and closure.
    const doctorScene = doctorScenes.find(scene => scene.id === 'DOCTOR-RX-OPEN-73H-LADDER-EXHAUSTED-REPAIR');
    if (!doctorScene) return simWorldFailure('Doctor repair scene is missing');
    const outcome = await doctorScene.run(ctx);
    if (!outcome.ok) return outcome;

    // A real judge consumes the same strongly typed callback shape as the repaired scene.
    const head = 'a'.repeat(40);
    const scene = 'JUDGE-LANDED-HEAD-REVIEW-CARRY';
    const summaries: readonly SimSummaryIn[] = [1, 2, 3, 4, 5].map(seed => ({
      runId: `123-${head.slice(0, 12)}-s${seed}-${scene}`,
      summary: { scenarios: (['legacy', 'graph'] as const).map(engine => ({
        world: 'supervisors', scenario: scene, engine, seed, expected: 'green', actual: 'pass', verdict: 'pass',
        diffFirstLine: null, observedReason: null, dir: 'd', wallMs: 1,
      })) },
    }));
    const assess = (rows: readonly SimSummaryIn[]) => assessSimEvidence({ cellId: 'CARRY', criterion: '', e4Line: null,
      requiredScenes: ['supervisors/JUDGE-LANDED-HEAD-REVIEW-CARRY'], prs: [{ pr: 123, head, scenes: [] }] },
    { summaries: rows, injectedWhy: () => null, sceneModule: () => null });
    const good = assess(summaries);
    const absent = assess([]);
    ctx.recorder.event('main-types.judge', { good: good.need, absent: absent.need });
    if (good.need !== 'met' || absent.need !== 'missing')
      return simWorldFailure(`Judge expected met/missing; observed ${good.need}/${absent.need}`);
    return { ok: true };
  },
}];
