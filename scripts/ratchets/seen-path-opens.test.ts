// SEEN-PATH-OPENS — no new program opens the files it saw on other processes, and none walks the whole home folder.
// 12-24 06:13: the worktree reclaimer took every open file of this Mac (lsof) through realpath, which opens it. The photo library was among
// them, so macOS asked the owner for his photos and the reclaimer waited 24 hours for the answer.
import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = join(import.meta.dir, '..', '..');
const READS_PROCESSES = /['"`](?:\/usr\/s?bin\/)?lsof['"`]/u;
const OPENS = /\brealpathSync\s*\(|\brealpath\s*\(|\bcanonicalPath\s*\(|\.map\(canonicalPath\)/gu;
const WALKS_HOME = /\bfind\s+["']?(?:\$HOME|\$\{HOME\}|~)["']?\/?\s|readdirSync\(\s*(?:os\.)?homedir\(\)[^)]*recursive/u;
/** Files that read other processes and also settle paths of their own: how many times, and what those paths are. A file may only go down. */
const READ: Readonly<Record<string, readonly [number, string]>> = {
  'src/cli/self-update.ts': [9, 'its own install folders and checkout'],
  'src/els/lifecycle.ts': [4, 'its own state folders'],
  'src/kit/hand-release/processes.ts': [1, 'the hand folders it was given'],
  'src/kit/reap/index.ts': [5, 'the repositories it was given'],
  'src/kit/reap/worktree-reclaim.ts': [9, 'the registered trees outside personal folders'],
  'src/worker/capsule-workspace-store.ts': [18, 'its own work folders; on Linux the kernel names the cwd'],
  'src/worker/subagent-relay-live.ts': [1, 'the root it was given'],
};
const code = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/(^|\s)\/\/.*$/gmu, '$1');
// Every pull request pays for this walk (12-29: 69 s on a busy server). The remarks are taken out only of a file that has the word at all.
const opensSeen = (text: string): number => { if (!text.includes('lsof')) return 0; const c = code(text); return READS_PROCESSES.test(c) ? (c.match(OPENS) ?? []).length : 0; };
const walksHome = (text: string): boolean => (/\bfind\b/u.test(text) && /HOME|~/u.test(text) || text.includes('homedir()')) && WALKS_HOME.test(code(text));

function* sources(dir: string): Generator<string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'worlds' || e.name.startsWith('.')) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* sources(p);
    else if (/\.(ts|sh)$/u.test(e.name) && !/\.(test|d)\.ts$/u.test(e.name)) yield p;
  }
}

test('the rule sees the fault of 12-24 and lets the settled form pass', () => {
  expect(opensSeen("const r = spawnSync('lsof', ['-Fn']); rows.map(p => realpathSync(p));")).toBe(1);
  expect(opensSeen("const r = spawnSync('/usr/sbin/lsof', ['-Fn']); rows.map(p => canonicalPath (p)).map(canonicalPath);")).toBe(2);
  expect(opensSeen("const r = spawnSync('lsof', ['-Fn']); rows.map(p => seenPath(p)); // realpathSync(p)")).toBe(0);
  expect(walksHome('find "$HOME" -name .git')).toBe(true);
  expect(walksHome('find ~ -name .git')).toBe(true);
  expect(walksHome('find "$HOME/source" -maxdepth 4')).toBe(false);
});

test('no file opens the paths it saw on other processes, and none walks the home folder', () => {
  const found = new Map<string, number>(), walks: string[] = [];
  for (const dir of ['src', 'scripts']) for (const p of sources(join(ROOT, dir))) {
    const text = readFileSync(p, 'utf8'), name = relative(ROOT, p);
    const n = opensSeen(text); if (n) found.set(name, n);
    if (walksHome(text)) walks.push(name);
  }
  // More than before: settle paths of other processes with seenPath (src/kit/reap/seen-path.ts), or read the file and write down whose paths they are.
  expect([...found].filter(([f, n]) => n > (READ[f]?.[0] ?? 0))).toEqual([]);
  expect(walks).toEqual([]);
}, 60_000);
