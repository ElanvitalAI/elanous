import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Glob } from 'bun';
import { runtimeRoot } from '../../../instance/cli-bin.js';
import { fleetRepair } from '../../../kit/fleet-conductor/light-repair.js';
import type { SimWorldScenario } from '../types.js';

export function checkGuardedRepair(): void {
  const root = runtimeRoot();
  const starters: string[] = [];
  for (const dir of ['apps/desktop/src', 'src/rtcu']) {
    for (const name of new Glob('**/*.{ts,tsx,js,jsx}').scanSync(join(root, dir))) {
      if (/\.test\.[jt]sx?$/u.test(name)) continue;
      const file = `${dir}/${name}`;
      const text = readFileSync(join(root, file), 'utf8');
      if (/from ['"](?:node:)?child_process['"]|Bun\.spawn|utilityProcess\.fork|require\(['"](?:node:)?child_process['"]\)/u.test(text)
        && fleetRepair([file]).guarded.includes(file)) starters.push(file);
    }
  }
  assert.deepEqual(starters, [], 'files that start programs must stay guarded');
  assert.deepEqual(fleetRepair(['apps/desktop/src/shell/side-list.ts', 'src/part.ts']), {
    kept: null, guarded: ['apps/desktop/src/shell/side-list.ts'],
  });
  for (const file of ['apps/desktop/src/auto-update.ts', 'apps/desktop/src/browser-pane.ts', 'src/rtcu/multi-os/one-file-handover.ts']) {
    assert.ok(fleetRepair(['apps/desktop/src/shell/side-list.ts', file]).kept?.includes(file), file);
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-69360B37A225B9310FB3-REST-OPEN',
  title: 'Program starters remain outside the fleet repair allowance',
  async run(ctx) {
    try {
      checkGuardedRepair();
      ctx.recorder.event('guarded-repair-checked', { starters: 'none allowed', previousRules: 'kept' });
      return { ok: true };
    } catch (error) { return { ok: false, diff: String(error) }; }
  },
}];
