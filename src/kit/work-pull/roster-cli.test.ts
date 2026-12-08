import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../elanous-config-dir.js';
import { expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import { Command } from 'commander';
import { registerSeatBootCommands } from '../../cli/seat-cli.js';
import { registerWorkCommands } from '../../cli/work-cli.js';
import type { HqDeps } from '../../hq/hq.js';
import { addItem, listChecklist } from '../../release-loop/checklist.js';
import { readRoster } from './index.js';

test('seat veto and work roster fence off-HQ writes and log an explicit override', async () => {
  const root = mkdtempSync('/tmp/elanous-hq-cli-write-');
  const previousOverride = getElanousConfigDirOverride();
  const previousOverrideSource = getElanousConfigDirOverrideSource();
  const previousState = process.env.ELANOUS_STATE_DIR;
  const previousConfig = process.env.ELANOUS_CONFIG_DIR;
  const previousExit = process.exitCode;
  const version = '0.0.1';
  const holder = basename(root) + '-lease-holder';
  const events: string[] = [];
  const deps: HqDeps = {
    config: { hostName: basename(root), standby: '' },
    hostPath: join(root, 'host'),
    localPath: join(root, 'hq', 'local.json'),
    store: {
      read: () => ({ now: 100, raw: JSON.stringify({
        holder, generation: 1, acquiredAt: 100, renewedAt: 100, ttlSeconds: 60, views: {}, dualUnreachableStreak: 0,
      }) }),
      cas: () => { throw new Error('the CLI fence must only read the lease'); },
    },
    now: () => 100,
    log: (_category, event) => { events.push(event); },
  };
  const error = spyOn(console, 'error').mockImplementation(() => {});
  const log = spyOn(console, 'log').mockImplementation(() => {});
  const invoke = async (...args: string[]) => {
    process.exitCode = 0;
    error.mockClear();
    log.mockClear();
    events.length = 0;
    const cli = new Command().exitOverride();
    registerSeatBootCommands(cli.command('seat'), {}, deps);
    registerWorkCommands(cli, deps);
    await cli.parseAsync(args, { from: 'user' });
    return process.exitCode;
  };
  try {
    setElanousConfigDir(root, 'flag');
    process.env.ELANOUS_STATE_DIR = root;
    process.env.ELANOUS_CONFIG_DIR = root;
    addItem(version, { id: 'X', title: 'Veto target', owner: 'OP' });
    for (const id of ['A', 'B']) addItem(version, { id, title: id });
    const veto = ['seat', 'veto', 'X', '--reason', 'r', '--from', 'OP', '--version', version];
    expect(await invoke(...veto)).toBe(4);
    expect(error.mock.calls).toHaveLength(1);
    expect(error.mock.calls[0]?.[0]).toContain(holder);
    expect(log.mock.calls).toHaveLength(0);
    expect(listChecklist(version).items.find(({ id }) => id === 'X')?.owner).toBe('OP');
    expect(listChecklist(version).history.filter(({ field }) => field === 'claim')).toHaveLength(0);

    expect(await invoke(...veto, '--hq-override')).toBe(0);
    expect(error.mock.calls).toEqual([[`hq override: seat veto — not-holder (holder ${holder} gen 1)`]]);
    expect(events.filter((event) => event === 'cli-override')).toHaveLength(1);
    expect(listChecklist(version).items.find(({ id }) => id === 'X')?.owner).toBeUndefined();
    expect(listChecklist(version).history.filter(({ field }) => field === 'claim')).toHaveLength(1);

    expect(await invoke('work', 'roster')).toBe(0);
    expect(log.mock.calls).toEqual([['roster: (none) — roster cells by priority']]);
    expect(events).toEqual([]);
    expect(await invoke('work', 'roster', 'A', 'B', '--version', version)).toBe(4);
    expect(error.mock.calls).toHaveLength(1);
    expect(log.mock.calls).toHaveLength(0);
    expect(readRoster(root)).toBeUndefined();
  } finally {
    error.mockRestore();
    log.mockRestore();
    process.exitCode = previousExit ?? 0;
    if (previousOverride === undefined) resetElanousConfigDir();
    else setElanousConfigDir(previousOverride, previousOverrideSource);
    if (previousState === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = previousState;
    if (previousConfig === undefined) delete process.env.ELANOUS_CONFIG_DIR;
    else process.env.ELANOUS_CONFIG_DIR = previousConfig;
    rmSync(root, { recursive: true, force: true });
  }
});
