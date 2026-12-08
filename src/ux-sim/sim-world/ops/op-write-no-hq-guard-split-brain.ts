import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { deepStrictEqual, strictEqual } from 'node:assert';
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { Command } from 'commander';
import { registerSeatBootCommands } from '../../../cli/seat-cli.js';
import { registerWorkCommands } from '../../../cli/work-cli.js';
import type { HqDeps } from '../../../hq/hq.js';
import { fileLeaseStore, type LeaseRecord } from '../../../hq/lease.js';
import { readRoster, rosterPath, writeRoster } from '../../../kit/work-pull/index.js';
import { addItem, listChecklist } from '../../../release-loop/checklist.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OP-WRITE-NO-HQ-GUARD-SPLIT-BRAIN',
  title: 'Refuse off-HQ veto and roster writes',
  async run(ctx) {
    const hq = join(ctx.universeRoot, 'holder');
    const remote = join(ctx.universeRoot, 'caller');
    const bootstrap = join(ctx.universeRoot, 'bootstrap');
    const version = '0.0.1';
    const cells = ['A', 'B', 'C', 'D'];
    const leasePath = join(ctx.universeRoot, 'lease.json');
    const store = fileLeaseStore(leasePath, () => 100);
    const lease: LeaseRecord = {
      holder: basename(hq), generation: 1, acquiredAt: 100, renewedAt: 100,
      ttlSeconds: 60, views: {}, dualUnreachableStreak: 0,
    };
    const oldOverride = getElanousConfigDirOverride();
    const oldOverrideSource = getElanousConfigDirOverrideSource();
    const oldState = process.env.ELANOUS_STATE_DIR;
    const oldConfig = process.env.ELANOUS_CONFIG_DIR;
    const oldExit = process.exitCode;
    const oldError = console.error;
    const oldLog = console.log;
    const useHost = (root: string) => {
      setElanousConfigDir(root, 'flag');
      process.env.ELANOUS_STATE_DIR = root;
      process.env.ELANOUS_CONFIG_DIR = root;
    };
    const setup = (root: string) => {
      useHost(root);
      mkdirSync(root, { recursive: true });
      for (const id of cells) addItem(version, { id, title: id, owner: 'OP' });
      writeRoster(root, { version, cells: ['D'], by: 'OP', nowMs: 0 });
    };
    const snapshot = (root: string) => ({
      checklist: listChecklist(version, root),
      roster: readFileSync(rosterPath(root), 'utf8'),
    });
    const invoke = async (root: string, args: string[]) => {
      useHost(root);
      const events: string[] = [];
      const stderr: string[] = [];
      const stdout: string[] = [];
      const deps: HqDeps = {
        config: { hostName: basename(root), standby: basename(remote) },
        hostPath: join(root, 'host'),
        localPath: join(root, 'hq', 'local.json'),
        store, now: () => 100, log: (_category, event) => { events.push(event); },
      };
      const cli = new Command().exitOverride();
      registerSeatBootCommands(cli.command('seat'), {}, deps);
      registerWorkCommands(cli, deps);
      process.exitCode = 0;
      console.error = (line) => { stderr.push(String(line)); };
      console.log = (line) => { stdout.push(String(line)); };
      try {
        await cli.parseAsync(args, { from: 'user' });
        const exit = process.exitCode ?? 0;
        ctx.recorder.event('hq-write.command', { host: basename(root), args, exit, stderr, events });
        return { exit, events, stderr, stdout };
      } finally {
        console.error = oldError;
        console.log = oldLog;
      }
    };
    const veto = (id: string) => ['seat', 'veto', id, '--reason', 'r', '--from', 'OP', '--version', version];
    const roster = ['work', 'roster', 'A', 'B', '--version', version];
    try {
      setup(hq);
      setup(remote);
      setup(bootstrap);
      writeFileSync(leasePath, JSON.stringify(lease));
      const hqBefore = snapshot(hq);
      const remoteBefore = snapshot(remote);
      for (const args of [...cells.map(veto), roster]) {
        const refused = await invoke(remote, args);
        strictEqual(refused.exit, 4);
        strictEqual(refused.stderr.length, 1);
        deepStrictEqual(refused.events.filter((event) => event.startsWith('cli-')), ['cli-refused']);
        deepStrictEqual(refused.stdout, []);
      }
      deepStrictEqual(snapshot(hq), hqBefore);
      deepStrictEqual(snapshot(remote), remoteBefore);
      const read = await invoke(remote, ['work', 'roster', '--json']);
      strictEqual(read.exit, 0);
      deepStrictEqual(read.events, []);
      deepStrictEqual(JSON.parse(read.stdout[0]!).cells, ['D']);

      const allowed = await invoke(hq, veto('A'));
      strictEqual(allowed.exit, 0);
      const hqAfter = snapshot(hq);
      strictEqual(hqAfter.checklist.history.length - hqBefore.checklist.history.length, 1);
      strictEqual(hqAfter.checklist.items.find((item) => item.id === 'A')?.owner, undefined);
      strictEqual((await invoke(hq, roster)).exit, 0);
      deepStrictEqual(readRoster(hq)?.cells, ['A', 'B']);

      const override = await invoke(remote, [...veto('A'), '--hq-override']);
      strictEqual(override.exit, 0);
      strictEqual(override.stderr.length, 1);
      deepStrictEqual(override.events.filter((event) => event.startsWith('cli-')), ['cli-override']);
      const remoteAfter = snapshot(remote);
      strictEqual(remoteAfter.checklist.history.length - remoteBefore.checklist.history.length, 1);
      strictEqual(remoteAfter.checklist.items.find((item) => item.id === 'A')?.owner, undefined);
      const rosterOverride = await invoke(remote, [...roster, '--hq-override']);
      strictEqual(rosterOverride.exit, 0);
      strictEqual(rosterOverride.stderr.length, 1);
      deepStrictEqual(rosterOverride.events.filter((event) => event.startsWith('cli-')), ['cli-override']);
      deepStrictEqual(readRoster(remote)?.cells, ['A', 'B']);

      unlinkSync(leasePath);
      strictEqual((await invoke(bootstrap, roster)).exit, 0);
      deepStrictEqual(readRoster(bootstrap)?.cells, ['A', 'B']);
      const afterSeen = await invoke(remote, ['work', 'roster', 'C', '--version', version]);
      strictEqual(afterSeen.exit, 4);
      deepStrictEqual(readRoster(remote)?.cells, ['A', 'B']);
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: String(error), reason: String(error) };
    } finally {
      if (oldOverride === undefined) resetElanousConfigDir();
      else setElanousConfigDir(oldOverride, oldOverrideSource);
      if (oldState === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = oldState;
      if (oldConfig === undefined) delete process.env.ELANOUS_CONFIG_DIR;
      else process.env.ELANOUS_CONFIG_DIR = oldConfig;
      process.exitCode = oldExit ?? 0;
    }
  },
}];
