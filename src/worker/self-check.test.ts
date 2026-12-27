import { afterEach, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { SELF_CHECK, selfCheck, type CheckRun } from './self-check.js';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
/** A change of `files`, its cuts, and a scene that is red when `red` says so about the copy it runs in. */
async function ask(files: Record<string, string | null>, cuts: unknown[], red: (read: (file: string) => string, cwd: string) => string | null, none?: unknown) {
  const root = mkdtempSync(join(tmpdir(), 'self-check-')), repo = join(root, 'repo'), dir = join(root, 'body', 'artifacts'); roots.push(root);
  mkdirSync(repo); mkdirSync(dir, { recursive: true });
  const git = (args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const put = (file: string, text: string) => { mkdirSync(dirname(join(repo, file)), { recursive: true }); writeFileSync(join(repo, file), text); };
  git(['init', '-q']); put('scripts/old.py', 'print(1)\n'); git(['add', '.']); git(['commit', '-qm', 'base']);
  const base = git(['rev-parse', 'HEAD']).trim();
  for (const [f, text] of Object.entries(files)) if (text === null) rmSync(join(repo, f)); else put(f, text);
  writeFileSync(join(dir, SELF_CHECK), JSON.stringify({ run: 'w/S', cuts, none }));
  const run: CheckRun = async cwd => { const out = red(f => readFileSync(join(cwd, f), 'utf8'), cwd); return { code: out === null ? 0 : 1, out: out ?? '' }; };
  return selfCheck({ git, checkout: repo, base, dir, runMs: 1000, run, signal: new AbortController().signal });
}
const none = { unread: 'the change adds no read at all', stuck: 'the change adds no loop at all', race: 'nothing runs next to this change', stale: 'the change keeps nothing between runs' };

test.each(['graphs/policies/x.yaml', 'scripts/x.py', 'bin/x.mjs', 'src/x.go', 'x.toml'])('%s is product: without evidence it does not pass', async file => {
  expect((await ask({ [file]: 'limit: 2\n' }, [], () => null)).no).toContain('no cut for «fix»');
  const proven = await ask({ [file]: 'limit: 2\n' }, [{ proves: 'fix', file, was: 'limit: 2', now: 'limit: 9' }], read => read(file).startsWith('limit: 9') ? 'too many' : null, none);
  expect(proven.no).toBeNull();
  expect(proven.report).toContain(`fix: ${file} · \`limit: 2\` → \`limit: 9\``);
  expect(proven.report).toContain('unread: not cut. The body says: `the change adds no read at all`');
});
test('words, scenes and tests alone need no evidence', async () => {
  expect((await ask({ 'docs/a.md': 'a', 'src/ux-sim/s.ts': 'a', 'src/a.test.ts': 'a', 'README.md': 'a' }, [], () => 'red')).no).toBeNull();
});
test('a deleted product file is not passed in silence', async () => {
  expect((await ask({ 'scripts/old.py': null }, [], () => null)).no).toContain('only deletes product files (scripts/old.py)');
});
test.each(["throw new Error('x');", 'process.exit(1);', "return Promise.reject(new Error('x'));"])('a cut that crashes on purpose proves nothing: %s', async now => {
  expect((await ask({ 'src/a.ts': 'return 1;\n' }, [{ proves: 'fix', file: 'src/a.ts', was: 'return 1;', now }], read => read('src/a.ts').startsWith('return 1;') ? null : 'red', none)).no).toContain('crashes on purpose');
});
test.each(['ReferenceError: gone is not defined', "TypeError: undefined is not an object"])('a red that is only a crash is not evidence: %s', async out => {
  expect((await ask({ 'src/a.ts': 'return 1;\n' }, [{ proves: 'fix', file: 'src/a.ts', was: 'return 1;', now: 'return gone;' }], read => read('src/a.ts').includes('gone') ? out : null, none)).no).toContain('crashes on a name or type');
});
test('one line for all three points is refused', async () => {
  const cut = { file: 'src/a.ts', was: 'return 1;', now: 'return 2;' };
  expect((await ask({ 'src/a.ts': 'return 1;\n' }, ['fix', 'unread', 'stuck'].map(proves => ({ proves, ...cut })), read => read('src/a.ts').includes('2') ? 'red' : null, none)).no).toContain('one line stands for all 3 points');
});
test('a catch that lets the error through again is a fair cut', async () => {
  const file = 'src/a.ts', text = "try { go(); } catch { skip(); }\nreturn 1;\n";
  const r = await ask({ [file]: text }, [{ proves: 'fix', file, was: 'return 1;', now: 'return 2;' }, { proves: 'stuck', file, was: 'catch { skip(); }', now: 'catch (e) { throw e; }' }], read => read(file) === text ? null : 'Error: item two', { ...none, stuck: undefined });
  expect(r.no).toBeNull();
});
test('a test that only looks for the line in the source is not evidence', async () => {
  const cut = { proves: 'fix', file: 'src/a.ts', was: 'return 1;', now: 'return 2;' };
  expect((await ask({ 'src/a.ts': 'return 1;\n' }, [cut], read => read('src/a.ts').includes('return 1;') ? null : 'the line is gone', none)).no).toContain('stays green without «fix»');
});
test('what one run leaves in the copy is gone in the next', async () => {
  const cut = { proves: 'fix', file: 'src/a.ts', was: 'return 1;', now: 'return 2;' };
  let left = 0;
  await ask({ 'src/a.ts': 'return 1;\n' }, [cut], (_read, cwd) => { if (existsSync(join(cwd, 'left'))) left++; writeFileSync(join(cwd, 'left'), 'x'); return null; }, none);
  expect(left).toBe(0);
});
