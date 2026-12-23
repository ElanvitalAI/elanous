import { expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { processCwds, reclaimWorktrees } from './worktree-reclaim.js';

test('partial lsof output is never a complete cwd reading', () => {
  const dir = mkdtempSync(join(tmpdir(), 'reclaim-cwds-'));
  const path = process.env.PATH;
  try {
    for (const [name, body] of [['ps', 'printf "worker\\n"'], ['lsof', 'printf "n/tmp/partial\\n"; exit 1']]) {
      const file = join(dir, name!);
      writeFileSync(file, `#!/bin/sh\n${body}\n`);
      chmodSync(file, 0o755);
    }
    process.env.PATH = dir;
    expect(processCwds()).toBeNull();
    expect(processCwds(true)).toBeNull();
    writeFileSync(join(dir, 'lsof'), '#!/bin/sh\nprintf "n/tmp/complete\\n"\n');
    expect(processCwds()).toEqual(['/tmp/complete']);
  } finally {
    if (path === undefined) delete process.env.PATH;
    else process.env.PATH = path;
    rmSync(dir, { recursive: true, force: true });
  }
});

for (const mode of ['active', 'unreadable', 'idle'] as const) {
  test(`real git worktree is protected on ${mode} recheck`, () => {
    const root = mkdtempSync(join(tmpdir(), 'reclaim-race-'));
    try {
      const repo = join(root, 'repo');
      const tree = join(root, 'tree');
      mkdirSync(repo);
      const git = (...args: string[]) => {
        const r = spawnSync('git', ['-C', repo, ...args], {
          encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com' },
        });
        if (r.status !== 0) throw new Error(r.stderr);
        return r.stdout.trim();
      };
      git('init');
      writeFileSync(join(repo, 'file'), 'content');
      git('add', 'file');
      git('commit', '-m', 'initial');
      const head = git('rev-parse', 'HEAD');
      git('update-ref', 'refs/remotes/origin/main', head);
      git('worktree', 'add', '--detach', tree, head);
      let reads = 0;
      const run = reclaimWorktrees({
        repoGit: join(repo, '.git'), originMain: 'refs/remotes/origin/main', stateRoot: join(root, 'state'),
        policy: { minAgeH: 0, maxPerRun: 1, keepPrefixes: [], countMax: 10 }, apply: true, nowMs: Date.now() + 60_000,
        cwds: () => ++reads === 1 || mode === 'idle' ? [] : mode === 'active' ? [join(tree, 'subdir')] : null,
      });
      expect(reads).toBe(2);
      expect(existsSync(tree)).toBe(mode !== 'idle');
      expect(run.removed.length).toBe(mode === 'idle' ? 1 : 0);
      if (mode === 'active') expect(run.kept['a process works in it']).toBe(1);
      if (mode === 'unreadable') expect(run.kept['process cwd unknown']).toBe(1);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}

test('a concurrent reclamation refuses before reading cwd and identifies its owner', () => {
  const root = mkdtempSync(join(tmpdir(), 'reclaim-overlap-'));
  try {
    const repo = join(root, 'repo.git');
    const init = spawnSync('git', ['init', '--bare', repo], { encoding: 'utf8' });
    if (init.status !== 0) throw new Error(init.stderr);
    let secondReads = 0;
    let refusal = '';
    const base = { repoGit: repo, originMain: 'refs/remotes/origin/main', stateRoot: join(root, 'state'),
      policy: { minAgeH: 0, maxPerRun: 1, keepPrefixes: [], countMax: 10 }, apply: true, nowMs: Date.now() };
    reclaimWorktrees({ ...base, cwds: () => {
      try { reclaimWorktrees({ ...base, cwds: () => { secondReads++; return []; } }); }
      catch (err) { refusal = String(err); }
      return [];
    } });
    expect(secondReads).toBe(0);
    expect(refusal).toContain('already running');
    expect(refusal).toContain(String(process.pid));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('dead lock owner does not block the next reclamation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'reclaim-dead-'));
  let child: ReturnType<typeof Bun.spawn> | undefined;
  try {
    const repo = join(root, 'repo.git');
    const init = spawnSync('git', ['init', '--bare', repo], { encoding: 'utf8' });
    if (init.status !== 0) throw new Error(init.stderr);
    const base = { repoGit: repo, originMain: 'refs/remotes/origin/main', stateRoot: join(root, 'state'),
      policy: { minAgeH: 0, maxPerRun: 1, keepPrefixes: [], countMax: 10 }, apply: true, nowMs: Date.now() };
    const modulePath = join(import.meta.dir, 'worktree-reclaim.ts');
    const code = `import { reclaimWorktrees } from ${JSON.stringify(modulePath)}; reclaimWorktrees({ ...${JSON.stringify(base)}, cwds: () => { console.log('READY'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30000); return []; } });`;
    child = Bun.spawn([process.execPath, '-e', code], { stdout: 'pipe', stderr: 'pipe' });
    if (!(child.stdout instanceof ReadableStream)) throw new Error('Expected piped child stdout');
    const output = await child.stdout.getReader().read();
    expect(new TextDecoder().decode(output.value)).toContain('READY');
    expect(() => reclaimWorktrees({ ...base, cwds: () => [] })).toThrow(`pid ${child.pid}`);
    child.kill('SIGKILL');
    await child.exited;
    expect(reclaimWorktrees({ ...base, cwds: () => [] }).removed).toEqual([]);
  } finally {
    if (child && child.exitCode === null) { child.kill('SIGKILL'); await child.exited; }
    rmSync(root, { recursive: true, force: true });
  }
}, 15_000);
