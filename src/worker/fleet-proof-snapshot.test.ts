import { expect, test } from 'bun:test';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { capsuleBaseSyncPolicy } from './fleet-child-harness-worktree.js';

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
    const twins = commit(['CONDUCTOR.md', 'conductor.md', 'proof.test.ts']), second = commit(['b.ts']), third = commit(['c.ts']);
    const module = resolve('src/worker/fleet-proof-snapshot.ts');
    const script = `import { sharedFleetProofSnapshots as shared } from ${JSON.stringify(module)}; import { existsSync, readdirSync } from 'node:fs'; import { join } from 'node:path';
      const [repo, ...shas] = process.argv.slice(1); const left = readdirSync(process.env.TMPDIR).length;
      const roots = shas.map(sha => shared().read(repo, sha)); const again = shared().read(repo, shas[0]) === roots[0];
      shared().trim(2); console.log(JSON.stringify({ left, again, proof: existsSync(join(roots[0], 'proof.test.ts')), kept: roots.map(r => existsSync(r)) }));`;
    const out = execFileSync(process.execPath, ['-e', script, repo, twins, second, third], { encoding: 'utf8', env: { ...process.env, TMPDIR: scratch } });
    expect(JSON.parse(out.trim().split('\n').at(-1)!)).toEqual({ left: 1, again: true, proof: true, kept: [true, false, true] });
    expect(readdirSync(scratch)).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, capsuleBaseSyncPolicy().timeoutMs);
