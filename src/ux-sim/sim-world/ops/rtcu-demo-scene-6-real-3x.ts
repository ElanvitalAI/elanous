import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerFanoutCommands } from '../../../els/fanout-cli.js';
import type { runDeviceFanoutSeries } from '../../../els/fanout-series.js';
import type { ElsResult } from '../../../els/core.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { createFakeFetchDevice } from '../../fake-fetch.js';
import { simkitPorts } from '../../simkit/isolation.js';
import { simWorldScenarios as safety } from '../desktop/rtcu-demo-scene-6-sim-green.js';
import type { SimWorldScenario } from '../types.js';

type Series = Awaited<ReturnType<typeof runDeviceFanoutSeries>>;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-DEMO-SCENE-6-REAL-3X',
  title: 'Scene 6 requires three consecutive receipts on the same device roster',
  async run(ctx) {
    // Observation: real CLI receipts. Judgment: three complete runs on the same roster.
    // Recovery: stop and preserve failures; safety checks retain drafts and deny unconsented support.
    // Synthetic transport only: these receipts do not attest physical hardware execution.
    // Process lifecycle edges are n/a: this tagged metadata-read path spawns no process.
    const ports = simkitPorts();
    for (const mode of ['success', 'partial', 'roster-change'] as const) {
      const root = join(ctx.universeRoot, mode);
      const ledgerPath = resourceLedgerPath(root);
      const hosts = ['macos', 'windows'].map(os => ({ os, name: `sim-${randomUUID()}`, calls: 0 }));
      const urls = hosts.map((_, i) => `http://127.0.0.1:${ports[i]}`);
      const device = createFakeFetchDevice(hosts.map((host, i) => ({
        url: `${urls[i]}/els/ls`, method: 'GET',
        response(request) {
          assert.equal(new URL(request.url).pathname, '/els/ls');
          assert.equal(request.method, 'GET');
          host.calls++;
          if (mode === 'roster-change' && host.os === 'windows' && host.calls === 1) {
            assert.equal(writeHost({ op: 'retire', host: host.name, by: 'GUARDIAN',
              reason: 'synthetic roster change' }, { ledgerPath }).result, 'applied');
          }
          if (mode === 'partial' && host.os === 'windows' && host.calls === 2) {
            return new Response('private failure detail', { status: 503 });
          }
          return Response.json({ panes: [{ ws: 'work', tab: String(host.calls), title: 'private title' }] });
        },
      })));
      try {
        for (const host of hosts) assert.equal(writeHost({ op: 'add', host: host.name,
          health: 'ready', by: 'GUARDIAN', reason: 'synthetic scene 6 devices',
          addTags: ['role:els', `os:${host.os}`, 'cloud:local'],
        }, { ledgerPath }).result, 'applied');
        mkdirSync(join(root, 'els'), { recursive: true });
        writeFileSync(join(root, 'els', 'hosts.json'), JSON.stringify({
          hosts: hosts.map((host, i) => ({ name: host.name, baseUrl: urls[i] })),
        }));
        const emitted: ElsResult[] = [];
        const cli = new Command();
        registerFanoutCommands(cli, { stateRoot: () => root, emit: result => { emitted.push(result); },
          close: async () => { throw Error('No tab mutation allowed'); }, childStateEnv: () => ({}),
        });
        await cli.parseAsync(['fanout', '--tag', 'role:els os:macos|os:windows', '--repeat', '3',
          '--', 'count open tabs'], { from: 'user' });
        assert.equal(emitted.length, 1);
        assert.equal(emitted[0]!.exitCode, mode === 'success' ? 0 : 1);
        const series = JSON.parse(emitted[0]!.message) as Series;
        assert.equal(series.kind, 'device-receipt-series');
        assert.equal(series.requested, 3); // Source: cell done criterion, three consecutive receipts.
        assert.equal(series.status, mode === 'success' ? 'complete' : 'failed');
        assert.equal(series.consecutive, mode === 'success' ? 3 : 1);
        assert.equal(series.reason, mode === 'success' ? '' : mode === 'partial' ? 'incomplete-run' : 'device-roster-changed');
        assert.equal(series.runIds.length, mode === 'success' ? 3 : 2);
        assert.equal(new Set(series.runIds).size, series.runIds.length);
        assert.deepEqual(hosts.map(h => h.calls), mode === 'success' ? [3, 3] : mode === 'partial' ? [2, 2] : [2, 1]);
        for (const runId of series.runIds) {
          const stored = readFileSync(join(root, 'els', 'device-fanout', `${runId}.json`), 'utf8');
          const card = JSON.parse(stored);
          assert.equal(card.runId, runId);
          if (mode === 'success') {
            assert.equal(card.status, 'complete');
            assert.equal(card.receipts.length, 2);
            assert.deepEqual(card.receipts.map((r: { count: number }) => r.count), [1, 1]);
          }
          assert(card.receipts.every((r: { runId: string }) => r.runId === runId));
          assert(!stored.includes('private'));
        }
        const persisted = JSON.parse(readFileSync(join(root, 'els', 'device-fanout-series', `${series.seriesId}.json`), 'utf8'));
        assert.deepEqual(persisted, series);
        // Invalid repeats must be refused before any new device reads.
        const calls = hosts.map(h => h.calls);
        for (const repeat of ['0', '4', '1.5', 'NaN']) {
          await cli.parseAsync(['fanout', '--tag', 'role:els', '--repeat', repeat, '--', 'count panes'], { from: 'user' });
          assert.equal(emitted.at(-1)!.exitCode, 2);
        }
        await cli.parseAsync(['fanout', '--ws', 'work', '--repeat', '3', '--', 'count panes'], { from: 'user' });
        assert.equal(emitted.at(-1)!.exitCode, 2);
        await cli.parseAsync(['fanout', '--tag', 'role:els', '--repeat', '3', '--', 'unsupported sentence'], { from: 'user' });
        assert.equal(emitted.at(-1)!.exitCode, 1);
        const unavailable = JSON.parse(emitted.at(-1)!.message) as Series;
        assert.equal(unavailable.reason, 'run-unavailable');
        assert.equal(unavailable.consecutive, 0);
        assert.deepEqual(unavailable.runIds, []);
        assert.deepEqual(hosts.map(h => h.calls), calls);
        ctx.recorder.event('rtcu.scene6.series', { mode, status: series.status, consecutive: series.consecutive });
      } finally { device.restore(); }
    }
    const safetyRoot = join(ctx.universeRoot, 'safety');
    mkdirSync(safetyRoot, { recursive: true });
    assert.deepEqual(await safety[0]!.run({ ...ctx, universeRoot: safetyRoot }), { ok: true });
    return { ok: true };
  },
}];
