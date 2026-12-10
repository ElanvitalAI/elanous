import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { simCli } from '../src/ux-sim/in-process-cli.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../src/elanous-config-dir.js';
import { handleSessionsStoreList } from '../src/nexus/api/sessions-store.js';
import type { MetaApiOpts } from '../src/nexus/api/meta-api-opts.js';

export const BASELINE = '2960ca9fa6eae31b27624e74db4f1c3ea3320565';
const root = resolve(import.meta.dir, '..');
const timestamp = '2020-01-01T00:00:00.000Z';
const entries = [
  { id: 'alpha', title: 'Alpha', source: 'cli', provider: 'test', model: 'test', createdAt: timestamp, updatedAt: timestamp, messageCount: 1 },
  { id: 'hidden', title: 'Empty', source: 'cli', provider: 'test', model: 'test', createdAt: timestamp, updatedAt: timestamp, messageCount: 0 },
  { id: 'child', title: 'Child', source: 'cli', origin: 'harness', provider: 'test', model: 'test', createdAt: timestamp, updatedAt: timestamp, messageCount: 1 },
];
export type Fixture = 'representative' | 'empty' | 'read-failure' | 'outside';

export async function observe(fixture: Fixture) {
  const dir = mkdtempSync(join(tmpdir(), 'desktop-session-list-'));
  const config = join(dir, 'config');
  const sessions = join(config, 'sessions');
  const prior = getElanousConfigDirOverride();
  const oldSessionRoot = process.env.ELANOUS_SESSION_ROOT;
  const oldStateRoot = process.env.ELANOUS_STATE_DIR;
  try {
    mkdirSync(sessions, { recursive: true });
    const input = fixture === 'empty' ? [] : entries;
    const index = join(sessions, 'index.json');
    if (fixture === 'read-failure') mkdirSync(index); // readFileSync on a directory fails on the host.
    else writeFileSync(index, JSON.stringify(input));
    const args = [`--test=${join(dir, 'state')}`, '--config-dir', config, 'session', 'list', '--json', ...(fixture === 'outside' ? ['--source', 'telegram'] : [])];
    const cli = await simCli(args, { mode: 'spawn', entrypoint: join(root, 'bin/elanous.mjs'), stateRoot: join(dir, 'state'), cwd: root, env: { HOME: dir }, allowPaths: [['session', 'list']], timeoutMs: 60000 });
    delete process.env.ELANOUS_SESSION_ROOT;
    process.env.ELANOUS_STATE_DIR = join(dir, 'state');
    setElanousConfigDir(config);
    const query = fixture === 'outside' ? '?includeEmpty=1&includeHarness=1' : '';
    const response = handleSessionsStoreList(new Request(`http://localhost/v1/sessions/store${query}`), { noAuth: true } as MetaApiOpts);
    const body = await response.json() as { ts: string; [key: string]: unknown };
    const { ts: _ts, ...result } = body;
    return { fixture, input: fixture === 'read-failure' ? 'index.json is a directory (read failure)' : input, command: `bun bin/elanous.mjs --test=<state> --config-dir <config> session list --json${fixture === 'outside' ? ' --source telegram' : ''}`, exitCode: cli.exitCode, stdout: cli.stdout.replaceAll(dir, '<tmp>'), stderr: cli.stderr.replaceAll(dir, '<tmp>'), request: `/v1/sessions/store${query}`, status: response.status, response: body, result };
  } finally {
    if (oldSessionRoot === undefined) delete process.env.ELANOUS_SESSION_ROOT; else process.env.ELANOUS_SESSION_ROOT = oldSessionRoot;
    if (oldStateRoot === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldStateRoot;
    if (prior === undefined) resetElanousConfigDir(); else setElanousConfigDir(prior);
    rmSync(dir, { recursive: true, force: true });
  }
}
