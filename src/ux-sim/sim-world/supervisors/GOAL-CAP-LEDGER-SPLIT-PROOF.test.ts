// Test universe only. No process lifecycle (setsid, double-fork, sync-busy, reaper, Windows, inherited-fd).
import { expect, test, setSystemTime, spyOn } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { liveWriteRows, sweepReadiness } from '../../../kit/host-readiness/live.js';
import { filterHosts, hostGet, hostRowOf } from '../../../kit/host-source/index.js';
import { resourceFacts, resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { registerHostSubcommands } from '../../../resource-ledger/host-registry-cli.js';
import { recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';

async function cli(...args: string[]) {
  const world = new Command();
  registerHostSubcommands(world);
  const log = spyOn(console, 'log').mockImplementation(() => {});
  try {
    await world.parseAsync(['host', ...args], { from: 'user' });
    return log.mock.calls.map(call => call[0]).join('\n');
  } finally { log.mockRestore(); }
}

test('HEAL sweep → measured host@1 → world host ls/show → expiry withdraws only the effective role', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cap-ledger-'));
  const original = process.env.ELANOUS_STATE_DIR;
  const before = process.env.RESOURCE_FACTS_LEDGER;
  process.env.ELANOUS_STATE_DIR = root;
  const ledger = resourceLedgerPath(root);
  process.env.RESOURCE_FACTS_LEDGER = ledger;
  const host = 'synthetic-cap-worker';
  const start = Date.now();
  const now = () => new Date();
  const declare = (meta: Record<string, unknown>) => recordWorldEvents([{ event: 'world-actor', at: now().toISOString(),
    by: 'GUARDIAN', actor: { id: `host:${host}`, kind: 'host', host, registered: true, mode: 'owner', meta } }], ledger);
  try {
    setSystemTime(start);
    declare({ roles: ['review'], tags: ['role:review', 'cap:fake'], registryHealth: 'ready', registryState: 'active' });
    const policy = loadReadinessPolicy();
    const sweep = (login: string) => sweepReadiness({ policy, now, done: null, tipEpoch: null,
      hosts: resourceFacts({ fresh: true }).hosts.filter(h => h.host === host),
      ssh: async () => ({ status: 0, stdout: `gh_auth=ok\nbrain_login=${login}\ndesktop=ok`, stderr: '', startMs: start, endMs: start }),
      writeRows: rows => liveWriteRows(rows, ledger, now()) });
    expect(hostGet(host)?.capabilities).toEqual([]);
    expect((await sweep('ok')).written).toBe(1);
    declare({ capability: {} });
    resetResourceFactsCache();
    const row = hostGet(host)!;
    expect(filterHosts([row], { role: 'review' })).toHaveLength(1);
    expect(filterHosts([row], { role: 'gh_auth' })).toHaveLength(0);
    const fact = resourceFacts().hosts.find(h => h.host === host)!;
    expect(hostRowOf({ ...fact, roles: [], tags: [] }).roles).toEqual([]);
    expect(hostRowOf({ ...fact, paid: true }).tier).toBe('fixed');
    expect(hostRowOf({ ...fact, preemptible: true }).tier).toBe('spot');
    expect(row.roles).toEqual(['review']);
    expect(row.capabilities).toContain('gh_auth');
    expect(row.capabilities).not.toContain('review');
    expect(row.capabilities).not.toContain('fake');
    const list = () => cli('ls', '--capability', 'gh_auth', '--bundle', 'B-REVIEW', '--json');
    expect(JSON.parse(await list())).toMatchObject([{ host, tier: 'local', roles: ['review'] }]);
    const show = async () => JSON.parse(await cli('show', host, '--json')).row;
    expect((await show()).meta).toMatchObject({ readiness: { verdict: 'not-ready' },
      capability: { brain_login: { fresh: true, probe: 'probeBrainLogin', last_pass: new Date(start).toISOString() } } });
    expect(await cli('ls', '--bundle', 'B-REVIEW')).toContain('brain_login=pass/fresh');
    setSystemTime(start + policy.capabilityAge!.get('brain_login')! * 1000 + 1000);
    expect(hostGet(host)?.roles).toEqual([]);
    expect(JSON.parse(await list())).toEqual([]);
    expect(await cli('show', host)).toContain('brain_login=pass/stale');
    expect((await sweep('missing')).written).toBe(1);
    expect((await show()).meta.capability.brain_login).toMatchObject({ ok: false, fresh: true, last_pass: new Date(start).toISOString() });
  } finally {
    setSystemTime();
    resetResourceFactsCache();
    if (original === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = original;
    if (before === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = before;
    rmSync(root, { recursive: true, force: true });
  }
});
