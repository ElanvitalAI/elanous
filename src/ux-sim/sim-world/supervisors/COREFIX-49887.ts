import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { identities, simWorldScenarios as shipped } from '../ops/fu-main-ca3d22c17cabb671bb19.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49887', title: 'Failure identity scan does not claim unproven absence',
  async run(ctx) {
    const repo = process.cwd();
    const dir = mkdtempSync(join(repo, '.corefix-49887-'));
    const index = join(dir, 'index');
    const previous = process.env.GIT_INDEX_FILE;
    const errors: string[] = [];
    try {
      const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
      copyFileSync(git('rev-parse', '--git-path', 'index'), index);
      process.env.GIT_INDEX_FILE = index;
      const fixture = relative(repo, join(dir, 'escaped.test.ts'));
      const source = `describe('outer )', () => { /* ) */ test('escaped \\'name', () => {}); });\n`;
      writeFileSync(join(repo, fixture), source);
      const names = identities(fixture, source);
      const expectedName = "outer ) > escaped 'name";
      for (const part of ['C1', 'E1', 'U1']) if (!names.includes(expectedName)) errors.push(`${part}: expected identity ${expectedName}, observed ${JSON.stringify(names)}`);
      git('add', '-f', '--', fixture);
      const run = async (label: string) => shipped[0]!.run({ ...ctx, universeRoot: join(dir, label) });
      const unmatched = await run('unmatched');
      if (unmatched.ok || unmatched.reason !== 'failure remains unresolved') {
        const observed = JSON.stringify(unmatched);
        for (const part of ['C1', 'E1', 'U1']) errors.push(`${part}: expected unresolved escaped-name no-match, observed ${observed}`);
      }
      const plain = identities('ordinary.test.ts', "describe('suite', () => { test('works', () => {}); });");
      for (const part of ['C1', 'E1', 'U1']) if (!plain.includes('suite > works')) errors.push(`${part}: expected identity suite > works, observed ${JSON.stringify(plain)}`);
      const missing = relative(repo, join(dir, 'unreadable.test.ts'));
      const blob = git('rev-parse', 'HEAD:apps/android/android-icon-token.test.ts');
      git('update-index', '--add', '--cacheinfo', `100644,${blob},${missing}`);
      const unreadable = await run('unreadable');
      if (unreadable.ok || !JSON.stringify(unreadable).includes(missing)) {
        const observed = JSON.stringify(unreadable);
        errors.push(`C1: expected failure naming ${missing}, observed ${observed}`);
        errors.push(`E1: expected failure naming ${missing}, observed ${observed}`);
        errors.push(`U1: expected shipped scan failure naming ${missing}, observed ${observed}`);
      }
      return errors.length ? simWorldFailure(errors.join('\u2028'), 'identity scan fault') : { ok: true };
    } finally {
      if (previous === undefined) delete process.env.GIT_INDEX_FILE; else process.env.GIT_INDEX_FILE = previous;
      rmSync(dir, { recursive: true, force: true });
    }
  },
}];
