import { join } from 'node:path';
import { policiesDir } from '../kit/ops-values/reader.js';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { runWithRecipe, type RecipeRunDeps, type RecipeStep } from '../graph-runner/capability-providers/computer-use-recipe.js';

const policy = parse(readFileSync(join(policiesDir(), 'office-qa-walk.yaml'), 'utf8'));
const bounded = (value: number, ceiling: number) => Math.max(1, Math.min(ceiling, Math.trunc(Number.isFinite(value) ? value : ceiling)));
export const feedPolicy = {
  timeoutMs: bounded(policy.feed.timeoutMs, 30000),
  pollMs: bounded(policy.feed.pollMs, 1000),
  maxPolls: bounded(policy.feed.maxPolls, 30),
};
const officeRecipes = ['installer', 'onboarding', 'auto-update'] as const;
export type OfficeRecipe = typeof officeRecipes[number];
export interface WalkRow {
  cloneHandle: string;
  recipe: OfficeRecipe;
  event: 'capture' | 'wait' | 'result';
  reason: string;
  step?: number;
  captureHandle?: string;
}
/** Integration port for WIN-VIRTUAL-OFFICE-CLONES / SKYDIVE-REMOTE-WIN-ACT.
 * Adapters own scoped stores, masked captures, supervisor verdicts and atomic stop enforcement.
 * No remote transport or clone provisioning is fabricated here.
 */
export interface OfficeClone {
  handle: string;
  targetApp: string;
  deps(recipe: OfficeRecipe): RecipeRunDeps;
  stopped(): boolean;
  secureDesktop(): Promise<boolean>;
  verdict(step: RecipeStep): Promise<'allow' | 'needs-human' | 'stop'>;
  capture(recipe: OfficeRecipe, step: number): Promise<string>;
  feedReady(signal: AbortSignal): Promise<boolean>;
  wait(ms: number, signal: AbortSignal): Promise<void>;
  emit(row: WalkRow): Promise<void>;
}
class Halt extends Error {}

async function walkOfficeClone(clone: OfficeClone) {
  const results: WalkRow[] = [];
  for (const recipe of officeRecipes) {
    const row = (event: WalkRow['event'], reason: string, extra: Partial<WalkRow> = {}): WalkRow =>
      ({ cloneHandle: clone.handle, recipe, event, reason, ...extra });
    const guard = async () => {
      if (clone.stopped()) throw new Halt('stopped');
      if (await clone.secureDesktop()) throw new Halt('needs-human');
      if (clone.stopped()) throw new Halt('stopped');
    };
    let reason: string;
    try {
      await guard();
      if (recipe === 'auto-update') {
        const controller = new AbortController();
        let timer: ReturnType<typeof setTimeout>;
        const timeout = new Promise<never>((_, reject) => {
          timer = setTimeout(() => { controller.abort(); reject(new Halt('update-feed-timeout')); }, feedPolicy.timeoutMs);
        });
        const poll = async () => {
          for (let attempt = 0; attempt < feedPolicy.maxPolls; attempt++) {
            if (controller.signal.aborted) throw new Halt('update-feed-timeout');
            await guard();
            if (controller.signal.aborted) throw new Halt('update-feed-timeout');
            const ready = await clone.feedReady(controller.signal);
            if (controller.signal.aborted) throw new Halt('update-feed-timeout');
            if (ready) return;
            await clone.emit(row('wait', 'update-feed-pending'));
            if (controller.signal.aborted) throw new Halt('update-feed-timeout');
            await clone.wait(feedPolicy.pollMs, controller.signal);
          }
          throw new Halt('update-feed-timeout');
        };
        const pollPromise = poll();
        try { await Promise.race([pollPromise, timeout]); }
        finally { clearTimeout(timer!); controller.abort(); await pollPromise.catch(() => {}); }
      }
      const deps = clone.deps(recipe);
      let stepNumber = 0;
      const result = await runWithRecipe({ goal: policy.recipes[recipe], target_app: clone.targetApp }, {
        ...deps,
        driver: {
          mode: deps.driver.mode,
          observe: async () => { await guard(); return deps.driver.observe(); },
          perform: async (line, step) => {
            await guard();
            const verdict = await clone.verdict(step);
            if (verdict !== 'allow') throw new Halt(verdict === 'stop' ? 'stopped' : verdict);
            await guard();
            await deps.driver.perform(line, step);
            const captureHandle = await clone.capture(recipe, ++stepNumber);
            if (!captureHandle) throw new Halt('capture-missing');
            await clone.emit(row('capture', 'step-complete', { step: stepNumber, captureHandle }));
          },
        },
        // API drive bypasses the per-step driver; this slice must not claim its capture coverage.
        windows: undefined,
      });
      reason = result.outcome;
    } catch (error) { reason = error instanceof Halt ? error.message : 'adapter-failed'; }
    const receipt = row('result', reason);
    await clone.emit(receipt);
    results.push(receipt);
    if (reason !== 'done') break;
  }
  return results;
}

/** One serial walk per clone, concurrent across distinct clone handles. */
export async function runOfficeQaFarm(clones: readonly OfficeClone[]) {
  if (new Set(clones.map(c => c.handle)).size !== clones.length) throw new Error('duplicate-clone-handle');
  return Promise.all(clones.map(walkOfficeClone));
}
