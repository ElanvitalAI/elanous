import { afterEach, describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runGitCli } from './git-cli.js';
import {
  evaluatePushSafety,
  inspectPushCommand,
  protectedBranchOfRefspec,
  PUSH_HUMAN_BYPASS_ENV,
} from './push-ownership.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const ATTRIBUTION_COMMIT_MSG = (summary: string) =>
  `${summary}\n\nSeat: OPC\nRuntime: eln\nModel: none\nRun: force-guard-matrix\nHost: test-host`;

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

function invokeWrapperPush(cwd: string, args: string[], envOverrides: NodeJS.ProcessEnv): { status: number; stdout: string; stderr: string } {
  const keys = [...new Set(['HOME', 'XDG_CONFIG_HOME', 'XDG_STATE_HOME', 'ELANOUS_TRACK', 'ELANOUS_STATE_DIR', PUSH_HUMAN_BYPASS_ENV, ...Object.keys(envOverrides)])];
  const savedEnv = Object.fromEntries(keys.map((k) => [k, process.env[k]])) as Record<string, string | undefined>;
  const savedCwd = process.cwd();
  const savedExit = process.exitCode;
  const origOut = process.stdout.write;
  const origErr = process.stderr.write;
  const outChunks: Buffer[] = [];
  const errChunks: Buffer[] = [];
  const capture = (sink: Buffer[]) => ((chunk: string | Uint8Array, encodingOrCb?: unknown, cb?: unknown) => {
    sink.push(typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk));
    const done = typeof encodingOrCb === 'function' ? encodingOrCb : cb;
    if (typeof done === 'function') (done as () => void)();
    return true;
  }) as typeof process.stdout.write;

  try {
    process.chdir(cwd);
    for (const [k, v] of Object.entries(envOverrides)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    process.exitCode = 0;
    process.stdout.write = capture(outChunks);
    process.stderr.write = capture(errChunks);
    try {
      runGitCli(args);
    } finally {
      process.stdout.write = origOut;
      process.stderr.write = origErr;
    }
    return {
      status: Number(process.exitCode ?? 0),
      stdout: Buffer.concat(outChunks).toString('utf8'),
      stderr: Buffer.concat(errChunks).toString('utf8'),
    };
  } finally {
    process.chdir(savedCwd);
    for (const key of keys) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    process.exitCode = savedExit ?? 0;
  }
}

describe('AGENT-GIT-FORCE-GUARD-1 push safety guard', () => {
  test('inspectPushCommand and protectedBranchOfRefspec classify all force forms and protected branches', () => {
    expect(inspectPushCommand(['-C', '/tmp/r', 'push', '--force', 'origin', 'OP/a']).forceTokens).toEqual(['--force']);
    expect(inspectPushCommand(['push', '-fu', 'origin', 'OP/a']).forceTokens).toEqual(['-fu']);
    expect(inspectPushCommand(['push', '--force-with-lease=refs/heads/OP/a:123', 'origin', 'OP/a']).forceTokens).toEqual([
      '--force-with-lease=refs/heads/OP/a:123',
    ]);
    expect(inspectPushCommand(['push', '+HEAD:OP/a']).forceTokens).toEqual(['+HEAD:OP/a']);
    // -o operand must not be mistaken for a force flag
    expect(inspectPushCommand(['push', '-o', '--force', 'origin', 'HEAD:OP/a']).forceTokens).toEqual([]);

    expect(protectedBranchOfRefspec('main')).toBe('main');
    expect(protectedBranchOfRefspec('HEAD:refs/heads/master')).toBe('master');
    expect(protectedBranchOfRefspec(':main')).toBe('main');
    expect(protectedBranchOfRefspec('+HEAD:refs/heads/main')).toBe('main');
    expect(protectedBranchOfRefspec('HEAD:refs/tags/main')).toBeUndefined();
    expect(protectedBranchOfRefspec('HEAD:OP/main')).toBeUndefined();

    const ok = evaluatePushSafety({ args: ['push', 'origin', 'HEAD:OP/safe'], currentBranch: 'OP/safe', env: {} });
    expect(ok.allowed).toBe(true);
    expect(ok.violations).toEqual([]);
  });

  test('temporary-bare-remote regression matrix refuses all four force forms and main/master destinations with 1 log row, allows ordinary pushes, and audits single human bypass', () => {
    const root = mkdtempSync(join(tmpdir(), 'agent-git-force-matrix-'));
    tempDirs.push(root);
    const remote = join(root, 'remote.git');
    const repo = join(root, 'repo');
    const home = join(root, 'home');
    const stateDir = join(root, 'state');
    mkdirSync(remote, { recursive: true });
    mkdirSync(repo, { recursive: true });
    mkdirSync(home, { recursive: true });
    mkdirSync(stateDir, { recursive: true });

    git(remote, 'init', '--bare', '-q');
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'config', 'user.name', 'Test');
    git(repo, 'config', 'user.email', 'test@example.invalid');
    writeFileSync(join(repo, 'a.txt'), 'seed\n');
    git(repo, 'add', 'a.txt');
    git(repo, 'commit', '-qm', ATTRIBUTION_COMMIT_MSG('seed commit'));
    git(repo, 'remote', 'add', 'origin', remote);
    const seedSha = git(repo, 'rev-parse', 'HEAD').trim();
    git(repo, 'push', '-q', 'origin', `${seedSha}:refs/heads/main`, `${seedSha}:refs/heads/master`, `${seedSha}:refs/heads/OP/ordinary-topic`);

    git(repo, 'checkout', '-q', '-b', 'OP/ordinary-topic');
    writeFileSync(join(repo, 'a.txt'), 'ordinary-v2\n');
    git(repo, 'commit', '-qam', ATTRIBUTION_COMMIT_MSG('ordinary commit'));
    const ordinarySha = git(repo, 'rev-parse', 'HEAD').trim();

    const envBase: NodeJS.ProcessEnv = {
      HOME: home,
      XDG_CONFIG_HOME: join(home, '.config'),
      XDG_STATE_HOME: join(home, '.local', 'state'),
      ELANOUS_TRACK: 'OPC',
      ELANOUS_STATE_DIR: stateDir,
      [PUSH_HUMAN_BYPASS_ENV]: undefined,
    };
    const ledgerPath = join(stateDir, 'git', 'push-guard.jsonl');
    const readLedger = () => (existsSync(ledgerPath)
      ? readFileSync(ledgerPath, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>)
      : []);
    const snapshotRefs = () => git(repo, 'ls-remote', '--heads', remote).trim();

    // Ordinary branch push succeeds with 0 guard ledger rows.
    const ordinary = invokeWrapperPush(repo, ['push', 'origin', 'HEAD:OP/ordinary-topic'], envBase);
    expect(ordinary.status).toBe(0);
    expect(git(repo, 'ls-remote', remote, 'refs/heads/OP/ordinary-topic').trim()).toBe(`${ordinarySha}\trefs/heads/OP/ordinary-topic`);
    expect(readLedger()).toHaveLength(0);

    // Local unpushed commit for refusal matrix.
    writeFileSync(join(repo, 'a.txt'), 'blocked-v3\n');
    git(repo, 'commit', '-qam', ATTRIBUTION_COMMIT_MSG('blocked commit'));
    const refsBefore = snapshotRefs();

    const matrix: ReadonlyArray<{ label: string; args: string[]; expectedReason: string }> = [
      { label: '--force', args: ['push', '--force', 'origin', 'HEAD:OP/ordinary-topic'], expectedReason: '--force' },
      { label: '-f', args: ['push', '-f', 'origin', 'HEAD:OP/ordinary-topic'], expectedReason: '-f' },
      { label: '--force-with-lease', args: ['push', '--force-with-lease', 'origin', 'HEAD:OP/ordinary-topic'], expectedReason: '--force-with-lease' },
      { label: '+refspec', args: ['push', 'origin', '+HEAD:OP/ordinary-topic'], expectedReason: '+HEAD:OP/ordinary-topic' },
      { label: 'main', args: ['push', 'origin', 'HEAD:main'], expectedReason: "protected branch 'main'" },
      { label: 'master', args: ['push', 'origin', 'HEAD:master'], expectedReason: "protected branch 'master'" },
      { label: 'refs/heads/main', args: ['push', 'origin', 'HEAD:refs/heads/main'], expectedReason: "protected branch 'main'" },
      { label: ':main', args: ['push', 'origin', ':main'], expectedReason: "protected branch 'main'" },
    ];

    for (let i = 0; i < matrix.length; i++) {
      const row = matrix[i]!;
      const res = invokeWrapperPush(repo, row.args, envBase);
      expect(res.status).toBe(1);
      expect(res.stderr).toContain('push guard refused');
      expect(res.stderr).toContain(row.expectedReason);
      expect(snapshotRefs()).toBe(refsBefore);
      const entries = readLedger();
      expect(entries).toHaveLength(i + 1);
      expect(entries[i]).toMatchObject({ seat: 'OPC', verdict: 'refused', bypassed: false });
    }

    // Bare `git push` from checked-out main is also refused.
    git(repo, 'checkout', '-q', 'main');
    const mainHead = git(repo, 'rev-parse', 'OP/ordinary-topic').trim();
    git(repo, 'reset', '--hard', mainHead);
    const bareMain = invokeWrapperPush(repo, ['push', '-u', 'origin'], envBase);
    expect(bareMain.status).toBe(1);
    expect(bareMain.stderr).toContain("protected branch 'main'");
    expect(snapshotRefs()).toBe(refsBefore);
    expect(readLedger()).toHaveLength(matrix.length + 1);

    // Explicit human bypass fails closed if ledger cannot be written.
    const blockedAuditPath = join(root, 'blocked-state');
    writeFileSync(blockedAuditPath, 'file-instead-of-dir');
    const failedBypass = invokeWrapperPush(repo, ['push', 'origin', 'HEAD:main'], {
      ...envBase,
      ELANOUS_STATE_DIR: blockedAuditPath,
      [PUSH_HUMAN_BYPASS_ENV]: '1',
    });
    expect(failedBypass.status).toBe(1);
    expect(failedBypass.stderr).toContain('push guard audit failed');
    expect(snapshotRefs()).toBe(refsBefore);

    // Explicit human bypass succeeds when audited and logs one bypassed entry.
    const bypassed = invokeWrapperPush(repo, ['push', '--force', 'origin', 'HEAD:main'], {
      ...envBase,
      [PUSH_HUMAN_BYPASS_ENV]: '1',
    });
    expect(bypassed.status).toBe(0);
    expect(git(repo, 'ls-remote', remote, 'refs/heads/main').trim()).toBe(`${mainHead}\trefs/heads/main`);
    const finalEntries = readLedger();
    expect(finalEntries).toHaveLength(matrix.length + 2);
    expect(finalEntries.at(-1)).toMatchObject({
      seat: 'OPC',
      verdict: 'bypassed',
      bypassed: true,
      bypassEnv: PUSH_HUMAN_BYPASS_ENV,
    });
  }, 90_000);
});
