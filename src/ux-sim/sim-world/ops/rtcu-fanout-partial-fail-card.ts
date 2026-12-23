// RTCU-FANOUT-PARTIAL-FAIL-CARD — Two-device RTCU fan-out with one device down produces a partial-results card (1 success, 1 failure)
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerFanoutCommands } from '../../../els/fanout-cli.js';
import type { ElsResult } from '../../../els/core.js';
import type { runDeviceFanout } from '../../../els/fanout.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

type Card = Awaited<ReturnType<typeof runDeviceFanout>>;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'RTCU-FANOUT-PARTIAL-FAIL-CARD',
    title: 'Two-device RTCU fan-out with one device down produces a partial-results card (1 success, 1 failure)',
    async run(ctx) {
      const devices = [
        { os: 'macos', tag: 'role:els', name: `sim-${ctx.seed}-${randomUUID()}` },
        { os: 'windows', tag: 'role:els', name: `sim-${ctx.seed}-${randomUUID()}` },
        { os: 'linux', tag: 'role:test', name: `sim-${ctx.seed}-${randomUUID()}` },
      ];
      // Alternate which device is down across seeds while always keeping 1 healthy and 1 down.
      const downOs = ctx.seed % 2 === 0 ? 'windows' : 'macos';
      const upOs = downOs === 'windows' ? 'macos' : 'windows';
      const calls: string[] = [];
      let release!: () => void;
      const bothStarted = new Promise<void>(resolve => { release = resolve; });

      const servers = devices.map(device => Bun.serve({
        hostname: 'localhost',
        port: 0,
        async fetch(request) {
          assert.equal(new URL(request.url).pathname, '/els/ls');
          assert.equal(request.method, 'GET');
          calls.push(device.name);
          if (calls.length === 2) release();
          await bothStarted;
          if (device.os === downOs) {
            return new Response('private transport detail', { status: 503 });
          }
          return Response.json({ panes: [{ ws: 'work', tab: 'one', title: 'private title' }] });
        },
      }));

      try {
        const ledgerPath = resourceLedgerPath(ctx.universeRoot);
        for (const device of devices) {
          const result = writeHost({
            op: 'add',
            host: device.name,
            health: 'ready',
            by: 'GUARDIAN',
            reason: 'synthetic partial fanout event',
            addTags: [device.tag, `os:${device.os}`, 'cloud:local'],
          }, { ledgerPath });
          assert.equal(result.result, 'applied', result.why);
        }

        mkdirSync(join(ctx.universeRoot, 'els'), { recursive: true });
        writeFileSync(join(ctx.universeRoot, 'els', 'hosts.json'), JSON.stringify({
          hosts: devices.map((device, i) => ({ name: device.name, baseUrl: servers[i]!.url.origin })),
        }));

        const emitted: ElsResult[] = [];
        const cli = new Command();
        registerFanoutCommands(cli, {
          stateRoot: () => ctx.universeRoot,
          emit: result => { emitted.push(result); },
          close: async () => { throw Error('No tab mutations allowed'); },
          childStateEnv: () => ({}),
        });

        await cli.parseAsync(['fanout', '--tag', 'role:els', '--', 'count open tabs'], { from: 'user' });

        assert.equal(emitted.length, 1);
        assert.equal(emitted[0]!.exitCode, 1, emitted[0]!.message);

        const card = JSON.parse(emitted[0]!.message) as Card;
        assert.match(card.runId, /^fan-[a-z0-9]+-[a-f0-9]+$/);
        assert.equal(card.kind, 'device-receipts');
        assert.equal(card.metric, 'tabs');
        assert.equal(card.status, 'partial');
        assert.equal(calls.length, 2);
        assert.deepEqual(new Set(calls), new Set(devices.slice(0, 2).map(d => d.name)));

        assert.equal(card.receipts.length, 2);
        const succeeded = card.receipts.filter(r => r.count !== undefined && !r.reason);
        const failed = card.receipts.filter(r => r.reason !== undefined);
        assert.equal(succeeded.length, 1);
        assert.equal(failed.length, 1);
        assert.equal(card.results.length, 1);
        assert.equal(card.results[0]!.os, upOs);
        assert.equal(card.results[0]!.count, 1);
        assert.equal(failed[0]!.os, downOs);
        assert.equal(failed[0]!.reason, 'unreachable');

        const stored = readFileSync(join(ctx.universeRoot, 'els', 'device-fanout', `${card.runId}.json`), 'utf8');
        assert.deepEqual(JSON.parse(stored), card);
        assert(!stored.includes('private'));
        assert(!stored.includes('count open tabs'));

        ctx.recorder.event('ops.rtcu-fanout-partial-fail-card', {
          runId: card.runId,
          status: card.status,
          succeeded: succeeded.length,
          failed: failed.length,
        });
        ctx.recorder.event('simkit.metric', { tasks: 2, completed: 1, hints: 0, calls: calls.length });
        return { ok: true };
      } finally {
        release();
        for (const server of servers) await server.stop(true);
      }
    },
  },
];
