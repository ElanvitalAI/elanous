// SIMKIT-DESIGN-AB-VERDICT-3 — Processed metric events reach the A/B verdict.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parse as parseYaml } from 'yaml';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { runSimKitAb } from '../../simkit/ab.js';
import {
  contrastRatio,
  countClicks,
  countOverflows,
  countSmallTargets,
  type Bounds,
  type Size,
} from '../../simkit/design-metrics.js';
import { loadSimKitPolicy } from '../../simkit/policy.js';
import { readSceneMetrics, SIMKIT_METRIC_EVENT, type SimKitReceipt } from '../../simkit/receipt.js';
import type { SimWorldScenario } from '../types.js';

/** Report missing scene registrations without treating absent evidence as coverage. */
export function desktopDesignScenes(required: readonly string[], registered: readonly string[]): {
  readonly status: 'covered' | 'missing';
  readonly missing: readonly string[];
  readonly reason: string;
  readonly nextAction: string;
} {
  const known = new Set(registered);
  const missing = [...new Set(required.filter((scene) => !known.has(scene)))].sort();
  return missing.length
    ? { status: 'missing', missing, reason: 'desktop design scenes are not registered', nextAction: 'register the missing scenes' }
    : { status: 'covered', missing, reason: 'all required desktop design scenes are registered', nextAction: 'run the registered scenes' };
}

export const JUDGING_POLICY_FILE = resolve(import.meta.dir, '../../../../graphs/policies/judging.yaml');

export interface DesktopPrPolicy {
  readonly paths: readonly string[];
  readonly worlds: readonly string[];
}

/** judging.sim_evidence.desktop_pr — a missing or malformed block binds nothing (paths []). */
export function loadDesktopPrPolicy(file: string = JUDGING_POLICY_FILE): DesktopPrPolicy {
  const doc = parseYaml(readFileSync(file, 'utf8')) as { sim_evidence?: { desktop_pr?: { paths?: unknown; worlds?: unknown } } } | null;
  const block = doc?.sim_evidence?.desktop_pr;
  const strings = (v: unknown) => (Array.isArray(v) && v.every((s) => typeof s === 'string') ? (v as string[]) : []);
  return { paths: strings(block?.paths), worlds: strings(block?.worlds) };
}

/** Scenes a desktop PR binds: registered scenes of the policy worlds whose id carries a changed desktop file's stem as whole tokens. */
export function desktopPrScenes(files: readonly string[], index: ReadonlyMap<string, string>, policy: DesktopPrPolicy = loadDesktopPrPolicy()): string[] {
  const stems = [...new Set(files.filter((f) => policy.paths.some((p) => f.startsWith(p))).map((f) => basename(f).split('.')[0]!.toLowerCase()).filter(Boolean))];
  if (!stems.length) return [];
  const worlds = new Set(policy.worlds);
  const out: string[] = [];
  for (const [scene, world] of index) {
    const tokens = `-${scene.toLowerCase()}-`;
    if (worlds.has(world) && stems.some((stem) => tokens.includes(`-${stem}-`))) out.push(scene);
  }
  return out.sort();
}

interface DesignFixture {
  readonly colorPairs: ReadonlyArray<readonly [string, string]>;
  readonly targets: readonly Size[];
  readonly container: Bounds;
  readonly elements: readonly Bounds[];
  readonly actions: readonly string[];
}

function measureDesignFixture(fixture: DesignFixture): Record<string, number> {
  return {
    contrastFailures: fixture.colorPairs.filter(([fg, bg]) => contrastRatio(fg, bg) < 4.5).length,
    touchTargetFailures: countSmallTargets(fixture.targets),
    overflowCount: countOverflows(fixture.container, fixture.elements),
    clickCount: countClicks(fixture.actions),
    timeMs: 100,
  };
}

const CONTAINER: Bounds = { x: 0, y: 0, width: 320, height: 240 };

const BASE_FIXTURE: DesignFixture = {
  colorPairs: [
    ['#999999', '#ffffff'], // fails 4.5 contrast threshold
    ['#111111', '#ffffff'],
  ],
  targets: [
    { width: 32, height: 32 }, // fails 44px touch target threshold
    { width: 48, height: 48 },
  ],
  container: CONTAINER,
  elements: [
    { x: 0, y: 0, width: 340, height: 40 }, // overflows container width
    { x: 16, y: 60, width: 200, height: 40 },
  ],
  actions: ['focus', 'click', 'click', 'click'],
};

const IMPROVED_FIXTURE: DesignFixture = {
  colorPairs: [
    ['#333333', '#ffffff'],
    ['#111111', '#ffffff'],
  ],
  targets: [
    { width: 48, height: 44 },
    { width: 52, height: 48 },
  ],
  container: CONTAINER,
  elements: [
    { x: 0, y: 0, width: 320, height: 40 },
    { x: 16, y: 60, width: 200, height: 40 },
  ],
  actions: ['focus', 'click', 'click'],
};

const REGRESSED_FIXTURE: DesignFixture = {
  ...IMPROVED_FIXTURE,
  targets: [
    { width: 36, height: 36 }, // shrinks touch target below 44px despite better contrast
    { width: 48, height: 48 },
  ],
  actions: ['focus', 'click', 'click', 'click', 'click'],
};

async function runCase(
  caseName: string,
  fixtures: { readonly a: DesignFixture; readonly b: DesignFixture },
  seed: number,
  engine: 'legacy' | 'graph',
  universeRoot: string,
  policy: ReturnType<typeof loadSimKitPolicy>,
) {
  const caseRoot = join(universeRoot, `case-${caseName}-${engine}-${seed}`);
  const aDir = join(caseRoot, 'side-a');
  const bDir = join(caseRoot, 'side-b');
  mkdirSync(aDir, { recursive: true });
  mkdirSync(bDir, { recursive: true });

  const result = await runSimKitAb({
    pack: 'desktop/SIMKIT-DESIGN-AB-METRIC-EVENT',
    world: 'desktop',
    a: { ref: aDir, env: { CASE: caseName, SIDE: 'a' } },
    b: { ref: bDir, env: { CASE: caseName, SIDE: 'b' } },
    seeds: [seed],
    engine,
    parent: caseRoot,
    policy,
    git: () => ({ status: 0, stdout: '0'.repeat(40) + '\n', stderr: '' }),
    runSide: async (side, dir) => {
      const metrics = measureDesignFixture(fixtures[side]);
      writeFileSync(join(dir, 'events.jsonl'), `${JSON.stringify({ kind: SIMKIT_METRIC_EVENT, data: metrics })}\n`);
      const parsed = readSceneMetrics(dir);
      return {
        runs: [{ scene: 'SIMKIT-DESIGN-AB-METRIC-EVENT', seed, engine, ok: true, dir, verdict: 'pass', expected: 'green', metrics: { hints: 0 } }],
        totals: { runs: 1, pass: 1, failures: 0, wallMs: 100, metrics: parsed },
      } as unknown as SimKitReceipt;
    },
  });
  return result.receipt;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SIMKIT-DESIGN-AB-METRIC-EVENT',
    title: 'Processed metric events reach the A/B verdict',
    async run(ctx) {
      const policy = loadSimKitPolicy();
      const engine = ctx.engine === 'graph' ? 'graph' : 'legacy';

      const improved = await runCase('improved', { a: BASE_FIXTURE, b: IMPROVED_FIXTURE }, ctx.seed, engine, ctx.universeRoot, policy);
      const regressed = await runCase('regressed', { a: IMPROVED_FIXTURE, b: REGRESSED_FIXTURE }, ctx.seed, engine, ctx.universeRoot, policy);
      const tied = await runCase('tied', { a: IMPROVED_FIXTURE, b: IMPROVED_FIXTURE }, ctx.seed, engine, ctx.universeRoot, policy);

      const actual = {
        improvedVerdict: improved.verdict,
        improvedInput: improved.axes?.input ?? null,
        regressedVerdict: regressed.verdict,
        regressedTouchDelta: regressed.axes?.input.touch_target_failures_delta ?? null,
        tiedVerdict: tied.verdict,
      };
      const expected = {
        improvedVerdict: 'b-better',
        improvedInput: {
          completion_a: 1,
          completion_b: 1,
          completion_delta: 0,
          hint_free_delta: 0,
          time_ratio: 1,
          time_axis: 0,
          time_from_metric: 1,
          contrast_failures_delta: -1,
          touch_target_failures_delta: -1,
          overflow_count_delta: -1,
          click_count_delta: -1,
          b_new_failures: 0,
        },
        regressedVerdict: 'b-regressed',
        regressedTouchDelta: 1,
        tiedVerdict: 'tie',
      };

      // This is a simulated CLI child, not a production capsule dispatch. Keep its state and
      // A/B receipts inside the scene universe, and do not inherit production-only markers.
      const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: ctx.universeRoot };
      delete env.ELANOUS_CAPSULE_PROD_DISPATCH;
      delete env.ELANOUS_CONFIG_DIR;
      const root = resolve(import.meta.dir, '../../../..');
      const child = spawnElanousSync(['--test', '--config-dir', join(ctx.universeRoot, 'cli-config'),
        'sim', 'ab', 'desktop/simkit-design-ab', '--a', 'HEAD', '--b', 'HEAD',
        '--a-env', 'DESIGN_AB_VARIANT=base', '--b-env', 'DESIGN_AB_VARIANT=base',
        '--seeds', '1', '--engine', engine, '--json'], { cwd: root, stateDir: join(ctx.universeRoot, 'cli-config'), env, encoding: 'utf8', timeout: 60_000 });
      const stdout = String(child.stdout ?? '');
      if (child.status !== 0) return { ok: false, reason: 'Real sim ab command failed', diff: `exit ${child.status}: ${stdout}\n${child.stderr ?? child.error}` };
      let receipt: { verdict?: string; axes?: { input?: Record<string, number> } };
      try {
        const result = JSON.parse(stdout) as { receiptPath: string };
        receipt = JSON.parse(readFileSync(result.receiptPath, 'utf8'));
      } catch (error) {
        return { ok: false, reason: 'Real sim ab receipt missing or invalid', diff: String(error) };
      }
      const input = receipt.axes?.input;
      const real = { verdict: receipt.verdict, contrast: input?.contrast_failures_delta, targets: input?.touch_target_failures_delta,
        overflow: input?.overflow_count_delta, clicks: input?.click_count_delta };
      ctx.recorder.event('desktop.design-ab.real-cli', real);
      if (!isDeepStrictEqual(real, { verdict: 'tie', contrast: 0, targets: 0, overflow: 0, clicks: 0 })) {
        return { ok: false, reason: 'Real sim ab verdict or design deltas mismatch', diff: JSON.stringify(real) };
      }

      ctx.recorder.event('desktop.design-ab', actual);
      ctx.recorder.event(SIMKIT_METRIC_EVENT, {
        calls: 3,
        completed: 3,
        hints: 0,
        tasks: 3,
        timeMs: 30,
      });

      if (!isDeepStrictEqual(actual, expected)) {
        return {
          ok: false,
          diff: JSON.stringify({ expected, actual }),
          reason: 'desktop design A/B metric verdict mismatch',
        };
      }
      return { ok: true, reason: 'processed design metric events reached expected A/B verdicts' };
    },
  },
];
