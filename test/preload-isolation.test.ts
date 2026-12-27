import { setDefaultTimeout, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Real Bun/CLI subprocesses can exceed Bun's 5 s test default under gate-pod load (spawn limit plus headroom).
setDefaultTimeout(60_000);

test('operating-root temp is redirected to a cleaned per-process folder', () => {
  const root = mkdtempSync(join(tmpdir(), 'preload-merge-'));
  const home = join(root, 'home');
  const operatingTemp = join(home, '.elanous', 'tmp');
  const fixture = join(root, 'merged-preload.test.ts');
  mkdirSync(operatingTemp, { recursive: true });
  writeFileSync(fixture, `
    import { test } from 'bun:test';
    import { tmpdir } from 'node:os';
    test('report isolated temp', () => console.log('MERGED_TMP=' + tmpdir()));
  `);
  try {
    const env = { ...process.env, HOME: home, TMPDIR: operatingTemp };
    delete env.KEEP_TEST_TMP;
    delete env.ELANOUS_STATE_DIR;
    const child = Bun.spawnSync({ cmd: [process.execPath, 'test', fixture], cwd: process.cwd(), env, stdout: 'pipe', stderr: 'pipe' });
    const out = new TextDecoder().decode(child.stdout);
    const err = new TextDecoder().decode(child.stderr);
    expect(child.exitCode, err).toBe(0);
    const match = out.match(/^MERGED_TMP=(.+)$/m);
    expect(match).not.toBeNull();
    const actual = match![1]!;
    expect(actual.startsWith(join(process.cwd(), '.elanous-test', 'elt-'))).toBe(true);
    expect(existsSync(actual)).toBe(false);
    expect(readdirSync(operatingTemp)).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('preload clears inherited LLM and escalation selection env in every startup state', () => {
  const root = mkdtempSync(join(tmpdir(), 'preload-isolation-'));
  const fixture = join(root, 'inherited-llm-env.test.ts');
  const inheritedSelection = {
    ELANOUS_LLM_PROVIDER: 'openai-codex',
    ELANOUS_LLM_MODEL: 'gpt-5.6-terra',
    ELANOUS_ESCALATE_PROVIDER: 'grok',
    ELANOUS_ESCALATE_MODEL: 'grok-4.6',
  };
  writeFileSync(fixture, `
    import { expect, test } from 'bun:test';
    test('preload clears inherited selection and permits test-local setup', () => {
      expect(process.env.ELANOUS_LLM_PROVIDER).toBeUndefined();
      expect(process.env.ELANOUS_LLM_MODEL).toBeUndefined();
      expect(process.env.ELANOUS_ESCALATE_PROVIDER).toBeUndefined();
      expect(process.env.ELANOUS_ESCALATE_MODEL).toBeUndefined();

      process.env.ELANOUS_LLM_PROVIDER = 'grok';
      process.env.ELANOUS_LLM_MODEL = 'grok-4.6';
      process.env.ELANOUS_ESCALATE_PROVIDER = 'openai-codex';
      process.env.ELANOUS_ESCALATE_MODEL = 'gpt-5.6-terra';
      expect(process.env.ELANOUS_LLM_PROVIDER).toBe('grok');
      expect(process.env.ELANOUS_LLM_MODEL).toBe('grok-4.6');
      expect(process.env.ELANOUS_ESCALATE_PROVIDER).toBe('openai-codex');
      expect(process.env.ELANOUS_ESCALATE_MODEL).toBe('gpt-5.6-terra');

      delete process.env.ELANOUS_LLM_PROVIDER;
      delete process.env.ELANOUS_LLM_MODEL;
      delete process.env.ELANOUS_ESCALATE_PROVIDER;
      delete process.env.ELANOUS_ESCALATE_MODEL;
      expect(process.env.ELANOUS_LLM_PROVIDER).toBeUndefined();
      expect(process.env.ELANOUS_LLM_MODEL).toBeUndefined();
      expect(process.env.ELANOUS_ESCALATE_PROVIDER).toBeUndefined();
      expect(process.env.ELANOUS_ESCALATE_MODEL).toBeUndefined();
    });
  `);

  const childEnv = { ...process.env };
  delete childEnv.ELANOUS_RUN_ID;
  delete childEnv.ELANOUS_HARNESS_SPACE;
  delete childEnv.ELANOUS_HARNESS_SPACE_ID;
  delete childEnv.ELANOUS_CONTROL_INBOX_DIR;
  delete childEnv.ELANOUS_STATE_DIR;
  delete childEnv.ELANOUS_STATE_DIR_SOURCE;

  const startupStates = [
    { name: 'inherited harness', env: { ELANOUS_RUN_ID: 'inherited-harness-run' } },
    { name: 'no harness or state directory', env: {} },
    { name: 'configured state directory without harness', env: { ELANOUS_STATE_DIR: join(root, 'state-dir') } },
  ];

  try {
    for (const startupState of startupStates) {
      const result = Bun.spawnSync({
        cmd: [process.execPath, 'test', fixture],
        cwd: process.cwd(),
        env: { ...childEnv, ...inheritedSelection, ...startupState.env },
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const stdout = new TextDecoder().decode(result.stdout);
      const stderr = new TextDecoder().decode(result.stderr);
      const diagnostics = `${startupState.name}\nchild stderr:\n${stderr}\nchild stdout:\n${stdout}`;
      expect(result.exitCode, diagnostics).toBe(0);

      const passSummary = stderr.match(/\b(\d+)\s+pass\b/);
      expect(passSummary, `${diagnostics}\nchild test pass count is unmeasurable`).not.toBeNull();
      expect(Number(passSummary![1]), diagnostics).toBeGreaterThanOrEqual(1);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// CODEX-OWNER-SELF-REFRESH (12-03 gcp1) — a seat pane exports ELANOUS_STATE_DIR=~/.elanous (source=explicit); a test run
// from it overwrote the operational auth.json. The inherited operational root is isolated; any other dir is kept.
test('preload isolates an inherited state dir that is the operational ~/.elanous, and keeps any other dir', () => {
  const root = mkdtempSync(join(tmpdir(), 'preload-operational-root-'));
  const fixture = join(root, 'operational-root.test.ts');
  writeFileSync(fixture, `
    import { expect, test } from 'bun:test';
    test('state dir after preload', () => {
      const dir = process.env.ELANOUS_STATE_DIR ?? '';
      if (process.env.EXPECT_KEPT) {
        expect(dir).toBe(process.env.EXPECT_KEPT);
      } else {
        expect(dir === process.env.EXPECT_NOT).toBe(false);
        expect(dir.includes('elanous-test-global-')).toBe(true);
        expect(process.env.ELANOUS_STATE_DIR_SOURCE).toBeUndefined();
      }
    });
  `);
  const home = join(root, 'home');
  const childEnv = { ...process.env };
  for (const key of ['ELANOUS_RUN_ID', 'ELANOUS_STATE_DIR', 'ELANOUS_STATE_DIR_SOURCE', 'EXPECT_KEPT', 'EXPECT_NOT']) delete childEnv[key];
  const cases = [
    { name: 'operational root', env: { HOME: home, ELANOUS_STATE_DIR: `${home}/.elanous`, ELANOUS_STATE_DIR_SOURCE: 'explicit', EXPECT_NOT: `${home}/.elanous` } },
    { name: 'operational root with trailing slash', env: { HOME: home, ELANOUS_STATE_DIR: `${home}/.elanous/`, EXPECT_NOT: `${home}/.elanous/` } },
    { name: 'other dir', env: { HOME: home, ELANOUS_STATE_DIR: `${root}/state-dir`, EXPECT_KEPT: `${root}/state-dir` } },
  ];
  try {
    for (const c of cases) {
      const result = Bun.spawnSync({ cmd: [process.execPath, 'test', fixture], cwd: process.cwd(), env: { ...childEnv, ...c.env }, stdout: 'pipe', stderr: 'pipe' });
      const stderr = new TextDecoder().decode(result.stderr);
      expect(result.exitCode, `${c.name}\n${stderr}`).toBe(0);
      expect(stderr.includes(' 1 pass'), `${c.name}\n${stderr}`).toBe(true);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('TESTS-TAKE-THEIR-FOLDERS-WITH-THEM: pass/fail cleanup, stale sweep, live/unreadable preservation, long TMPDIR socket, KEEP_TEST_TMP=1', async () => {
  // Use /tmp on POSIX so startTmp stays short enough not to trigger the long-TMPDIR /tmp fallback in tests 1-4 and 6.
  const root = mkdtempSync(join(process.platform !== 'win32' ? '/tmp' : tmpdir(), 'pe-'));
  const startTmp = join(root, 's');
  const unreadableFolder = join(startTmp, 'elt-999998-unreadable');
  mkdirSync(startTmp, { recursive: true });
  const baseEnv: Record<string, string | undefined> = { ...process.env, TMPDIR: startTmp };
  delete baseEnv.KEEP_TEST_TMP;

  const listElt = (dir: string) => readdirSync(dir).filter((n) => n.startsWith('elt-'));

  try {
    // 1. Passing child that creates 3 folders leaves nothing behind.
    const passTest = join(root, 'pass.test.ts');
    writeFileSync(passTest, `
      import { expect, test } from 'bun:test';
      import { mkdtempSync } from 'node:fs';
      import { tmpdir } from 'node:os';
      import { join } from 'node:path';
      test('creates three folders', () => {
        for (let i = 0; i < 3; i++) mkdtempSync(join(tmpdir(), 'child-made-'));
        expect(tmpdir()).toContain('elt-');
      });
    `);
    const passRes = Bun.spawnSync({ cmd: [process.execPath, 'test', passTest], cwd: process.cwd(), env: baseEnv, stdout: 'pipe', stderr: 'pipe' });
    expect(passRes.exitCode).toBe(0);
    expect(listElt(startTmp)).toEqual([]);

    // 2. Failing child leaves nothing behind and preserves exit code.
    const failTest = join(root, 'fail.test.ts');
    writeFileSync(failTest, `
      import { expect, test } from 'bun:test';
      import { mkdtempSync } from 'node:fs';
      import { tmpdir } from 'node:os';
      import { join } from 'node:path';
      test('fails after creating folders', () => {
        mkdtempSync(join(tmpdir(), 'child-fail-'));
        expect(1).toBe(2);
      });
    `);
    const failRes = Bun.spawnSync({ cmd: [process.execPath, 'test', failTest], cwd: process.cwd(), env: baseEnv, stdout: 'pipe', stderr: 'pipe' });
    expect(failRes.exitCode).not.toBe(0);
    expect(listElt(startTmp)).toEqual([]);

    // 3 & 4. Stale dead-pid folder (>1h) is swept on next run; live-pid and unreadable folders stay.
    const deadStale = join(startTmp, 'elt-999999-stale');
    mkdirSync(deadStale, { recursive: true });
    const twoHoursAgo = new Date(Date.now() - 2 * 3_600_000);
    utimesSync(deadStale, twoHoursAgo, twoHoursAgo);

    const liveFolder = join(startTmp, `elt-${process.pid}-live`);
    mkdirSync(liveFolder, { recursive: true });
    utimesSync(liveFolder, twoHoursAgo, twoHoursAgo);

    mkdirSync(unreadableFolder, { recursive: true });
    utimesSync(unreadableFolder, twoHoursAgo, twoHoursAgo);
    chmodSync(unreadableFolder, 0o000);

    const sweepRes = Bun.spawnSync({ cmd: [process.execPath, 'test', passTest], cwd: process.cwd(), env: baseEnv, stdout: 'pipe', stderr: 'pipe' });
    expect(sweepRes.exitCode).toBe(0);
    expect(existsSync(deadStale)).toBe(false);
    expect(existsSync(liveFolder)).toBe(true);
    expect(existsSync(unreadableFolder)).toBe(true);
    chmodSync(unreadableFolder, 0o700);
    rmSync(liveFolder, { recursive: true, force: true });
    rmSync(unreadableFolder, { recursive: true, force: true });

    // 5. Long start TMPDIR falls back to /tmp so unix sockets work.
    const longStart = join(root, 'a'.repeat(60));
    mkdirSync(longStart, { recursive: true });
    const socketTest = join(root, 'socket.test.ts');
    writeFileSync(socketTest, `
      import { expect, test } from 'bun:test';
      import { createServer } from 'node:net';
      import { tmpdir } from 'node:os';
      import { join } from 'node:path';
      test('unix socket works in tmpdir', async () => {
        const sock = join(tmpdir(), 't.sock');
        await new Promise<void>((resolve, reject) => {
          const srv = createServer();
          srv.on('error', reject);
          srv.listen(sock, () => srv.close(() => resolve()));
        });
        expect(tmpdir().length).toBeLessThan(80); // 출처: .rules/30-harness/testing-gates.md — Unix socket sun_path limit (104B macOS / 108B Linux)
      });
    `);
    const sockRes = Bun.spawnSync({ cmd: [process.execPath, 'test', socketTest], cwd: process.cwd(), env: { ...baseEnv, TMPDIR: longStart }, stdout: 'pipe', stderr: 'pipe' });
    expect(sockRes.exitCode).toBe(0);

    // 6. KEEP_TEST_TMP=1 preserves the elt- folder.
    const keepRes = Bun.spawnSync({ cmd: [process.execPath, 'test', passTest], cwd: process.cwd(), env: { ...baseEnv, KEEP_TEST_TMP: '1' }, stdout: 'pipe', stderr: 'pipe' });
    expect(keepRes.exitCode).toBe(0);
    expect(listElt(startTmp).length).toBe(1);
  } finally {
    try { if (existsSync(unreadableFolder)) chmodSync(unreadableFolder, 0o700); } catch {}
    rmSync(root, { recursive: true, force: true });
  }
});
