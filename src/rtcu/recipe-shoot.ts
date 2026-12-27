import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Rect, ScreenFrame, LedgeredActResult } from '../../apps/desktop/src/computer-use-ledger.js';
import { desktopOnly } from '../platform/desktop-only.js';
import policy from '../../graphs/policies/computer-use.yaml';
import { runWithRecipe, type RecipeStore, type RecipeDriver, type ScreenView } from '../graph-runner/capability-providers/computer-use-recipe.js';
import type { Shot } from '../kit/atelier-storyboard/shotlist.js';
import { readMotionCapture, writeMotionTracks, type MotionStep } from '../video-pipeline/onboarding-recording.js';
import { requestRecipeCellForShot, type StoryboardRecipeRequestOptions } from './storyboard-recipe-request.js';

export interface ShootRecipeOptions {
  /** Open a board cell automatically when the shot's recipe is missing (default: true). */
  readonly requestCell?: boolean;
  readonly requestOptions?: StoryboardRecipeRequestOptions;
}

const login = new RegExp(policy.recipe_shoot.login_re, 'i');
const sensitive = new RegExp(policy.recipe_shoot.sensitive_field_re, 'i');

// A caller cannot opt into execution just by setting driver.mode.
const drivers = new WeakSet<RecipeDriver>();
export const isShootDriver = (driver: RecipeDriver) => drivers.has(driver);

interface ShootHost {
  readonly allowedApps: readonly string[];
  observe(): Promise<{ view: ScreenView; frame: ScreenFrame; login: boolean }>;
  perform(line: string, signal: AbortSignal): Promise<LedgeredActResult>;
}

// Check independent motion labels against the native masks before even the pending row is written.
function uncovered(frame: ScreenFrame, masks: readonly { rect: Rect }[]) {
  const { width, height, pixels } = frame;
  if (![width, height].every(n => Number.isSafeInteger(n) && n > 0) || pixels.length !== width * height * 4)
    throw Error('Invalid capture size');
  return frame.regions.filter(({ rect, role, name }) => {
    const [x, y, r, b] = rect;
    if (rect.length !== 4 || !rect.every(Number.isSafeInteger) || x < 0 || y < 0 || r > width || b > height || x >= r || y >= b)
      throw Error('Invalid capture region');
    return sensitive.test(`${role ?? ''} ${name ?? ''}`) &&
      !masks.some(({ rect: [l, t, right, bottom] }) => l <= x && t <= y && right >= r && bottom >= b);
  });
}

export async function shootRecipe(
  shot: Shot,
  store: RecipeStore,
  host: ShootHost,
  root: string,
  runId: string,
  options?: ShootRecipeOptions,
) {
  const capture = shot.capture;
  if (!capture) throw Error('Expected a capture shot');
  const recipe = capture.recipeKey && store.load(capture.recipeKey);
  if (!recipe) {
    const cell = options?.requestCell === false
      ? undefined
      : requestRecipeCellForShot(shot, store, options?.requestOptions);
    return {
      status: 'needs-recipe',
      modelCalls: 0,
      ...(cell && (cell.status === 'requested' || cell.status === 'already-requested') ? { cell } : {}),
    } as const;
  }
  if (!host.allowedApps.includes(recipe.target_app)) return { status: 'blocked', modelCalls: 0 } as const;
  const count = recipe.steps.length;
  const duration = Math.round(shot.dur_s * 1000);
  if (!/^[\w-]+$/.test(runId) || !Number.isSafeInteger(duration) || duration < count ||
      capture.reasons.length !== count || capture.reasons.some(r => !r.trim())) throw Error('Invalid shoot plan');
  const parent = realpathSync(root);
  for (let p = parent; ; p = dirname(p)) {
    if (statSync(join(p, '.git'), { throwIfNoEntry: false })?.isFile() || existsSync(join(p, '.git', 'HEAD'))) throw Error('Record outside the checkout');
    if (dirname(p) === p) break;
  }
  const { createScreenLedger, runLedgeredAction } = await desktopOnly(() => import('../../apps/desktop/src/computer-use-ledger.js'));
  const dir = join(parent, runId);
  mkdirSync(dir, { mode: 0o700 });
  const ledger = createScreenLedger({ dir, runId, allowedApps: [recipe.target_app] });
  const steps: MotionStep[] = [];
  // Presentation timestamps follow the storyboard, independent of host latency.
  const time = (index: number) => Math.round(index * duration / count);
  const stop = new Error('Capture stopped');
  let frame: ScreenFrame;
  let status = 'stopped';
  let modelCalls = 0;
  try {
    const driver: RecipeDriver = {
      mode: 'shoot',
      async observe() {
        const sample = await host.observe();
        if (sample.login !== false || login.test(sample.view.title)) {
          status = 'login';
          ledger.stop(status);
          throw stop;
        }
        if (sample.view.app !== recipe.target_app || sample.frame.app !== recipe.target_app) throw stop;
        frame = structuredClone(sample.frame);
        return sample.view;
      },
      async perform(line, step) {
        const i = steps.length;
        const misses = uncovered(frame, ledger.redact(frame).masked);
        const safe = { ...frame, regions: frame.regions.map(r => misses.includes(r) ? { ...r, motionMask: true } : r) };
        let sourceSeq: number | undefined;
        const action = await runLedgeredAction({ ...ledger, append(input) {
          const row = ledger.append(input);
          if (input.result === 'pending' || input.result === 'blocked') {
            sourceSeq = row.seq;
            for (const miss of misses) ledger.proposeMask(row.seq, miss.rect);
          }
          return row;
        } }, {
          frame: safe, line: step.verb === 'type' ? 'type [redacted]' : line, reason: capture.reasons[i],
        }, (_, signal) => host.perform(line, signal));
        if (!action.acted || !action.row?.frameFile || action.result !== 'done' || sourceSeq === undefined) throw stop;
        const row = action.row;
        steps.push({ start_ms: time(i), end_ms: time(i + 1), frame: action.row.frameFile,
          width: frame.width, height: frame.height, sourceSeq, reason: row.reason!,
          // Compare the stored, masked RGBA region, not private pixels or run metadata.
          frameSha256: createHash('sha256').update(readFileSync(join(dir, action.row.frameFile))).digest('hex') });
      },
    };
    drivers.add(driver);
    const result = await runWithRecipe(recipe, {
      scenario: runId, now: Date.now, driver,
      store: { load: key => key === recipe.key ? recipe : null, save: () => false,
        reactions: () => store.reactions(), appendReaction: row => store.appendReaction({ ...row, runId }) },
      planner: async () => { throw Error('No planning during a shoot'); },
    });
    modelCalls = result.modelCalls;
    status = result.outcome;
  } catch (error) {
    if (error !== stop) throw error;
  } finally { ledger.close?.(); }
  writeMotionTracks(dir, runId, shot.id, steps, status === 'done');
  if (status === 'done' && !readMotionCapture(dir).ok) throw Error('Completed capture failed masked frame verification');
  return { status, modelCalls, runId, dir };
}
