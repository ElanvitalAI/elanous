import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { shownToReader } from './captain-live.js';

test('a reader sees what the named commit changed: the short files, and the names of those that are too long', () => {
  const repo = mkdtempSync(join(tmpdir(), 'reader-reason-'));
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...a], { cwd: repo, encoding: 'utf8' }).trim();
  const put = (name: string, text: string) => writeFileSync(join(repo, name), text), save = (m: string) => { git('add', '-A'); git('commit', '-qm', m); return git('rev-parse', 'HEAD'); };
  try {
    git('init', '-q', '-b', 'main'); mkdirSync(join(repo, 'scenes')); put('scenes/limit.ts', 'asks for 2\n'); put('limit.ts', 'export const LIMIT = 1;\n'); put('limit.test.ts', 'is(1)\n'); save('first');
    put('limit.ts', 'export const LIMIT = 2;\n'); put('long.ts', 'a line of a long file\n'.repeat(3000)); const reason = save('The limit is two now (#4242)');
    put('other.ts', 'x\n'); const base = save('something else (#4243)');
    put('limit.test.ts', 'is(2)\n'); const own = save(`The test follows ${reason.slice(0, 12)}`);
    const shown = shownToReader(repo, base, own, undefined, undefined, 20_000)!;
    expect(shown).toContain(`What commit ${reason.slice(0, 10)} of main changed:`);
    expect(shown).toContain('+export const LIMIT = 2;');
    expect(shown).toContain('Too long to stand here, 1 files, among them long.ts');
    expect(shown).not.toContain('a line of a long file');
    expect(shown).not.toContain('something else');
    expect(shown.length).toBeLessThan(20_000);
    // A file the piece was given and did not change stands there too: the task may name a scene by its id only.
    expect(shown).not.toContain('scenes/limit.ts');
    expect(shownToReader(repo, base, own, undefined, { do: 'The scene LIMIT is red', done: [], write: ['scenes/limit.ts', 'limit.test.ts'] }, 20_000)).toContain('scenes/limit.ts, all of it:\n1: asks for 2');
    // The body's own commit is no reason, and without room the title stands alone.
    put('limit.test.ts', 'is(3)\n'); const again = save(`The test follows ${own.slice(0, 12)}`);
    expect(shownToReader(repo, base, again, undefined, undefined, 20_000)).not.toContain(`What commit ${own.slice(0, 10)}`);
    expect(shownToReader(repo, base, own, undefined, undefined, 900)).not.toContain('What commit');
  } finally { rmSync(repo, { recursive: true, force: true }); }
}, 60_000);
