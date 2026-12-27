// GOAL-POST-LAND-CORE-55984-PROOF — Mac fseventsd read failure does not block disk-pressure playbook-done or duty-fact completion
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { dutyFactPath, kitPorts } from '../../../kit/homeostasis/live.js';
import { runPlaybook } from '../../../kit/homeostasis/playbook.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-POST-LAND-CORE-55984-PROOF',
    title: 'Mac fseventsd read failure does not block disk-pressure playbook-done or duty-fact completion',
    async run(ctx) {
      const base = kitPorts(ctx.universeRoot);
      const rows: Record<string, unknown>[] = [];
      const ports = {
        ...base,
        hosts: () => [{ host: 'unreadable-mac', hq: false, tags: ['os:macos'], health: 'healthy', note: null }],
        diskSpace: () => ({ totalGb: 1000, freeGb: 300 }),
        fileWatcherMemory: () => null,
        card: () => {},
        row: (row: Record<string, unknown>) => {
          rows.push(row);
          base.row(row);
        },
      };

      const res = runPlaybook('graphs/loop-agents/guardian/homeostasis/disk-pressure.yaml', 'K-GUARDIAN-DUTY-DISK', ports, {
        owner: 'guardian',
        duty: 'disk-pressure',
        by: 'GUARDIAN',
        degraded: false,
        forbidArgv: [],
      });

      assert.deepEqual(res.failed, []);
      assert.equal(
        rows.some(r => r.kind === 'file-watcher-memory' && r.host === 'unreadable-mac' && r.outcome === 'unreadable'),
        true,
      );
      const doneRow = rows.find(r => r.kind === 'playbook-done') as { ok?: unknown; failed?: unknown } | undefined;
      assert.equal(doneRow?.ok, true);
      assert.deepEqual(doneRow?.failed, []);

      const factPath = dutyFactPath(ctx.universeRoot, 'guardian', 'disk-pressure', 'GUARDIAN');
      assert.equal(existsSync(factPath), true);
      const fact = JSON.parse(readFileSync(factPath, 'utf8')) as {
        duty?: string;
        by?: string;
        owner?: string;
        playbook?: string;
      };
      assert.equal(fact.duty, 'disk-pressure');
      assert.equal(fact.by, 'GUARDIAN');
      assert.equal(fact.owner, 'guardian');
      assert.equal(fact.playbook, 'guardian-disk-pressure');

      // Edge E1: an actual disk maintenance failure still marks playbook-done.ok=false and skips duty-fact creation.
      const diskFailRoot = join(ctx.universeRoot, 'disk-fail-edge');
      mkdirSync(diskFailRoot, { recursive: true });
      const failBase = kitPorts(diskFailRoot);
      const failRows: Record<string, unknown>[] = [];
      const failRes = runPlaybook('graphs/loop-agents/guardian/homeostasis/disk-pressure.yaml', 'K-GUARDIAN-DUTY-DISK', {
        ...failBase,
        hosts: () => [{ host: 'unreadable-mac', hq: false, tags: ['os:macos'], health: 'healthy', note: null }],
        diskSpace: () => ({ totalGb: 1000, freeGb: 10 }),
        runDoor: () => ({ ok: false, line: 'cleanup failed' }),
        fileWatcherMemory: () => null,
        card: () => {},
        row: (row: Record<string, unknown>) => {
          failRows.push(row);
          failBase.row(row);
        },
      }, {
        owner: 'guardian',
        duty: 'disk-pressure',
        by: 'GUARDIAN',
        degraded: false,
        forbidArgv: [],
      });
      assert.deepEqual(failRes.failed, ['unreadable-mac:relieve']);
      const failDone = failRows.find(r => r.kind === 'playbook-done') as { ok?: unknown } | undefined;
      assert.equal(failDone?.ok, false);
      assert.equal(existsSync(dutyFactPath(diskFailRoot, 'guardian', 'disk-pressure', 'GUARDIAN')), false);

      ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1, hints: 0, calls: 1 });
      ctx.recorder.event('post-land-core-55984', {
        failed: res.failed,
        doneOk: doneRow?.ok,
        factRecorded: true,
        edgeDiskFailOk: failDone?.ok,
      });
      return { ok: true };
    },
  },
];
