// BROWSER-SECRET-INJECT · `elanous secret site <host> [--check]` — fake vault; values only to a pipe. Literals (rule 11).
import { expect, test } from 'bun:test';
import { Command } from 'commander';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runTestCli } from '../../test/helpers/cli';
import { registerSecretSiteCommand } from './secret-site-cli.js';

// 출처: synthetic test values — never a real credential
const VAULT: Record<string, string> = { 'site:login.test:username': 'synthetic-user', 'site:login.test:password': 'synthetic-pass-123' };

async function run(args: string[], tty = false) {
  const lines: string[] = [];
  const errors: string[] = [];
  const reads: string[] = [];
  let code: number | undefined;
  const program = new Command().exitOverride();
  registerSecretSiteCommand(program.command('secret'), {
    isStdoutTTY: () => tty,
    initializeBackend: () => undefined,
    getSecret: async (id) => { reads.push(id); return VAULT[id]; },
    listSecrets: async () => Object.keys(VAULT),
    output: { log: (l) => lines.push(l), error: (l) => errors.push(l) },
    setExitCode: (c) => { code = c; },
  });
  await program.parseAsync(['node', 'elanous', 'secret', 'site', ...args]);
  return { lines, errors, reads, code };
}

test('--check reports presence without reading a value', async () => {
  const out = await run(['Login.Test', '--check']);
  expect(out.lines).toEqual(['{"username":true,"password":true}']);
  expect(out.reads).toEqual([]);
  expect(out.code).toBe(0);
  expect((await run(['other.test', '--check'])).lines).toEqual(['{"username":false,"password":false}']);
});

test('to a pipe: the two values as one JSON line', async () => {
  const out = await run(['login.test']);
  expect(out.lines).toEqual(['{"username":"synthetic-user","password":"synthetic-pass-123"}']);
  expect(out.reads).toEqual(['site:login.test:username', 'site:login.test:password']);
});

test('to a terminal: refused, nothing read', async () => {
  const out = await run(['login.test'], true);
  expect(out.code).toBe(1);
  expect(out.lines).toEqual([]);
  expect(out.reads).toEqual([]);
  expect(out.errors).toEqual(['secret site refuses terminal output; it is read by the desktop app through a pipe']);
});

test('an invalid host is refused before the vault', async () => {
  const out = await run(['../etc']);
  expect(out.code).toBe(2);
  expect(out.reads).toEqual([]);
});

test('real save command rejects bad piped input without exposing its contents', async () => {
  const root = mkdtempSync(join(tmpdir(), 'secret-save-cli-'));
  const marker = 'synthetic-private-marker';
  try {
    for (const [input, extra] of [
      [JSON.stringify({ username: marker, password: '' }), []],
      [JSON.stringify({ password: marker, unexpected: marker }), []],
      [JSON.stringify({ password: marker.repeat(4096) }), []],
      [JSON.stringify({ username: marker, password: marker }), ['--check']],
    ] as const) {
      const args = ['secret', 'site', 'login.test', '--save-stdin', ...extra];
      const { stdout, stderr, exitCode: code } = await runTestCli(args, { mode: 'spawn', allowPaths: [['secret']], stateRoot: root, configRoot: root, stdinText: input });
      expect(code).not.toBe(0);
      expect(stdout).toBe('');
      expect(stderr).not.toContain(marker);
      expect(JSON.stringify(args)).not.toContain(marker);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

test('protected field command refuses terminals, malformed input, and backend failures without exposing values', async () => {
  async function invoke(input: string, options: { stdinTTY?: boolean; stdoutTTY?: boolean; save?: boolean; fail?: boolean } = {}) {
    const lines: string[] = [], errors: string[] = [];
    const rows: unknown[] = [];
    let code = -1, touched = false;
    const program = new Command().exitOverride();
    registerSecretSiteCommand(program.command('secret'), {
      initializeBackend: () => {}, isStdinTTY: () => !!options.stdinTTY, isStdoutTTY: () => !!options.stdoutTTY,
      readInput: async () => input,
      recordUse: row => { rows.push(row); },
      fieldStore: async () => ({
        getSecretAsync: async () => { touched = true; if (options.fail) throw new Error(input); return 'synthetic-value'; },
        setSecretAsync: async () => { touched = true; if (options.fail) throw new Error(input); },
      }),
      output: { log: line => lines.push(line), error: line => errors.push(line) },
      setExitCode: value => { code = value; },
    });
    await program.parseAsync(['node', 'elanous', 'secret', 'browser-field', 'site:login.test:token', ...(options.save ? ['--save-stdin'] : [])]);
    return { lines, errors, code, touched, rows };
  }
  const payload = JSON.stringify({ value: 'synthetic-value' });
  expect((await invoke(payload, { save: true })).lines).toEqual(['{"saved":true}']);
  const read = await invoke(payload);
  expect(read.lines).toEqual(['{"value":"synthetic-value"}']);
  expect(read.rows).toEqual([{ service: 'login.test', name: 'site:login.test:token', operation: 'read', actor: 'secret browser-field' }]);
  for (const [input, options] of [[payload, { save: true, stdinTTY: true }], [payload, { stdoutTTY: true }],
    [payload, { save: true, fail: true }], ['{}', { save: true }],
    [JSON.stringify({ value: 'synthetic-value', extra: 1 }), { save: true }],
    [JSON.stringify({ value: 'x'.repeat(65536) }), { save: true }]] as const) {
    const result = await invoke(input, options);
    expect(result.code).toBe(1);
    expect(result.lines).toEqual([]);
    expect(result.errors).toEqual(['secret browser-field failed']);
    if (!('fail' in options)) expect({ touched: result.touched, rows: result.rows }).toEqual({ touched: false, rows: [] });
  }
});

test('my-info command reports names and presence only; even a pipe cannot read or save its value', async () => {
  for (const flags of [[], ['--save-stdin'], ['--check'], ['--check', '--save-stdin']]) {
    const program = new Command();
    const secret = program.command('secret');
    const lines: string[] = [], errors: string[] = [];
    let touched = false, code = 0;
    registerSecretSiteCommand(secret, {
      initializeBackend() {}, isStdoutTTY: () => false, isStdinTTY: () => false,
      readInput: async () => { touched = true; return '{"value":"synthetic-private"}'; },
      getSecret: async () => { touched = true; return 'synthetic-private'; },
      listSecrets: async () => { touched = true; throw Error('cloud backend must not be called'); },
      myInfoPresence: () => ({ name: 'my-info:personal', exists: true, fields: { 'contact.phone': true } }),
      fieldStore: async () => { touched = true; throw Error('synthetic-private'); },
      output: { log: line => lines.push(line), error: line => errors.push(line) }, setExitCode: n => { code = n; },
    });
    await program.parseAsync(['node', 'elanous', 'secret', 'browser-field', 'my-info:personal', ...flags]);
    if (flags.length === 1 && flags[0] === '--check') {
      expect(code).toBe(0);
      expect(lines).toEqual(['{"name":"my-info:personal","exists":true,"fields":{"contact.phone":true}}']);
    } else {
      expect(code).toBe(1);
      expect(errors).toEqual(['secret browser-field failed']);
      expect(lines).toEqual([]);
    }
    expect(touched).toBe(false);
    expect(JSON.stringify({ lines, errors })).not.toContain('synthetic-private');
  }
});
