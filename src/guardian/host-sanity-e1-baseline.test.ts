import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { sanityTick } from './host-sanity.js';
import { loadIncidentPolicy } from '../kit/incident/index.js';
import { recordWorldEvents, resourceLedgerPath } from '../resource-ledger/resource-ledger.js';

test('pre-repair persistent registry mismatch renews the hold while another host continues', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'host-sanity-e1-baseline-'));
  try {
    const root = join(scratch, 'universe'), ledger = resourceLedgerPath(root), start = new Date();
    const bad = 'spot-gcp-12261918-f9e9f261', good = 'spot-good';
    recordWorldEvents([bad, good].map(host => ({ event: 'world-actor' as const, at: start.toISOString(), by: 'SIM', actor: {
      id: 'host:' + host, host, kind: 'host' as const, mode: 'owner' as const, registered: true, declaredState: 'off' as const,
      meta: { registryState: 'retired', tags: host === bad ? ['billing:spot', 'cloud:aws'] : ['billing:spot', 'cloud:gcp'] },
    } })), ledger);
    const matches = [bad, good].map(host => ({ host, provider: 'gcp', id: host + '-id', state: 'RUNNING' }));
    const census = join(root, 'host-registry/reconcile/last.json');
    mkdirSync(dirname(census), { recursive: true });
    writeFileSync(census, JSON.stringify({ at: start.toISOString(), measured: ['gcp'], unavailable: [], matches,
      drift: matches.map(m => ({ kind: 'retired-still-running', host: m.host, provider: 'gcp' })) }));
    const calls: string[] = [];
    const tick = (ms: number) => sanityTick({ root, ledger, now: new Date(+start + ms), apply: true,
      io: { stateRoot: root, policy: loadIncidentPolicy().policy! }, panes: () => [],
      federation: () => ({ hosts: [], seats: {}, path: root }), retire: async host => { calls.push(host); } });
    const journal = () => JSON.parse(readFileSync(join(root, 'host-registry/sanity-retirements.json'), 'utf8'));
    const failure = 'spot-gcp-12261918-f9e9f261: Error: Retirement requires a matching spot registry row';
    expect((await tick(0)).errors).toEqual([failure]);
    expect(calls).toEqual(['spot-good']);
    expect(journal().pending[0]?.retryAt).toBe(+start + 300000);
    expect((await tick(300000)).errors).toEqual([failure]);
    expect(journal().pending).toEqual([]);
    expect(journal().released).toEqual([{ host: 'spot-gcp-12261918-f9e9f261', provider: 'gcp', instance: 'spot-gcp-12261918-f9e9f261-id' }]);
    expect((await tick(600000)).errors).toEqual([failure]);
    expect(journal().pending).toEqual([]);
    expect(journal().released).toEqual([{ host: 'spot-gcp-12261918-f9e9f261', provider: 'gcp', instance: 'spot-gcp-12261918-f9e9f261-id' }]);
    expect(calls).toEqual(['spot-good']);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}, 30000);
