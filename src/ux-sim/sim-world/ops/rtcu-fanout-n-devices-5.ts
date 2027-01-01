import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Command } from 'commander';
import { registerFanoutCommands } from '../../../els/fanout-cli.js';
import type { runDeviceFanout } from '../../../els/fanout.js';
import type { ElsResult } from '../../../els/core.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

type Card = Awaited<ReturnType<typeof runDeviceFanout>>;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-FANOUT-N-DEVICES-5-OPS',
  title: 'Five selected devices produce one durable count card',
  async run(ctx) {
    const hosts = ['macos', 'windows', 'linux', 'macos', 'windows'].map(os => ({ os, name: `sim-${randomUUID()}` }));
    const partial = ctx.seed % 2 === 0;
    const calls: string[] = [];
    let release!: () => void;
    const bothStarted = new Promise<void>(resolve => { release = resolve; });
    // Synthetic HTTP boundaries; the CLI, world selection, routing and reducer remain real.
    const servers = hosts.map(host => Bun.serve({
      hostname: 'localhost', port: 0,
      async fetch(request) {
        assert.equal(new URL(request.url).pathname, '/els/ls');
        assert.equal(request.method, 'GET');
        calls.push(host.name);
        if (calls.length === 5) release(); // Contract: all five devices must overlap.
        await bothStarted;
        if (partial && host === hosts[1]) return new Response('private transport detail', { status: 503 });
        return Response.json({ panes: [{ ws: 'work', tab: 'one', title: 'private title' }] });
      },
    }));
    try {
      const ledgerPath = resourceLedgerPath(ctx.universeRoot);
      mkdirSync(dirname(ledgerPath), { recursive: true });
      writeFileSync(ledgerPath, hosts.map(host => JSON.stringify({
        event: 'world-actor', at: '2026-12-23T00:00:00.000Z', by: 'GUARDIAN',
        actor: { id: `host:${host.name}`, kind: 'host', mode: 'owner', registered: true,
          host: host.name, owner: 'GUARDIAN', meta: { registryState: 'active', registryHealth: 'ready',
            tags: ['role:els', `os:${host.os}`, 'cloud:local'] } },
      })).join('\n') + '\n');
      mkdirSync(join(ctx.universeRoot, 'els'), { recursive: true });
      writeFileSync(join(ctx.universeRoot, 'els', 'hosts.json'), JSON.stringify({
        hosts: hosts.map((host, i) => ({ name: host.name, baseUrl: servers[i]!.url.origin })),
      }));
      const emitted: ElsResult[] = [];
      const cli = new Command();
      registerFanoutCommands(cli, {
        stateRoot: () => ctx.universeRoot, emit: result => { emitted.push(result); },
        close: async () => { throw Error('No tab mutations allowed'); }, childStateEnv: () => ({}),
      });
      await cli.parseAsync(['fanout', '--tag', 'role:els', '--', 'count open tabs'], { from: 'user' });
      assert.equal(emitted.length, 1);
      assert.equal(emitted[0]!.exitCode, partial ? 1 : 0, emitted[0]!.message);
      const card = JSON.parse(emitted[0]!.message) as Card;
      assert.match(card.runId, /^fan-[a-z0-9]+-[a-f0-9]+$/);
      assert.equal(card.kind, 'device-receipts');
      assert.equal(card.metric, 'tabs');
      assert.equal(card.status, partial ? 'partial' : 'complete');
      assert.deepEqual(new Set(calls), new Set(hosts.map(h => h.name)));
      assert.equal(calls.length, 5);
      assert.equal(card.receipts.length, 5);
      assert.deepEqual(new Set(card.receipts.map(r => r.os)), new Set(['macos', 'windows', 'linux']));
      assert(card.receipts.every(r => r.runId === card.runId));
      assert.equal(card.results.length, partial ? 4 : 5);
      assert(card.results.every(r => r.count === 1 && !r.reason));
      if (partial) {
        assert.equal(card.receipts.find(r => r.host === hosts[1]!.name)?.reason, 'unreachable');
      }
      const stored = readFileSync(join(ctx.universeRoot, 'els', 'device-fanout', `${card.runId}.json`), 'utf8');
      assert.deepEqual(JSON.parse(stored), card);
      assert(!stored.includes('private'));
      assert(!stored.includes('count open tabs'));
      // The two-device synthetic event also produces exactly one bundled card.
      calls.length = 0;
      emitted.length = 0;
      const twoCli = new Command();
      registerFanoutCommands(twoCli, {
        stateRoot: () => ctx.universeRoot, emit: result => { emitted.push(result); },
        close: async () => { throw Error('No tab mutations allowed'); }, childStateEnv: () => ({}),
      });
      await twoCli.parseAsync(['fanout', '--tag', 'role:els os:windows', '--', 'count open tabs'], { from: 'user' });
      assert.equal(emitted.length, 1);
      const twoCard = JSON.parse(emitted[0]!.message) as Card;
      assert.equal(twoCard.receipts.length, 2);
      assert.equal(twoCard.results.length, partial ? 1 : 2);
      assert.equal(calls.length, 2);
      ctx.recorder.event('desktop.fanout-live-card', { runId: card.runId, status: card.status, receipts: card.receipts.length });
      return { ok: true };
    } finally {
      release();
      for (const server of servers) await server.stop(true);
    }
  },
}];
