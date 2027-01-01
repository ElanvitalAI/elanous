import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createRecipeStore } from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import { feedPolicy, runOfficeQaFarm, type OfficeClone, type OfficeRecipe, type WalkRow } from '../../../office-qa/installer-walk.js';
import { wholeThenBrokenOffThenWhole } from '../clean-second-run.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

type Edge = 'happy' | 'changed-ui' | 'slow-feed' | 'secure-desktop' | 'stop';
export async function proveOfficeWalk(ctx: SimWorldScenarioContext, edge: Edge, run = runOfficeQaFarm) {
  const rows: WalkRow[] = [];
  const calls: string[] = [];
  let arrived = 0;
  let performed = 0;
  let release!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  let changed = false;
  let blocked = false;
  let polls = 0;
  const stores: ReturnType<typeof createRecipeStore>[] = [];
  const workDir = mkdtempSync(join(ctx.universeRoot, 'office-qa-walk-'));
  try {
    // 출처: OFFICE-QA-INSTALLER-WALK acceptance requires three parallel clones.
    const clones: OfficeClone[] = Array.from({ length: 3 }, (_, index) => {
      const handle = `fixture-${index}`;
      const store = createRecipeStore(join(workDir, handle), 'synthetic-signing-key');
      stores.push(store);
      let entered = false;
      let position = 0;
      return {
        handle, targetApp: 'Fixture', stopped: () => edge === 'stop' && blocked,
        secureDesktop: async () => edge === 'secure-desktop' && blocked,
        verdict: async step => { assert.equal(step.target.layer, 'api'); return 'allow'; },
        capture: async (recipe, step) => `${handle}/${recipe}/${step}`,
        feedReady: async () => { polls++; return edge !== 'slow-feed'; },
        wait: async () => {}, emit: async row => { rows.push(row); },
        deps(recipe: OfficeRecipe) {
          position = 0;
          return {
            store, now: () => 0, scenario: `${handle}/${recipe}`,
            planner: async req => {
              calls.push(req.from ? 'replan' : 'plan');
              return { ok: true, lines: ['click 5 5', 'click 5 5'] };
            },
            driver: {
              mode: 'dry-run',
              async observe() {
                if (!entered) {
                  entered = true;
                  if (++arrived === 3) release();
                  // wait-reason: clones that do not walk side by side never meet here; the scene then ends red instead of hanging
                  let late: ReturnType<typeof setTimeout> | undefined;
                  await Promise.race([barrier, new Promise<never>((_, reject) => { late = setTimeout(() => reject(new Error('the three clones did not walk side by side')), 20_000); })]);
                  clearTimeout(late);
                }
                const name = `${recipe}-${position}${changed && recipe === 'installer' ? '-changed' : ''}`;
                return { app: 'Fixture', title: position === 2 ? 'Complete' : 'Setup',
                  elements: position === 2 ? [] : (['pixel', 'api'] as const).map(layer =>
                    ({ layer, role: 'button', name, box: { x: 0, y: 0, w: 10, h: 10 } })) };
              },
              async perform() { position++; performed++; },
            },
          };
        },
      };
    });
    const first = await run(clones);
    const walked = [...rows];
    assert.equal(arrived, 3);
    // No shadow run: every captured step was really done on its clone, and every walk ends with its own result row.
    assert.equal(performed, walked.filter(r => r.event === 'capture').length);
    assert.equal(walked.filter(r => r.event === 'result').length, first.flat().length);
    assert.equal(rows.filter(r => r.event === 'capture').length, edge === 'slow-feed' ? 12 : 18);
    assert.equal(new Set(rows.filter(r => r.captureHandle).map(r => r.captureHandle)).size, edge === 'slow-feed' ? 12 : 18);
    assert.ok(first.every(receipts => receipts.length === 3));
    assert.ok(first.every(receipts => receipts.map(r => r.recipe).join(',') === 'installer,onboarding,auto-update'));
    if (edge === 'slow-feed') {
      assert.equal(feedPolicy.timeoutMs, 30000);
      assert.equal(feedPolicy.pollMs, 1000);
      assert.equal(feedPolicy.maxPolls, 30);
      assert.ok(first.every(receipts => receipts.at(-1)?.reason === 'update-feed-timeout'));
      assert.equal(polls, 30 * clones.length);
      assert.equal(rows.filter(r => r.event === 'wait' && r.reason === 'update-feed-pending').length, polls);
      // The wait has ended for good: nothing asks the feed again and nothing more is written.
      const [asked, written] = [polls, rows.length];
      await Bun.sleep(20);
      assert.equal(polls, asked, 'the feed was asked again after the time-out');
      assert.equal(rows.length, written, 'a row was written after the time-out');
    } else {
      assert.ok(first.flat().every(r => r.reason === 'done'));
      rows.length = 0;
      changed = edge === 'changed-ui';
      blocked = edge === 'secure-desktop' || edge === 'stop';
      const second = await run(clones);
      if (blocked) {
        assert.ok(second.every(r => r.length === 1 && r[0]?.reason === (edge === 'stop' ? 'stopped' : 'needs-human')));
        assert.equal(rows.filter(r => r.event === 'capture').length, 0);
      } else {
        assert.ok(second.flat().every(r => r.reason === 'done'));
        assert.equal(rows.filter(r => r.event === 'capture').length, 18);
        assert.equal(calls.filter(c => c === 'replan').length, changed ? 3 : 0);
        for (const store of stores) {
          const repaired = store.reactions().filter(r => r.repair?.action === 'replanned');
          assert.equal(repaired.length, changed ? 1 : 0);
          if (changed) assert.equal(repaired[0]?.repair?.nextRevision, 2);
        }
      }
    }
    ctx.recorder.event('office-qa.walk', { edge, walked, rows, calls, polls });
    assert.ok(walked.some(r => r.event === 'capture' && r.captureHandle) && walked.some(r => r.event === 'result'), 'the walk recorded no step or no result');
    return { ok: true } as const;
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

export async function runOfficeQaInstallerWalkScene(ctx: SimWorldScenarioContext, run = runOfficeQaFarm) {
  await proveOfficeWalk(ctx, 'happy', run);
  await proveOfficeWalk(ctx, 'changed-ui', run);
  await proveOfficeWalk(ctx, 'slow-feed', run);
  await proveOfficeWalk(ctx, 'secure-desktop', run);
  await proveOfficeWalk(ctx, 'stop', run);
  return { ok: true } as const;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'OFFICE-QA-INSTALLER-WALK',
    title: 'Office QA installer, onboarding, and auto-update recipe walk across N parallel clones',
    run: context => wholeThenBrokenOffThenWhole(context, 'office-qa.walk', ctx => runOfficeQaInstallerWalkScene(ctx), true),
  },
  ...([
    ['GOAL-OFFICE-QA-INSTALLER-WALK-PROOF', 'happy'],
    ['OFFICE-QA-INSTALLER-UI-CHANGED', 'changed-ui'],
    ['OFFICE-QA-UPDATE-FEED-SLOW', 'slow-feed'],
    ['OFFICE-QA-SECURE-DESKTOP', 'secure-desktop'],
    ['OFFICE-QA-STOP-LATCH', 'stop'],
  ] as const).map(([id, edge]) => ({ id, title: `Office recipe walk: ${edge}`, run: (ctx: SimWorldScenarioContext) => proveOfficeWalk(ctx, edge) })),
];
