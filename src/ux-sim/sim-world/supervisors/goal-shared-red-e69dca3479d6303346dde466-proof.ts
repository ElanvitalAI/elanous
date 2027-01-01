import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { packageImportClosure } from '../../../../scripts/ci-package-import-closure.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-E69DCA3479D6303346DDE466-PROOF',
  title: 'Light pregate runtime import closure',
  async run(ctx) {
    const root = ctx.universeRoot;
    const put = (file: string, text: string) => {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), text);
    };
    const paths = ['src/main.ts', 'outside/first.ts', 'outside/second.ts'];
    put('src/main.ts', "import '../outside/first.js';");
    put('outside/first.ts', "import './second.js';");
    put('outside/second.ts', 'export {};');
    put('unrelated/change.txt', 'unrelated pull request change\n');
    put('package.json', JSON.stringify({ files: ['src/'] }));
    const missing = packageImportClosure(root, paths);
    put('package.json', JSON.stringify({ files: ['src/', 'outside/'] }));
    const repaired = packageImportClosure(root, paths);
    const actual = packageImportClosure(resolve(import.meta.dir, '../../../..'));
    const unrelated = readFileSync(join(root, 'unrelated/change.txt'), 'utf8');
    ctx.recorder.event('closure', { missing, repaired, actual, unrelated });
    if (missing.join('|') !== 'outside/first.ts <- src/main.ts|outside/second.ts <- outside/first.ts')
      return { ok: false, reason: 'transitive missing imports not detected', diff: JSON.stringify(missing) };
    if (repaired.length !== 0 || actual.length !== 0)
      return { ok: false, reason: 'runtime import closure is not complete', diff: JSON.stringify({ repaired, actual }) };
    if (unrelated !== 'unrelated pull request change\n')
      return { ok: false, reason: 'unrelated change was altered', diff: unrelated };
    return { ok: true };
  },
}];
