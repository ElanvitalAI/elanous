// PROMISE-KEPT-RTCU-FANOUT-ONE-SENTENCE — One composite instruction fans out in parallel to three hands across two OSes and three routes with partial-failure receipt card
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { Command } from 'commander';
import type { ElsResult } from '../../../els/core.js';
import { registerFanoutCommands } from '../../../els/fanout-cli.js';
import type { runDeviceFanout } from '../../../els/fanout.js';
import { elsHostName, elsSocketPath, elsSocketPathProblem, type ElsRequest } from '../../../els/protocol.js';
import { createLineDecoder } from '../../../els/wire.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { shortSocketDir } from '../../world.js';
import type { SimWorldScenario } from '../types.js';

type Card = Awaited<ReturnType<typeof runDeviceFanout>>;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-RTCU-FANOUT-ONE-SENTENCE',
    title: 'One composite instruction fans out in parallel to three hands across two OSes and three routes with partial-failure receipt card',
    async run(ctx) {
      let root = ctx.universeRoot;
      let cleanupSocketDir: (() => void) | undefined;
      if (elsSocketPathProblem(elsSocketPath(root))) {
        const priorTmp = process.env.TMPDIR;
        if (process.platform === 'darwin' && priorTmp?.includes('/simkit/')) process.env.TMPDIR = priorTmp.split('/simkit/')[0];
        try {
          const short = shortSocketDir(ctx.universeRoot, 'fanout');
          root = short.dir;
          cleanupSocketDir = short.close;
        } finally {
          if (priorTmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = priorTmp;
        }
      }

      const localName = elsHostName();
      const tailnetName = `sim-tailnet-${ctx.seed}-${randomUUID()}`;
      const vmName = `sim-vm-${ctx.seed}-${randomUUID()}`;
      const excludedName = `sim-excluded-${ctx.seed}-${randomUUID()}`;
      const unreachableName = ctx.seed % 2 === 0 ? vmName : tailnetName;
      const composite = 'open the workspace and verify hand status';

      const delivered: Array<{ host: string; text: string }> = [];
      let release!: () => void;
      const allStarted = new Promise<void>(resolve => { release = resolve; });
      const markStarted = (host: string, text: string) => {
        delivered.push({ host, text });
        if (delivered.length === 3) release();
      };

      const socketPath = elsSocketPath(root);
      mkdirSync(dirname(socketPath), { recursive: true });
      const localSocket = createServer(client => {
        const decoder = createLineDecoder(async line => {
          const req = JSON.parse(line) as ElsRequest;
          if (req.op === 'auth') {
            client.write(JSON.stringify({ exitCode: 0, message: 'auth: ok' }) + '\n');
            return;
          }
          if (req.op === 'ls') {
            client.write(JSON.stringify({ exitCode: 0, message: JSON.stringify({ panes: [{ pane: 'p-local', state: 'idle', title: 'private local' }] }) }) + '\n');
            return;
          }
          if (req.op === 'do') {
            markStarted(localName, req.text);
            await allStarted;
            client.write(JSON.stringify({ exitCode: 0, message: 'sent' }) + '\n');
            return;
          }
          client.write(JSON.stringify({ exitCode: 1, message: 'unexpected op' }) + '\n');
        });
        client.on('data', chunk => decoder.push(chunk));
      });
      await new Promise<void>((resolve, reject) => localSocket.once('error', reject).listen(socketPath, resolve));

      const remoteHosts = [tailnetName, vmName, excludedName];
      const servers = remoteHosts.map(name => Bun.serve({
        hostname: 'localhost',
        port: 0,
        async fetch(request) {
          const url = new URL(request.url);
          if (url.pathname === '/els/ls' && request.method === 'GET') {
            return Response.json({
              host: name,
              panes: [{ ws: 'work', tab: 'main', pane: 'p1', address: 'work/main/p1', state: 'idle', title: 'private title' }],
            });
          }
          if (url.pathname === '/els/do' && request.method === 'POST') {
            const body = await request.json() as { address?: string; text?: string; from?: string };
            assert.equal(body.address, 'work/main/p1');
            markStarted(name, body.text ?? '');
            await allStarted;
            if (name === unreachableName) {
              return new Response('private transport detail', { status: 503 });
            }
            return Response.json({ message: 'sent' });
          }
          return new Response('not found', { status: 404 });
        },
      }));

      try {
        const ledgerPath = resourceLedgerPath(root);
        const entries: Array<{ host: string; tags: string[] }> = [
          { host: localName, tags: ['role:els', 'os:macos', 'cloud:local'] },
          { host: tailnetName, tags: ['role:els', 'os:linux', 'cloud:local'] },
          { host: vmName, tags: ['role:els', 'os:linux', 'cloud:gcp'] },
          { host: excludedName, tags: ['role:test', 'os:windows', 'cloud:local'] },
        ];
        for (const entry of entries) {
          const res = writeHost({
            op: 'add',
            host: entry.host,
            health: 'ready',
            by: 'GUARDIAN',
            reason: 'synthetic composite fanout device',
            addTags: entry.tags,
          }, { ledgerPath });
          assert.equal(res.result, 'applied', res.why);
        }

        mkdirSync(join(root, 'els'), { recursive: true });
        writeFileSync(join(root, 'els', 'hosts.json'), JSON.stringify({
          hosts: remoteHosts.map((name, i) => ({ name, baseUrl: servers[i]!.url.origin })),
        }));

        const emitted: ElsResult[] = [];
        const cli = new Command();
        registerFanoutCommands(cli, {
          stateRoot: () => root,
          emit: result => { emitted.push(result); },
          close: async () => { throw Error('No tab mutations allowed'); },
          childStateEnv: () => ({}),
        });

        // Host literal in selector must be refused before any hand is contacted.
        await cli.parseAsync(['fanout', '--tag', `role:els|host:${tailnetName}`, '--', composite], { from: 'user' });
        assert.equal(emitted.length, 1);
        assert.equal(emitted[0]!.exitCode, 2);
        assert.match(emitted[0]!.message, /world ledger tags/);
        assert.equal(delivered.length, 0);

        // Composite instruction through the shipped CLI entry reaches all 3 tagged hands in parallel.
        emitted.length = 0;
        await cli.parseAsync(['fanout', '--tag', 'role:els', '--', composite], { from: 'user' });
        assert.equal(emitted.length, 1);
        assert.equal(emitted[0]!.exitCode, 1, emitted[0]!.message);

        const card = JSON.parse(emitted[0]!.message) as Card;
        assert.match(card.runId, /^fan-[a-z0-9]+-[a-f0-9]+$/);
        assert.equal(card.kind, 'device-receipts');
        assert.equal(card.metric, 'instruction');
        assert.equal(card.status, 'partial');
        assert.equal(delivered.length, 3);
        assert.deepEqual(new Set(delivered.map(d => d.host)), new Set([localName, tailnetName, vmName]));
        assert.ok(delivered.every(d => d.text === composite));

        assert.equal(card.receipts.length, 3);
        assert.deepEqual(new Set(card.receipts.map(r => r.route)), new Set(['local', 'tailnet', 'vm']));
        assert.deepEqual(new Set(card.receipts.map(r => r.os)), new Set(['macos', 'linux']));
        assert.equal(card.results.length, 2);
        assert.ok(card.results.every(r => r.ok === true && !r.reason));

        const failed = card.receipts.filter(r => r.reason !== undefined);
        assert.equal(failed.length, 1);
        assert.equal(failed[0]!.host, unreachableName);
        assert.equal(failed[0]!.reason, 'unreachable');

        const stored = readFileSync(join(root, 'els', 'device-fanout', `${card.runId}.json`), 'utf8');
        assert.deepEqual(JSON.parse(stored), card);
        assert(!stored.includes('private'));
        assert(!stored.includes(composite));

        ctx.recorder.event('desktop.promise-kept-rtcu-fanout', {
          runId: card.runId,
          status: card.status,
          delivered: delivered.length,
          succeeded: card.results.length,
          failed: failed.length,
        });
        ctx.recorder.event('simkit.metric', { tasks: 3, completed: 2, hints: 0, calls: delivered.length });
        return { ok: true };
      } finally {
        release();
        await new Promise<void>(resolve => localSocket.close(() => resolve()));
        for (const server of servers) await server.stop(true);
        cleanupSocketDir?.();
      }
    },
  },
];
