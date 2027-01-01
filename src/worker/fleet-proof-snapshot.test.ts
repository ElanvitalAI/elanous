import { expect, test } from 'bun:test';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { capsuleBaseSyncPolicy } from './fleet-child-harness-worktree.js';
import { passedPreflights } from './fleet-batch-preflight.js';

test('two processes read one commit independently and a later process can repeat it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'proof-snapshot-concurrent-'));
  const repo = join(root, 'repo'), scratch = join(root, 'scratch');
  mkdirSync(repo); mkdirSync(scratch);
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', env: process.env }).trim();
  try {
    git('init', '-q');
    writeFileSync(join(repo, 'proof.test.ts'), 'committed\n');
    git('add', 'proof.test.ts'); git('commit', '-qm', 'base');
    const sha = git('rev-parse', 'HEAD');
    writeFileSync(join(repo, 'proof.test.ts'), 'staged\n'); git('add', 'proof.test.ts');
    writeFileSync(join(repo, 'proof.test.ts'), 'unstaged\n');
    git('config', 'core.sparseCheckout', 'true');
    writeFileSync(join(repo, '.git', 'info', 'sparse-checkout'), '/elsewhere/\n');
    const status = git('status', '--porcelain');
    const module = resolve('src/worker/fleet-proof-snapshot.ts');
    const script = `import { createFleetProofSnapshots } from ${JSON.stringify(module)}; import { readFileSync } from 'node:fs'; import { join } from 'node:path'; const s = createFleetProofSnapshots(); try { const a = s.read(process.argv[1], process.argv[2]); if (a !== s.read(process.argv[1], process.argv[2])) throw Error('not cached'); process.stdout.write(readFileSync(join(a, 'proof.test.ts'), 'utf8')); } finally { s.dispose(); }`;
    const read = () => new Promise<string>((resolveRead, reject) => {
      const child = spawn(process.execPath, ['-e', script, repo, sha], { env: { ...process.env, TMPDIR: scratch }, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '', err = '';
      child.stdout.on('data', chunk => { out += String(chunk); });
      child.stderr.on('data', chunk => { err += String(chunk); });
      child.on('error', reject);
      child.on('close', code => code === 0 ? resolveRead(out) : reject(new Error(`reader failed: ${err}`)));
    });
    expect(await Promise.all([read(), read()])).toEqual(['committed\n', 'committed\n']);
    expect(await read()).toBe('committed\n');
    expect(git('status', '--porcelain')).toBe(status);
    expect(readFileSync(join(repo, 'proof.test.ts'), 'utf8')).toBe('unstaged\n');
    expect(readdirSync(scratch).filter(name => name.startsWith('fleet-proof-'))).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, capsuleBaseSyncPolicy().timeoutMs);

test('names that differ only in case do not refuse the tree, trees are reused, and a dead reader leaves nothing', async () => {
  const root = mkdtempSync(join(tmpdir(), 'proof-snapshot-case-'));
  const repo = join(root, 'repo'), scratch = join(root, 'scratch');
  mkdirSync(repo); mkdirSync(join(scratch, 'fleet-proof-999999999-old', 'tree'), { recursive: true });
  const git = (args: string[], input?: string) => execFileSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.ignorecase=false', ...args], { encoding: 'utf8', env: process.env, ...(input === undefined ? {} : { input }) }).trim();
  try {
    git(['init', '-q']);
    const blob = git(['hash-object', '-w', '--stdin'], 'text\n');
    const commit = (names: string[]) => git(['commit-tree', git(['mktree'], names.map(name => `100644 blob ${blob}\t${name}\n`).join('')), '-m', 'base']);
    const twins = commit(['CONDUCTOR.md', 'conductor.md', 'proof.test.ts']), second = commit(['b.ts']), third = commit(['c.ts']), oneName = commit(['conductor.md']);
    const module = resolve('src/worker/fleet-proof-snapshot.ts');
    const script = `import { sharedFleetProofSnapshots as shared } from ${JSON.stringify(module)}; import { existsSync, readdirSync } from 'node:fs'; import { join } from 'node:path';
      const [repo, ...shas] = process.argv.slice(1); const left = readdirSync(process.env.TMPDIR).length;
      const roots = shas.map(sha => shared().read(repo, sha)); const again = shared().read(repo, shas[0]) === roots[0];
      shared().trim(2); const said = { left, again, proof: existsSync(join(roots[0], 'proof.test.ts')), kept: roots.map(r => existsSync(r)) };
      shared().trim(1); const one = shared().read(repo, process.env.ONE_NAME); console.log(JSON.stringify({ ...said, alone: readdirSync(one).filter(n => n.endsWith('.md')), written: one !== roots[0] }));`;
    const out = execFileSync(process.execPath, ['-e', script, repo, twins, second, third], { encoding: 'utf8', env: { ...process.env, TMPDIR: scratch, ONE_NAME: oneName } });
    expect(JSON.parse(out.trim().split('\n').at(-1)!)).toEqual({ left: 1, again: true, proof: true, kept: [true, false, true], alone: ['conductor.md'], written: true });
    expect(readdirSync(scratch)).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, capsuleBaseSyncPolicy().timeoutMs);

// 출처: PLACE-SPENDS-ITS-TIME-ON-PLACING (12-28): the whole repository was written for every start commit, 33 s each.
test('a free tree is moved to the next commit and holds exactly that commit; the next process takes it over; a tree in use stays', async () => {
  const root = mkdtempSync(join(tmpdir(), 'proof-snapshot-move-'));
  const repo = join(root, 'repo'), scratch = join(root, 'scratch');
  mkdirSync(repo); mkdirSync(scratch);
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', env: process.env }).trim();
  try {
    git('init', '-q');
    writeFileSync(join(repo, 'same.ts'), 'same\n'); writeFileSync(join(repo, 'old.ts'), 'old\n'); writeFileSync(join(repo, 'both.ts'), 'one\n');
    git('add', '-A'); git('commit', '-qm', 'one'); const one = git('rev-parse', 'HEAD');
    git('rm', '-q', 'old.ts'); writeFileSync(join(repo, 'new.ts'), 'new\n'); writeFileSync(join(repo, 'both.ts'), 'two\n');
    git('add', '-A'); git('commit', '-qm', 'two'); const two = git('rev-parse', 'HEAD');
    const module = resolve('src/worker/fleet-proof-snapshot.ts');
    const run = (body: string) => JSON.parse(execFileSync(process.execPath, ['-e', `import { sharedFleetProofSnapshots as shared } from ${JSON.stringify(module)}; import { readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'; import { join } from 'node:path';
      const [repo, one, two] = process.argv.slice(1), s = shared();
      const files = r => Object.fromEntries(readdirSync(r).filter(n => n.endsWith('.ts')).sort().map(n => [n, readFileSync(join(r, n), 'utf8').trim()]));
      ${body}`, repo, one, two], { encoding: 'utf8', env: { ...process.env, TMPDIR: scratch } }).trim().split('\n').at(-1)!);
    const ONE = { 'both.ts': 'one', 'old.ts': 'old', 'same.ts': 'same' }, TWO = { 'both.ts': 'two', 'new.ts': 'new', 'same.ts': 'same' };
    // Two commits in one question: two trees. After `trim` a tree is free, and a file that was lost or changed in it is written again.
    expect(run(`const a = s.read(repo, one), b = s.read(repo, two), apart = [files(a), files(b)]; s.trim(1);
      rmSync(join(b, 'same.ts')); writeFileSync(join(b, 'both.ts'), 'changed by hand'); const c = s.read(repo, one);
      console.log(JSON.stringify({ apart, moved: c === b, c: files(c) }));`)).toEqual({ apart: [ONE, TWO], moved: true, c: ONE });
    // The next process goes on with the tree that was left: the file both commits share is the same file.
    const inode = statSync(join(repo, '.git/elanous-proof-tree/tree/same.ts')).ino;
    expect(run(`await s.prepare(repo, two); const r = s.read(repo, two); console.log(JSON.stringify({ files: files(r), ino: statSync(join(r, 'same.ts')).ino }));`)).toEqual({ files: TWO, ino: inode });
    expect(readdirSync(scratch)).toEqual([]);
    expect(git('status', '--porcelain')).toBe('');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, capsuleBaseSyncPolicy().timeoutMs);

// 출처: PLACE-SPENDS-ITS-TIME-ON-PLACING (12-28): the same goal was checked again for each server.
test('a kept answer holds for exactly the same goal, commit, day and rules', () => {
  let rules = 'r1';
  const passed = passedPreflights(() => rules), goal = { id: 'A', goal: 'text', files: ['a.ts'] }, sha = 'a'.repeat(40), day = new Date('2026-12-28T10:00:00Z');
  passed.add(goal, sha, day); passed.add({ ...goal, id: 'B' }, undefined, day);
  expect(passed.has({ ...goal }, sha, new Date('2026-12-28T11:00:00Z'))).toBe(true);
  expect([passed.has({ ...goal, goal: 'text.' }, sha, day), passed.has({ ...goal, files: [] }, sha, day), passed.has(goal, 'b'.repeat(40), day), passed.has(goal, undefined, day),
    passed.has(goal, sha, new Date('2026-12-29T10:00:00Z')), passed.has({ ...goal, id: 'B' }, undefined, day)]).toEqual([false, false, false, false, false, false]);
  rules = 'r2';
  expect(passed.has(goal, sha, day)).toBe(false);
});
