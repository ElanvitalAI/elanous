// BROWSER-SECRET-INJECT · `elanous secret site <host> [--check]` — fake vault; values only to a pipe. Literals (rule 11).
import { expect, test } from 'bun:test';
import { Command } from 'commander';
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
