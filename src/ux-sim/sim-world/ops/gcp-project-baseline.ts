import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

// Source checks establish only the inspected commit's text, not live cloud state
// or the ownership/existence of a project-placement guard.
async function inspectBaseline(ctx: SimWorldScenarioContext, cwd: string): Promise<SimWorldScenarioOutcome> {
    let commit: string;
    let read: (path: string) => string;
    try {
      commit = execFileSync('git', ['rev-parse', '--verify', 'origin/main^{commit}'], { encoding: 'utf8', cwd }).trim();
      read = (path: string) => execFileSync('git', ['show', `${commit}:${path}`], { encoding: 'utf8', cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      return { ok: false, diff: `origin/main commit unavailable: ${String(error)}` };
    }
    let spot: string, graph: string, resourceMap: string, cloud: string, policy: string, trigger: string, recipes: string;
    try {
      spot = read('scripts/res/spot-actuator.sh');
      graph = read('src/res-graphs/spot-workers.ts');
      resourceMap = read('scripts/resource-map-check.ts');
      cloud = read('src/hooks/error-report-cloud.ts');
      policy = read('graphs/policies/guardian-spot-workers.yaml');
      trigger = read('graphs/triggers/guardian-spot-workers.yaml');
      recipes = read('graphs/triggers/recipes.yaml');
    } catch (error) {
      return { ok: false, diff: `baseline source unavailable at ${commit}: ${String(error)}` };
    }
    ctx.recorder.event('gcp.baseline.provenance', {
      ref: 'origin/main', commit, source: 'git show <commit>:<path>',
      paths: ['scripts/res/spot-actuator.sh', 'src/res-graphs/spot-workers.ts', 'scripts/resource-map-check.ts',
        'src/hooks/error-report-cloud.ts', 'graphs/policies/guardian-spot-workers.yaml',
        'graphs/triggers/guardian-spot-workers.yaml', 'graphs/triggers/recipes.yaml'],
    });
    const checks = {
      spotGuardConnected: trigger.includes("recipe: 'cmd:res-spot-guard'")
        && /src\/res-graphs\/spot-workers\.ts"? guard/u.test(recipes)
        && graph.includes("case 'guard':")
        && graph.includes('nodeGuard(d)')
        && graph.includes('const candidates = guardSpot(fleet, facts,'),
      spotPolicyTargetsPearl: policy.includes('gcp: { project: example-project,'),
      graphUsesActuator: graph.includes("'scripts', 'res', 'spot-actuator.sh'"),
      actuatorReadsOfferProject: spot.includes('gproj=$(j .project)') || spot.includes('gproj=.project'),
      actuatorCreatesInOfferProject: spot.includes('gcloud compute instances create "elanous-$host"') && spot.includes('--project "$gproj"'),
      ownerGuardIsNotPlacement: spot.includes('Never touches an instance without the owner=guardian-spot mark'),
      resourceMapIsCredentialScan: resourceMap.includes('credentialIdsWithEmptyFreeFallback') && resourceMap.includes("'catalog/resources.yaml'"),
      errorReportDefaultIsPearl: cloud.includes("const DEFAULT_PROJECT_ID = 'example-project';"),
    };
    ctx.recorder.event('gcp.baseline.source-check', checks);
    ctx.recorder.event('gcp.baseline.live-status', {
      projects: 'unverified', pearlAssets: 'unverified', userFacingLocations: 'unverified',
      vmStates: 'unverified', projectPlacementGuard: 'unverified', syntheticDenial: 'unverified',
      reason: 'live cloud checks were not performed; source search does not establish cloud state or guard absence',
    });
    const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
    return failed.length ? { ok: false, diff: `baseline source checks failed: ${failed.join(', ')}` } : { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GCP-PROJECT-BASELINE',
  title: 'Inspect origin/main source; live cloud status and placement guard remain unverified',
  run: ctx => inspectBaseline(ctx, process.cwd()),
}, {
  id: 'GCP-PROJECT-BASELINE-DIVERGENT-WORKTREE',
  title: 'Synthetic worktree differs from the inspected origin/main commit',
  async run(ctx) {
    const parent = join(process.cwd(), '.elanous-test');
    mkdirSync(parent, { recursive: true });
    const worktree = mkdtempSync(join(parent, 'gcp-baseline-'));
    try {
      const path = join(worktree, 'src/hooks/error-report-cloud.ts');
      mkdirSync(join(worktree, 'src/hooks'), { recursive: true });
      writeFileSync(path, "const DEFAULT_PROJECT_ID = 'synthetic-other-project';\n");
      const events: Array<[string, unknown]> = [];
      const recorder = { ...ctx.recorder, event: (name: string, data?: Readonly<Record<string, unknown>>) => {
        events.push([name, data]);
        ctx.recorder.event(name, data);
      } };
      const result = await inspectBaseline({ ...ctx, recorder }, worktree);
      const checks = events.find(([name]) => name === 'gcp.baseline.source-check')?.[1] as { errorReportDefaultIsPearl?: boolean } | undefined;
      ctx.recorder.event('gcp.baseline.synthetic-worktree', {
        worktreeDefault: 'synthetic-other-project', baselineDefaultIsPearl: checks?.errorReportDefaultIsPearl,
      });
      return result.ok && checks?.errorReportDefaultIsPearl === true
        ? { ok: true } : { ok: false, diff: 'divergent worktree was confused with baseline commit' };
    } finally { rmSync(worktree, { recursive: true, force: true }); }
  },
}];
