import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { expect, test } from 'bun:test';
import {
  CODEX_CHATGPT_CONFIG_ARGS,
  CODEX_STRIP_ENV,
  checkCodexLogin,
  createCodexExec,
  isChatGptLoginOutput,
  resolveCodexExecutable,
  runCodexCli,
  sanitizeCodexEnv,
} from './index.js';

test('resolves executable from ELANOUS_BOOTH_CODEX_BIN or defaults to codex', () => {
  expect(resolveCodexExecutable({})).toBe('codex');
  expect(resolveCodexExecutable({ ELANOUS_BOOTH_CODEX_BIN: '   ' })).toBe('codex');
  expect(resolveCodexExecutable({ ELANOUS_BOOTH_CODEX_BIN: ' /tmp/fake-codex ' })).toBe('/tmp/fake-codex');
});

test('strips OPENAI_API_KEY, CODEX_API_KEY and OPENAI_BASE_URL without mutating input', () => {
  const input = {
    PATH: '/usr/bin',
    OPENAI_API_KEY: 'secret-openai',
    CODEX_API_KEY: 'secret-codex',
    OPENAI_BASE_URL: 'https://proxy.example.invalid',
    KEEP_ME: 'yes',
  };
  const sanitized = sanitizeCodexEnv(input);
  expect(CODEX_STRIP_ENV).toEqual(['OPENAI_API_KEY', 'CODEX_API_KEY', 'OPENAI_BASE_URL']);
  expect(sanitized.OPENAI_API_KEY).toBeUndefined();
  expect(sanitized.CODEX_API_KEY).toBeUndefined();
  expect(sanitized.OPENAI_BASE_URL).toBeUndefined();
  expect(sanitized.KEEP_ME).toBe('yes');
  expect(input.OPENAI_API_KEY).toBe('secret-openai');
});

test('removes catalog and provider-pick keys while preserving process settings', () => {
  const env = sanitizeCodexEnv({ openrouter_api_key: 'x', HIGGSFIELD_API_KEY: 'x', ANTHROPIC_API_KEY: 'x', RUNPOD_API_KEY: 'x', PATH: 'p', HOME: 'h', CODEX_HOME: 'c', LANG: 'l', HTTPS_PROXY: 'proxy', ELANOUS_TELEGRAM_BOT_TOKEN: 'keep', KEEP_ME: 'yes' });
  expect(env).toEqual({ PATH: 'p', HOME: 'h', CODEX_HOME: 'c', LANG: 'l', HTTPS_PROXY: 'proxy', ELANOUS_TELEGRAM_BOT_TOKEN: 'keep', KEEP_ME: 'yes' });
});

test('enforces ChatGPT subscription config flags and login status detection', async () => {
  expect(CODEX_CHATGPT_CONFIG_ARGS).toEqual([
    '-c',
    'forced_login_method="chatgpt"',
    '-c',
    'model_provider="openai"',
  ]);
  expect(isChatGptLoginOutput('Logged in using ChatGPT\n')).toBe(true);
  expect(isChatGptLoginOutput('', 'logged in using chatgpt')).toBe(true);
  expect(isChatGptLoginOutput('Logged in using API key')).toBe(false);

  let seenFile = '';
  let seenArgs: readonly string[] = [];
  let seenEnv: NodeJS.ProcessEnv = {};
  const status = await checkCodexLogin({
    env: {
      ELANOUS_BOOTH_CODEX_BIN: '/fake/codex',
      OPENAI_API_KEY: 'secret',
      CODEX_API_KEY: 'secret',
      OPENAI_BASE_URL: 'https://proxy.example.invalid',
    },
    exec: async (file, args, opts) => {
      seenFile = file;
      seenArgs = args;
      seenEnv = opts.env;
      return { stdout: 'Logged in using ChatGPT\n', stderr: '' };
    },
  });
  expect(status).toBe('logged-in');
  expect(seenFile).toBe('/fake/codex');
  expect(seenArgs).toEqual([...CODEX_CHATGPT_CONFIG_ARGS, 'login', 'status']);
  expect(seenEnv.OPENAI_API_KEY).toBeUndefined();
  expect(seenEnv.CODEX_API_KEY).toBeUndefined();
  expect(seenEnv.OPENAI_BASE_URL).toBeUndefined();
});

test('checkCodexLogin classifies missing, login and cancelled', async () => {
  const missing = await checkCodexLogin({
    exec: async () => {
      const err = Object.assign(new Error('not found'), { code: 'ENOENT', syscall: 'spawn codex' });
      throw err;
    },
  });
  expect(missing).toBe('missing');

  const signedOut = await checkCodexLogin({
    exec: async () => {
      const err = Object.assign(new Error('exit 1'), { code: 1 });
      throw err;
    },
  });
  expect(signedOut).toBe('login');

  const ac = new AbortController();
  ac.abort();
  const cancelled = await checkCodexLogin({
    signal: ac.signal,
    exec: async () => {
      throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    },
  });
  expect(cancelled).toBe('cancelled');
});

test('runCodexCli prepends ChatGPT config args and sanitizes env', async () => {
  let captured: { file: string; args: readonly string[]; env: NodeJS.ProcessEnv } | undefined;
  await runCodexCli(['--version'], {
    env: { ELANOUS_BOOTH_CODEX_BIN: '/bin/fake-codex', OPENAI_API_KEY: 'nope' },
    exec: async (file, args, opts) => {
      captured = { file, args, env: opts.env };
      return { stdout: '1.0.0', stderr: '' };
    },
  });
  expect(captured?.file).toBe('/bin/fake-codex');
  expect(captured?.args).toEqual([...CODEX_CHATGPT_CONFIG_ARGS, '--version']);
  expect(captured?.env.OPENAI_API_KEY).toBeUndefined();
});

const shim = 'C:\\Program Files\\bin\\codex.cmd';
const winEnv = { Path: '"C:\\Program Files\\bin"', PATHEXT: '.EXE;.CMD', SystemRoot: 'C:\\Windows' };
test('Windows searches PATHEXT in order and POSIX preserves the command', () => {
  expect(resolveCodexExecutable(winEnv, 'win32', (path) => path === shim)).toBe(shim);
  expect(resolveCodexExecutable(winEnv, 'win32', () => true)).toBe(shim.replace('.cmd', '.exe'));
  expect(resolveCodexExecutable(winEnv, 'darwin', () => true)).toBe('codex');
});

for (const platform of ['win32', 'darwin'] as const) {
  test(platform + ' abort targets the spawned tree and keeps prompt data out of cmd', async () => {
    const ac = new AbortController();
    const calls: unknown[] = [];
    const child = Object.assign(new EventEmitter(), {
      pid: 321, stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough(),
    });
    const exec = createCodexExec({
      platform,
      spawn(file, args, options) {
        calls.push([file, args, options.detached, options.windowsVerbatimArguments]);
        return child as never;
      },
      spawnSync(file, args) { calls.push([file, ...args]); return { status: 0 }; },
      kill(pid, signal) { calls.push([pid, signal]); },
    });
    const prompt = '한글 "%PATH%" & more\nnext';
    const task = runCodexCli(['exec', '--', prompt], {
      env: { ...winEnv, ELANOUS_BOOTH_CODEX_BIN: shim }, signal: ac.signal, exec,
    });
    ac.abort();
    child.emit('close', null, 'SIGKILL');
    await expect(task).rejects.toMatchObject({ name: 'AbortError' });
    if (platform === 'win32') {
      expect(calls[0]).toEqual(['C:\\Windows\\System32\\cmd.exe', expect.arrayContaining([
        expect.stringContaining('""' + shim + '"'),
      ]), false, true]);
      expect(JSON.stringify(calls[0])).not.toContain('%PATH%');
      expect(child.stdin.read().toString()).toBe(prompt);
      expect(calls[1]).toEqual(['taskkill', '/T', '/F', '/PID', '321']);
    } else {
      expect(calls[0]).toEqual([shim, [...CODEX_CHATGPT_CONFIG_ARGS, 'exec', '--', prompt], true, undefined]);
      expect(calls[1]).toEqual([-321, 'SIGKILL']);
    }
  });
}

test('native fake CLI under a spaced path stops its descendant on abort', async () => {
  const root = mkdtempSync(join(tmpdir(), 'codex tree '));
  const windows = process.platform === 'win32';
  const bin = join(root, windows ? 'codex.cmd' : 'codex');
  const pidFile = join(root, 'child.pid');
  const signal = new AbortController();
  try {
    writeFileSync(bin, windows ? '@echo off\r\n"%FIXTURE_BUN%" fake.js %*\r\n' : '#!/bin/sh\nexec "$FIXTURE_BUN" fake.js "$@"\n',
      { mode: 0o700 });
    writeFileSync(join(root, 'fake.js'), `
      const prompt = process.platform === 'win32' ? await Bun.stdin.text() : process.argv.at(-1);
      if (prompt !== 'fixture') process.exit(1);
      const child = Bun.spawn([process.execPath, '-e', 'await Bun.sleep(10000)']);
      await Bun.write('child.pid', String(child.pid));
      await child.exited;
    `);
    const task = runCodexCli(['exec', '--', 'fixture'], {
      cwd: root, env: { ...process.env, FIXTURE_BUN: process.execPath, ELANOUS_BOOTH_CODEX_BIN: bin },
      signal: signal.signal,
    });
    const stopped = task.catch((error: unknown) => error);
    const deadline = Date.now() + 3000;
    while (!existsSync(pidFile) && Date.now() < deadline) await Bun.sleep(20);
    const pidText = readFileSync(pidFile, 'utf8');
    expect(pidText).toMatch(/^[1-9]\d*$/);
    const pid = Number(pidText);
    const alive = () => {
      try { process.kill(pid, 0); return true; } catch { return false; }
    };
    expect(alive()).toBe(true);
    signal.abort();
    expect(await stopped).toMatchObject({ name: 'AbortError' });
    while (alive() && Date.now() < deadline) await Bun.sleep(20);
    expect(alive()).toBe(false);
  } finally {
    signal.abort();
    rmSync(root, { recursive: true, force: true });
  }
});

function failingChild() {
  const child = Object.assign(new EventEmitter(), {
    pid: 321, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
  });
  const kills: number[] = [];
  const exec = createCodexExec({
    platform: 'darwin',
    spawn: () => child as never,
    kill(pid) { kills.push(pid); },
  });
  const ac = new AbortController();
  const task = exec('fixture', [], { env: process.env, signal: ac.signal });
  return { child, task, ac, kills };
}

test('nonzero exit preserves stdout and stderr on the error', async () => {
  const { child, task } = failingChild();
  child.stdout.write('partial\n');
  child.stderr.write('diagnostic\n');
  child.emit('close', 1);
  await expect(task).rejects.toMatchObject({ code: 1, stdout: 'partial\n', stderr: 'diagnostic\n' });
});

test('child error detaches abort before close', async () => {
  const { child, task, ac, kills } = failingChild();
  const error = Error('spawn failed');
  child.emit('error', error);
  await expect(task).rejects.toBe(error);
  ac.abort();
  expect(kills).toEqual([]);
});
