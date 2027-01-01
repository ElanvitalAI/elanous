import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultLandDeps } from '../../../cli/land-graph-cli.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import type { SimWorldScenario } from '../types.js';
import { world } from './main-repair-named-fixture.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FLOOR-ACCEPTS-ANOTHER-REAL-SCENE',
  title: 'A named missing scene and a missing option stay refused',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'goal-floor'), w = world(root);
    const state = join(root, 'state'), cfg = join(root, 'cfg'), ledger = join(state, 'loop-agents/fleet-conductor');
    mkdirSync(ledger, { recursive: true }); mkdirSync(cfg, { recursive: true });
    writeFileSync(join(cfg, 'config.json'), JSON.stringify({ land: { graph: { repo: w.cwd } } }));
    writeFileSync(join(ledger, 'ledger.json'), JSON.stringify({ goals: {
      named: { id: 'NAMED-SCENE', pr: 7, goal: 'Task: Run land/NAMED-SCENE.\n필수 장면: land/NAMED-SCENE' },
      option: { id: 'MISSING-OPTION', pr: 8, goal: 'Task: Add an option.\n필수 옵션: --required-option' },
      file: { id: 'MISSING-FILE', pr: 9, goal: 'Task: Add a file.\n필수 파일: src/absent-required.ts' },
      unnamed: { id: 'UNNAMED-SCENE', pr: 10, goal: 'Task: Exercise the actual gate.\n필수 장면: land/MADE-UP-PROOF' },
    } }));
    setElanousConfigDir(cfg);
    try {
      const deps = defaultLandDeps({ stateRoot: state });
      const pr = { number: 7, head: w.head, base: 'main', state: 'OPEN' as const, draft: false, title: 'fleet', author: 'sim', files: w.files, body: '' };
      const named = deps.reviewHold!(pr, null), option = deps.reviewHold!({ ...pr, number: 8 }, null);
      if (!named || named.admit !== false || !named.why.includes('goal-floor-miss: scene:land/NAMED-SCENE'))
        return { ok: false, reason: 'named missing scene was not refused', diff: JSON.stringify(named) };
      if (!option || option.admit !== false || !option.why.includes('goal-floor-miss: option:--required-option'))
        return { ok: false, reason: 'missing option was not refused', diff: JSON.stringify(option) };
      const file = deps.reviewHold!({ ...pr, number: 9 }, null);
      if (!file || file.admit !== false || !file.why.includes('goal-floor-miss: file:src/absent-required.ts'))
        return { ok: false, reason: 'missing file was not refused', diff: JSON.stringify(file) };
      const unmeasured = deps.reviewHold!({ ...pr, number: 10 }, null);
      if (!unmeasured || unmeasured.admit !== false || !unmeasured.why.includes('goal-floor-miss: scene:land/MADE-UP-PROOF'))
        return { ok: false, reason: 'unmeasured replacement was not refused', diff: JSON.stringify(unmeasured) };
      return { ok: true };
    } finally { resetElanousConfigDir(); }
  },
}];
