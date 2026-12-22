import { createHash } from 'node:crypto';
import { appendFileSync, copyFileSync, constants, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { replayBrowserScene } from '../ux-sim/simkit/browser-run.js';

/** A recipe name owns its first successful scene across run ids. Revisions must
 * satisfy that independent observation before any real browser action runs. */
export function browserRecipeRegression(root: string, runDir: string, name: string) {
  const dir = join(root, 'browser-regressions');
  const id = createHash('sha256').update(name).digest('hex');
  const baseline = join(dir, id + '.simkit.json');
  // Retain the obligation separately: loss of the scene is not a new demonstration.
  const required = join(dir, id + '.required');
  const requireScene = () => writeFileSync(required, '', { mode: 0o600 });
  return {
    async check(candidate: string) {
      const recorded = existsSync(baseline);
      if (!recorded && !existsSync(required)) return { ok: true, status: 'unrecorded' } as const;
      // Adopt baselines written before the obligation marker existed.
      if (recorded) requireScene();
      let result;
      try { result = await replayBrowserScene(baseline, candidate); }
      catch { result = { ok: false, diff: 'Regression scene unavailable or invalid.' } as const; }
      const row = { kind: 'recipe-regression', recipe: id, status: result.ok ? 'passed' : 'held',
        ...(!result.ok && { diff: result.diff }) };
      // A missing audit row must never permit a revised recipe to act.
      appendFileSync(join(runDir, 'recipe-regressions.jsonl'), JSON.stringify(row) + '\n', { mode: 0o600 });
      return { ...result, status: row.status };
    },
    remember(scene: { path?: string; error?: string }) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      requireScene();
      if (!scene.path) return;
      try { copyFileSync(scene.path, baseline, constants.COPYFILE_EXCL); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
    },
  };
}
