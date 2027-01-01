import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { actionFolders } from '../../../actions/list.js';
import { ownScripts, pressScript } from '../../../actions/own-run.js';
import { approveScript, reviewScript } from '../../../actions/own-scripts.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const FIRST_LINE_COUNT = 20; // source: #64526

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64526-PROOF',
  title: 'PR #64526 keeps first physical script output lines and compiles with main ProcessEnv assertion',
  async run(ctx) {
    const repoRoot = resolve(import.meta.dir, '../../../..');
    const ownRunSource = readFileSync(join(repoRoot, 'src/actions/own-run.ts'), 'utf8');
    if (!ownRunSource.includes('env: surroundings() as NodeJS.ProcessEnv')) {
      return simWorldFailure('src/actions/own-run.ts lacks NodeJS.ProcessEnv assertion required on main', 'missing ProcessEnv assertion');
    }

    const root = join(ctx.universeRoot, 'own-run-proof');
    const folders = { ...actionFolders(), mine: join(root, 'actions') };
    mkdirSync(folders.mine, { recursive: true });

    const id = 'lines-proof';
    writeFileSync(
      join(folders.mine, `${id}.sh`),
      `#!/bin/sh\n# elanous-action: {"id":"${id}","name":{"en":"${id}","ko":"${id}"},"takes":"none"}\nprintf '\\n'; i=1; while [ "$i" -le 21 ]; do echo "line $i"; i=$((i+1)); done\n`,
    );
    approveScript(root, reviewScript(root, `${id}.sh`));
    const script = ownScripts(folders).find((one) => one.id === id);
    if (!script) {
      return simWorldFailure('approved script was not discovered by ownScripts', id);
    }

    const res = await pressScript(script, {}, 'en', { folders });
    if (res.status !== 200 || res.body.said !== 'line 21') {
      return simWorldFailure('pressScript did not return expected last line', JSON.stringify(res));
    }

    const kept = JSON.parse(readFileSync(join(root, 'action-runs', `${id}.json`), 'utf8')) as { lines: string[] };
    if (kept.lines.length !== FIRST_LINE_COUNT || kept.lines[0] !== '' || kept.lines[FIRST_LINE_COUNT - 1] !== 'line 19') {
      return simWorldFailure('action-runs record did not retain first 20 physical lines including leading empty line', JSON.stringify(kept.lines));
    }

    ctx.recorder.event('land.repair.64526.proof', { ok: true, linesCount: kept.lines.length, first: kept.lines[0], last: kept.lines[FIRST_LINE_COUNT - 1] });
    return { ok: true };
  },
}];
