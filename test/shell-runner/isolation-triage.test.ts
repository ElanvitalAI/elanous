import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElsCore, type ElsPty } from '../../src/els/core.js';
import { emptyJournal, type SpaceJournal } from '../../src/els/space.js';
import {
  commandRequiresSecretIsolation,
  redactLeasedSecrets,
  runInlineIsolatedSecretCommand,
  triageElsShellTab,
  triageShellIsolation,
} from '../../src/shell-runner/isolation-triage.js';
import { dispatchRunShell } from '../../src/skills/tools/shell.js';
import { runSimWorlds } from '../../src/ux-sim/sim-world/kernel.js';

const parent = { PATH: '/bin', HOME: '/h', FAKE_API_KEY: 'fake', GH_TOKEN: 'fake', AWS_CREDENTIALS_FILE: 'fake', RANDOM_PARENT: 'fake' };

test('inline request with no isolation flags lands on the session branch', () => {
  const t = triageShellIsolation({ mode: 'inline' }, parent);
  expect(t.allowed && t.isolation).toBe('session');
  expect(t.allowed && t.slot).toBe('inline');
});

test('bg mode lands on isolated-session', () => {
  const t = triageShellIsolation({ mode: 'bg' }, parent);
  expect(t.allowed && t.isolation).toBe('isolated-session');
  expect(t.allowed && t.slot).toBe('pane');
});

test('strict sandbox or network off lands on inline-isolated', () => {
  expect(triageShellIsolation({ sandbox: 'strict' }, parent).isolation).toBe('inline-isolated');
  expect(triageShellIsolation({ network: 'off' }, parent).isolation).toBe('inline-isolated');
});

test('explicit known branch is honoured', () => {
  expect(triageShellIsolation({ isolation: 'isolated-session' }, parent).isolation).toBe('isolated-session');
});

test('unknown or non-string branch is denied with empty env', () => {
  for (const bad of ['host', 'ROOT', 7, null, {}]) {
    const t = triageShellIsolation({ isolation: bad }, parent);
    expect(t.allowed).toBe(false);
    expect(t.isolation).toBeNull();
    expect(Object.keys(t.env)).toEqual([]);
  }
});

test('env allowlist strips secrets and unlisted names, keeps runtime settings and safe overrides', () => {
  const t = triageShellIsolation({ env: { CUSTOM_FLAG: 'ok', FAKE_TOKEN: 'fake' } }, parent);
  expect(Object.hasOwn(t.env, 'PATH')).toBe(true);
  expect(Object.hasOwn(t.env, 'CUSTOM_FLAG')).toBe(true);
  for (const k of ['FAKE_API_KEY', 'GH_TOKEN', 'AWS_CREDENTIALS_FILE', 'RANDOM_PARENT', 'FAKE_TOKEN']) {
    expect(Object.hasOwn(t.env, k)).toBe(false);
    expect(t.strippedEnvKeys).toContain(k);
  }
});

test('decider does not mutate the parent env', () => {
  const copy = { ...parent };
  triageShellIsolation({ env: { X: '1' } }, parent);
  expect(parent).toEqual(copy);
});

test('RunShell refuses an unknown isolation branch before spawning', async () => {
  await expect(dispatchRunShell({ command: ['true'], isolation: 'host' })).rejects.toThrow('unknown isolation branch');
});

describe('SHELL-ISOLATION-TRIAGE (§6-4 · §S-K) — RunShell & els shell tab parity + S-K secret run', () => {
  test('RunShell and els shell tab produce identical decisions for inline, inline-isolated, pane, and blocked env vars', () => {
    const inlineReq = { mode: 'inline' as const, command: ['echo', 'hello'] };
    expect(triageShellIsolation(inlineReq, parent)).toEqual(triageElsShellTab(inlineReq, parent));
    expect(triageElsShellTab(inlineReq, parent)).toMatchObject({ allowed: true, isolation: 'session', slot: 'inline' });

    const isolatedReq = { mode: 'inline' as const, sandbox: 'strict' as const, command: ['echo', 'iso'] };
    expect(triageShellIsolation(isolatedReq, parent)).toEqual(triageElsShellTab(isolatedReq, parent));
    expect(triageElsShellTab(isolatedReq, parent)).toMatchObject({ allowed: true, isolation: 'inline-isolated', slot: 'inline-isolated' });

    const secretCmdReq = { command: ['npm', 'publish'] };
    expect(commandRequiresSecretIsolation(secretCmdReq.command)).toBe(true);
    expect(triageShellIsolation(secretCmdReq, parent)).toEqual(triageElsShellTab(secretCmdReq, parent));
    expect(triageElsShellTab(secretCmdReq, parent)).toMatchObject({ allowed: true, isolation: 'inline-isolated', slot: 'inline-isolated' });

    const paneReq = { mode: 'bg' as const, command: ['sh', '-c', 'echo pane'] };
    expect(triageShellIsolation(paneReq, parent)).toEqual(triageElsShellTab(paneReq, parent));
    expect(triageElsShellTab(paneReq, parent)).toMatchObject({ allowed: true, isolation: 'isolated-session', slot: 'pane' });

    // Unlisted + secret env blocked identically on both entry points
    const envReq = { mode: 'bg' as const, command: ['sh'], env: { SAFE_MODE: '1', SECRET_TOKEN: 'nope' } };
    const r1 = triageShellIsolation(envReq, parent);
    const r2 = triageElsShellTab(envReq, parent);
    expect(r1).toEqual(r2);
    expect(r1.env).toEqual({ PATH: '/bin', HOME: '/h', SAFE_MODE: '1' });
    expect(r1.strippedEnvKeys).toEqual(['AWS_CREDENTIALS_FILE', 'FAKE_API_KEY', 'GH_TOKEN', 'RANDOM_PARENT', 'SECRET_TOKEN']);
  });

  test('els core.newPane enforces shared isolation triage and strips secret env overrides before spawn', () => {
    let journal: SpaceJournal = emptyJournal();
    const spawned: Array<{ command: readonly string[]; env: Record<string, string> }> = [];
    const core = createElsCore({
      load: () => journal,
      save: (next) => { journal = next; },
      spawn: (command, _cwd, _title, env) => {
        spawned.push({ command, env });
        const pty: ElsPty = {
          id: `pty-${spawned.length}`,
          isAlive: () => true,
          write: () => {},
          kill: () => {},
          renderScreen: async () => 'ready\n',
          onExit: () => {},
        };
        return pty;
      },
    });

    const denied = core.newPane({ ws: 'W', cwd: '/tmp', command: ['sh'], isolation: 'host', parentEnv: parent });
    expect(denied.exitCode).toBe(2);
    expect(denied.message).toContain('unknown isolation branch');
    expect(spawned).toHaveLength(0);

    // Non-pane branches (inline-isolated secret commands, explicit inline-isolated, explicit session) cannot run in a persistent pane.
    for (const nonPaneReq of [
      { ws: 'W', cwd: '/tmp', command: ['npm', 'publish'], parentEnv: parent },
      { ws: 'W', cwd: '/tmp', command: ['npm', 'publish'], isolation: 'isolated-session', parentEnv: parent },
      { ws: 'W', cwd: '/tmp', command: ['sh'], requiresSecret: true, parentEnv: parent },
      { ws: 'W', cwd: '/tmp', command: ['sh'], isolation: 'inline-isolated', parentEnv: parent },
      { ws: 'W', cwd: '/tmp', command: ['sh'], isolation: 'session', parentEnv: parent },
    ]) {
      const rejected = core.newPane(nonPaneReq);
      expect(rejected.exitCode).toBe(2);
      expect(rejected.message).toContain('rejected');
      expect(spawned).toHaveLength(0);
    }

    const ok = core.newPane({
      ws: 'W',
      cwd: '/tmp',
      command: ['sh'],
      mode: 'bg',
      env: { SAFE_FLAG: 'yes', EXTRA_SECRET: 'must-block' },
      parentEnv: parent,
    });
    expect(ok.exitCode).toBe(0);
    expect(spawned).toHaveLength(1);
    expect(spawned[0]!.env.SAFE_FLAG).toBe('yes');
    expect(Object.hasOwn(spawned[0]!.env, 'EXTRA_SECRET')).toBe(false);
  });

  test('secret commands refuse non-inline-isolated overrides, redact <4-char secrets, and fail closed when revoke throws', async () => {
    for (const override of ['session', 'isolated-session'] as const) {
      const refused = triageShellIsolation({ command: ['npm', 'publish'], isolation: override }, parent);
      expect(refused.allowed).toBe(false);
      expect(refused.isolation).toBeNull();
      expect(Object.keys(refused.env)).toEqual([]);
      expect(refused.reason).toContain('requires inline-isolated');
      await expect(dispatchRunShell({ command: ['npm', 'publish'], isolation: override })).rejects.toThrow('requires inline-isolated');
    }
    await expect(dispatchRunShell({ command: ['npm', 'publish'], mode: 'bg' })).rejects.toThrow('not bg mode');

    // Short (<4 char) leased secret values in raw/base64/URL-encoded forms must all be scrubbed.
    const shortScrubbed = redactLeasedSecrets('short=k1 b64=azE= url=x%2Fy', ['k1', 'x/y', 'z']);
    expect(shortScrubbed).not.toContain('k1');
    expect(shortScrubbed).not.toContain('azE=');
    expect(shortScrubbed).not.toContain('x%2Fy');
    expect(shortScrubbed).toContain('[REDACTED]');

    // Revoke failure fails closed rather than returning leaseRevoked=false as a normal exit.
    await expect(runInlineIsolatedSecretCommand({
      command: ['npm', 'publish'],
      scope: 'npm:unit-revoke-fail',
      parentEnv: parent,
      vault: {
        lease: () => ({
          env: { NPM_TOKEN: 'sk-revoke-fail-token' },
          revoke: () => { throw new Error('vault revoke offline'); },
        }),
      },
      exec: () => ({ exitCode: 0, stdout: 'ok', stderr: '' }),
    })).rejects.toThrow('lease revoke failed: vault revoke offline');
  });

  test('S-K: real dispatchRunShell executes inline-isolated with single-command vault lease, strips parent secrets, and revokes', async () => {
    const token = 'sk-test-dispatch-lease-token-abcdef012345';
    const prevSecret = process.env.TEST_PARENT_API_KEY;
    process.env.TEST_PARENT_API_KEY = 'must-never-inherit-into-runshell';
    let revoked = false;
    try {
      const res = await dispatchRunShell(
        { command: ['/usr/bin/env'], cwd: tmpdir(), requiresSecret: true, approval: 'none' },
        {
          secretScope: 'npm:real-dispatch',
          secretVault: {
            lease: () => ({
              env: { NPM_TOKEN: token },
              revoke: () => { revoked = true; },
            }),
          },
        },
      );
      expect(res.exitCode).toBe(0);
      expect(revoked).toBe(true);
      expect(res.stdout).toMatch(/NPM_TOKEN=(?:\*\*\*|\[REDACTED\])/);
      expect(res.stdout).not.toContain('TEST_PARENT_API_KEY');
      expect(res.stdout).not.toContain(token);
      expect(res.stderr).not.toContain(token);
      expect(res.output).not.toContain(token);

      await expect(dispatchRunShell(
        { command: ['/usr/bin/env'], cwd: tmpdir(), requiresSecret: true, approval: 'none' },
        {
          secretScope: 'npm:real-dispatch-revoke-fail',
          secretVault: {
            lease: () => ({
              env: { NPM_TOKEN: token },
              revoke: () => { throw new Error('dispatch revoke denied'); },
            }),
          },
        },
      )).rejects.toThrow('lease revoke failed: dispatch revoke denied');
    } finally {
      if (prevSecret === undefined) delete process.env.TEST_PARENT_API_KEY;
      else process.env.TEST_PARENT_API_KEY = prevSecret;
    }
  });

  test('S-K: secret-bearing command runs in inline-isolated with single-command lease and 0 secret values in output', async () => {
    const token = 'sk-test-unit-lease-token-abcdef012345';
    const wantHash = createHash('sha256').update(token).digest('hex').slice(0, 12);
    const parentCopy = { ...parent, PATH: process.env.PATH ?? '/usr/bin:/bin' };
    let revoked = false;
    const res = await runInlineIsolatedSecretCommand({
      command: ['npm', 'publish'],
      scope: 'npm:unit',
      parentEnv: parentCopy,
      vault: {
        lease: () => ({
          env: { NPM_TOKEN: token },
          revoke: () => { revoked = true; },
        }),
      },
      exec: (_cmd, childEnv) => {
        const script = [
          'H=$(printf %s "$NPM_TOKEN" | shasum -a 256 | cut -c1-12)',
          'printf "HASH=%s PARENT_KEY=%s RAW=%s\\n" "$H" "${FAKE_API_KEY:-ABSENT}" "$NPM_TOKEN"',
          'printf "ERR=%s\\n" "$NPM_TOKEN" >&2',
        ].join('; ');
        const child = spawnSync('/bin/sh', ['-c', script], {
          cwd: tmpdir(),
          env: childEnv as NodeJS.ProcessEnv,
          encoding: 'utf8',
        });
        return { exitCode: child.status ?? 1, stdout: child.stdout ?? '', stderr: child.stderr ?? '' };
      },
    });

    expect(res.triage.isolation).toBe('inline-isolated');
    expect(res.triage.slot).toBe('inline-isolated');
    expect(res.exitCode).toBe(0);
    expect(revoked).toBe(true);
    expect(res.stdout).toContain(`HASH=${wantHash}`);
    expect(res.stdout).toContain('PARENT_KEY=ABSENT');
    expect(res.stdout.includes(token)).toBe(false);
    expect(res.stderr.includes(token)).toBe(false);
    expect(res.output.includes(token)).toBe(false);
    expect(res.stdout).toContain('[REDACTED]');
    expect(res.stderr).toContain('[REDACTED]');
    expect(Object.values(parentCopy).some((v) => v.includes(token))).toBe(false);
  });

  test('SIM-WORLD SHELL-ISOLATION-SK passes across seeds 1..5 in legacy and graph engines', async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'sim-shell-isolation-sk-'));
    try {
      for (const seed of [1, 2, 3, 4, 5]) {
        const res = await runSimWorlds({
          worldId: 'capsule-events',
          only: 'SHELL-ISOLATION-SK',
          engine: 'both',
          seed,
          stateRoot,
          runId: `shell-isolation-sk-${seed}`,
          expectBaseFile: null,
          isolate: 'inline',
        });
        expect(res.ok).toBe(true);
        expect(res.scenarios.map((row) => [row.scenario, row.engine, row.verdict])).toEqual([
          ['SHELL-ISOLATION-SK', 'legacy', 'pass'],
          ['SHELL-ISOLATION-SK', 'graph', 'pass'],
        ]);
        for (const row of res.scenarios) {
          const logPath = join(row.dir, 'events.jsonl');
          expect(existsSync(logPath)).toBe(true);
          expect(readFileSync(logPath, 'utf-8')).toContain('shell-isolation:sk');
        }
      }
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  }, 30_000); // 출처: kernel.test.ts inline runs — allowance for a loaded gate host.
});
