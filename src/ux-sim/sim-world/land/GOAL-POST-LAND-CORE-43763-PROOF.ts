import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-43763-PROOF',
  title: 'BrowserPane drive delegation and handoff',
  async run({ recorder, universeRoot }) {
    const desktop = new URL('../../../../apps/desktop/src/', import.meta.url);
    const result = spawnSync(process.execPath, [
      'test',
      fileURLToPath(new URL('browser-pane-drive-epoch.test.ts', desktop)),
      fileURLToPath(new URL('browser-pane-handoff.test.ts', desktop)),
    ], {
      encoding: 'utf8',
      env: { ...process.env, HOME: universeRoot, TMPDIR: universeRoot },
    });
    if (result.status === null) throw new Error(result.error?.message ?? 'BrowserPane test runner did not exit');
    const pass = result.status === 0;
    for (const claim of ['C1', 'E1', 'U1']) {
      recorder.event('done-when', { claim, pass, source: 'synthetic', status: result.status });
    }
    return pass ? { ok: true } : { ok: false, diff: result.stderr || result.stdout };
  },
}];
