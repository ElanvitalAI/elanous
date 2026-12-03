// DESKTOP-ZERO-SETUP-DAEMON: `elanous secret shell-keys` — names only out, values only into the store. Literal expectations.
import { expect, test } from 'bun:test';
import { Command } from 'commander';
import { findShellKeys, parseShellEnvDump, registerSecretShellKeysCommand, type ShellKeysDeps } from './secret-shell-keys.js';

const MARK = '__ELANOUS_SHELL_ENV__';

test('the env dump is read only after the marker (rc-file noise before it is ignored)', () => {
  const raw = `welcome banner\nOPENAI_API_KEY=noise\n${MARK}\nBRAVE_API_KEY=bsa-1\0PATH=/usr/bin\0bad name=x\0EMPTY=\0`;
  expect(parseShellEnvDump(raw)).toEqual({ BRAVE_API_KEY: 'bsa-1', PATH: '/usr/bin', EMPTY: '' });
  expect(parseShellEnvDump('no marker at all')).toEqual({});
});

function rig(env: Record<string, string>, stored: string[] = []) {
  const out: string[] = [];
  const err: string[] = [];
  const saved: Record<string, string> = {};
  const codes: number[] = [];
  const cached: string[][] = [];
  const deps: ShellKeysDeps = {
    readShellEnv: async () => env,
    processEnv: {},
    isImportable: (name) => ['BRAVE_API_KEY', 'ELEVENLABS_API_KEY', 'OPENAI_API_KEY'].includes(name),
    listSecrets: async () => stored,
    saveSecret: async (id, value) => { saved[id] = value; },
    persistProviderKeys: (subset) => { cached.push(Object.keys(subset)); return Object.keys(subset).filter((n) => n === 'OPENAI_API_KEY'); },
    initializeBackend: () => {},
    output: { log: (l) => out.push(l), error: (l) => err.push(l) },
    setExitCode: (c) => codes.push(c),
  };
  const program = new Command();
  program.exitOverride();
  registerSecretShellKeysCommand(program.command('secret'), deps);
  return { program, out, err, saved, codes, cached, deps };
}

const ENV = { BRAVE_API_KEY: 'bsa-secret-value', ELEVENLABS_API_KEY: 'el-secret', OPENAI_API_KEY: 'sk-secret', HOME: '/h', UNKNOWN_KEY: 'u', EMPTY_KEY: '' };

test('list: catalogued names set in the shell and not stored yet — never a value', async () => {
  const r = rig(ENV, ['ELEVENLABS_API_KEY']);
  await r.program.parseAsync(['node', 'x', 'secret', 'shell-keys']);
  expect(r.out).toEqual(['{"found":["BRAVE_API_KEY","OPENAI_API_KEY"]}']);
  expect(r.codes).toEqual([0]);
  expect([...r.out, ...r.err].join('\n')).not.toContain('secret');
});

test('import: saves exactly the named ones, provider keys also to the key cache, prints names only', async () => {
  const r = rig(ENV);
  await r.program.parseAsync(['node', 'x', 'secret', 'shell-keys', '--import', 'BRAVE_API_KEY,OPENAI_API_KEY']);
  expect(r.saved).toEqual({ BRAVE_API_KEY: 'bsa-secret-value', OPENAI_API_KEY: 'sk-secret' });
  expect(r.cached).toEqual([['BRAVE_API_KEY', 'OPENAI_API_KEY']]);
  expect(r.out).toEqual(['{"imported":["BRAVE_API_KEY","OPENAI_API_KEY"],"keyCache":["OPENAI_API_KEY"]}']);
  expect(r.out.join('\n')).not.toContain('bsa-secret-value');
});

test('import refuses a name that is not in the list (not importable, already stored, or not set)', async () => {
  const r = rig(ENV, ['BRAVE_API_KEY']);
  await r.program.parseAsync(['node', 'x', 'secret', 'shell-keys', '--import', 'BRAVE_API_KEY,UNKNOWN_KEY']);
  expect(r.saved).toEqual({});
  expect(r.codes).toEqual([2]);
  expect(r.err).toEqual(['secret shell-keys: not importable: BRAVE_API_KEY, UNKNOWN_KEY']);
});

test('findShellKeys skips empty values', async () => {
  const r = rig({ BRAVE_API_KEY: '   ' });
  expect((await findShellKeys(r.deps)).found).toEqual([]);
});

test('keys this process already has (Windows env passed into WSL by name) count; the login shell wins on a clash', async () => {
  const r = rig({ OPENAI_API_KEY: 'from-shell' });
  const found = await findShellKeys({ ...r.deps, processEnv: { BRAVE_API_KEY: 'from-windows', OPENAI_API_KEY: 'from-windows', PATH: '/x' } });
  expect(found.found).toEqual(['BRAVE_API_KEY', 'OPENAI_API_KEY']);
  expect(found.env.OPENAI_API_KEY).toBe('from-shell');
});
