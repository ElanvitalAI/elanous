import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-CD87657E6DAC9A43823BCA5D-PROOF',
  title: 'Word list exports stay unique and alphabetical',
  async run(ctx) {
    const root = resolve(import.meta.dir, '../../../..');
    const words = join(root, 'apps/pwa/src/lib/words/all.ts');
    const before = readFileSync(words, 'utf8');
    const unrelated = join(ctx.universeRoot, 'unrelated.txt');
    writeFileSync(unrelated, 'author change remains intact\n');
    const result = spawnSync(process.execPath, ['test', 'apps/pwa/src/lib/words/all.test.ts', '-t', 'each word file has one line, in the order of the alphabet'], {
      cwd: root, encoding: 'utf8', env: { ...process.env, TMPDIR: ctx.universeRoot },
    });
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    if (result.status !== 0 || !output.includes('(pass) each word file has one line, in the order of the alphabet') || !output.includes('1 pass') || !output.includes('0 fail')) {
      return { ok: false, diff: `word list check failed (status ${result.status}): ${output.slice(-3000)}` };
    }
    if (readFileSync(words, 'utf8') !== before || readFileSync(unrelated, 'utf8') !== 'author change remains intact\n') {
      return { ok: false, diff: 'the validation changed an input or an unrelated file' };
    }
    return { ok: true };
  },
}];
