// The real els federation/list path against network-free fake HTTP devices in the test universe.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { federation } from '../../../els/federation-client.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELS-HOSTS-FROM-WORLD-LEDGER',
  title: 'World ledger retirement and bounded parallel els listing',
  async run(ctx) {
    const state = join(ctx.universeRoot, 'state');
    mkdirSync(join(state, 'els'), { recursive: true });
    writeFileSync(join(state, 'els-remote-ls.yaml'), 'version: 1\nremote_ls:\n  timeout_ms: 300\n  poll_every_ticks: 3\n  down_after_failures: 3\n');
    const hostsFile = join(state, 'els', 'hosts.json');
    writeFileSync(hostsFile, JSON.stringify({ hosts: [
      { name: 'up', baseUrl: 'http://127.0.0.1:1111' }, { name: 'slow1', baseUrl: 'http://127.0.0.1:1112' },
      { name: 'slow2', baseUrl: 'http://127.0.0.1:1113' }, { name: 'old', baseUrl: 'http://127.0.0.1:1114' },
    ] }));
    const ledgerPath = resourceLedgerPath(state);
    for (const host of ['up', 'slow1', 'slow2', 'old']) writeHost({ op: 'add', host, by: 'GUARDIAN', reason: 'scene host', addTags: ['role:els'] }, { ledgerPath });
    writeHost({ op: 'retire', host: 'old', by: 'GUARDIAN', reason: 'scene retirement' }, { ledgerPath });
    const originalFetch = globalThis.fetch;
    const previousConfig = getElanousConfigDirOverride();
    const calls: Array<{ port: string; at: number }> = [];
    globalThis.fetch = Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      calls.push({ port: url.port, at: Date.now() });
      if (url.port === '1111') return Response.json({ host: 'up', panes: [] });
      if (url.port === '1114') return Response.json({ host: 'old', panes: [] });
      if (url.port !== '1112' && url.port !== '1113') throw new Error('unexpected fake device');
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('device timeout')), { once: true });
      });
    }, { preconnect: originalFetch.preconnect }) as typeof fetch;
    setElanousConfigDir(state);
    try {
      const start = Date.now();
      const result = await federation(undefined, state).list();
      const elapsed = Date.now() - start;
      if (result.exitCode !== 0) return simWorldFailure(`listing exit ${result.exitCode}: ${result.message}`);
      const listing = JSON.parse(result.message) as { hosts: Array<{ name: string; reach: string }> };
      const remote = listing.hosts.filter(h => ['up', 'slow1', 'slow2', 'old'].includes(h.name)).map(h => [h.name, h.reach]);
      const stored = JSON.parse(readFileSync(hostsFile, 'utf8')) as { hosts: Array<{ name: string }> };
      const names = stored.hosts.map(h => h.name);
      ctx.recorder.event('listing', { remote, names, calls, elapsed });
      if (JSON.stringify(remote) !== JSON.stringify([['up', 'up'], ['slow1', 'down'], ['slow2', 'down']])) return simWorldFailure(`unexpected listing: ${JSON.stringify(remote)}`);
      if (JSON.stringify(names) !== JSON.stringify(['up', 'slow1', 'slow2']) || calls.some(c => c.port === '1114')) return simWorldFailure(`retired host persisted or queried: ${JSON.stringify(names)}`);
      const slow = calls.filter(c => c.port === '1112' || c.port === '1113');
      if (slow.length !== 2 || Math.abs(slow[1]!.at - slow[0]!.at) >= 200) return simWorldFailure(`slow hosts not queried in parallel: ${JSON.stringify(slow)}`);
      if (elapsed < 250 || elapsed >= 1500) return simWorldFailure(`listing not bounded by short timeout: ${elapsed}ms`);
      return { ok: true };
    } finally {
      globalThis.fetch = originalFetch;
      if (previousConfig === undefined) resetElanousConfigDir(); else setElanousConfigDir(previousConfig);
    }
  },
}];
