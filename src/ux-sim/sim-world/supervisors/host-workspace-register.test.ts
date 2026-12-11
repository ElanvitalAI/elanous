import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElsCore, type ElsPty } from '../../../els/core.js';
import { emptyJournal } from '../../../els/space.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { simCli } from '../../in-process-cli.js';

test('hand tab registers owner, purpose and ttl; ordinary tab does not', async () => {
  const root = mkdtempSync(join(tmpdir(), 'workspace-register-'));
  const config = join(root, 'config');
  const cwd = join(root, 'seats', 'HAND-07');
  mkdirSync(cwd, { recursive: true });
  setElanousConfigDir(config);
  try {
    let journal = emptyJournal();
    let env: Record<string, string> = {};
    let spawnedCwd = '';
    const core = createElsCore({ load: () => journal, save: next => { journal = next; },
      spawn: (_cmd, childCwd, _label, childEnv) => { env = childEnv; spawnedCwd = childCwd; return { id: 'pty', isAlive: () => true, write: () => {}, renderScreen: async () => '', onExit: () => {}, kill: () => {} } as ElsPty; }, mailBadges: () => new Map() });
    core.start();
    const initial = await simCli(['host', 'workspace', 'ls', '--json'], { mode: 'spawn', allowPaths: [['host', 'workspace', 'ls']], stateRoot: config, configRoot: config, cwd: root });
    expect(initial.exitCode, initial.stderr).toBe(0);
    expect(JSON.parse(initial.stdout)).toEqual([]);
    expect(core.newPane({ ws: 'HQ', cwd, command: ['sh'], title: 'workspace proof', ownerSeat: 'HAND-07' }).exitCode).toBe(0);
    expect(env.TMPDIR).toBe(join(root, 'hands', 'HAND-07', 'tmp'));
    const result = await simCli(['host', 'workspace', 'ls', '--json'], { mode: 'spawn', allowPaths: [['host', 'workspace', 'ls']], stateRoot: config, configRoot: config, cwd: root });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual([{ path: join(root, 'hands', 'HAND-07', 'work'), owner: 'HAND-07', purpose: 'workspace proof', ttl: null }]);
    expect(core.newPane({ ws: 'HQ', cwd: root, command: ['sh'], title: 'ordinary' }).exitCode).toBe(0);
    expect(spawnedCwd).toBe(root);
    expect(env.TMPDIR).toBeUndefined();
    const after = await simCli(['host', 'workspace', 'ls', '--json'], { mode: 'spawn', allowPaths: [['host', 'workspace', 'ls']], stateRoot: config, configRoot: config, cwd: root });
    expect(after.stdout).toBe(result.stdout);
    expect(core.newPane({ ws: 'HQ', cwd, command: ['sh'], title: 'second purpose', ownerSeat: 'HAND-07' }).exitCode).toBe(0);
    const ledger = readFileSync(join(config, 'workspaces.jsonl'), 'utf8');
    expect(ledger.endsWith('\n')).toBe(true);
    const entries = ledger.trimEnd().split('\n').map(line => JSON.parse(line));
    expect(entries).toEqual([
      { path: join(root, 'hands', 'HAND-07', 'work'), owner: 'HAND-07', purpose: 'workspace proof', ttl: null },
      { path: join(root, 'hands', 'HAND-07', 'work'), owner: 'HAND-07', purpose: 'second purpose', ttl: null },
    ]);
    const twice = await simCli(['host', 'workspace', 'ls', '--json'], { mode: 'spawn', allowPaths: [['host', 'workspace', 'ls']], stateRoot: config, configRoot: config, cwd: root });
    expect(twice.exitCode, twice.stderr).toBe(0);
    expect(JSON.parse(twice.stdout)).toEqual(entries);
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
}, 30_000); // Four isolated CLI launches; default 5s timed out on a loaded host.
