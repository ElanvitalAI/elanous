import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { railLedgerRun } from '../../../cli/rail-ledger-cli.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { projectRail, readRailRows } from '../../../kit/stage-ledger/rail.js';
import { canaryLedger, installingHosts } from '../../../worker/fleet-canary-ledger.js';

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'rail-marker-')); });
afterEach(() => rmSync(root, { recursive: true, force: true }));
const SHA = 'a'.repeat(40);
const facts = resolveFacts({ policy: null, actors: ['hq', 'far', 'near', 'side'].map(host => ({ id: `host:${host}`, kind: 'host', host, declaredState: 'on', state: 'on',
  reason: null, meta: { tags: ['os:linux', 'role:hand'], registryHealth: 'ready', health: 'healthy' } })) });
const rail = async (install: (host: string) => Promise<{ ok: boolean; detail?: string }>) => {
  const errs: string[] = [];
  const rc = await railLedgerRun([], { stateRoot: root, host: 'hq', railAllowed: () => true, readWorldFacts: () => facts, out: () => {}, err: l => errs.push(l),
    env: { ELANOUS_ACTOR: 'OP', ELANOUS_WHY: 'sim' }, observeHostFailure: () => {}, raiseIncident: () => 'raised',
    installHost: async c => { const r = await install(c.host); return { ...r, installedSha: r.ok ? c.sha : null }; },
  }, { worldHosts: true, pin: SHA, railDir: join(root, 'rail') });
  return { rc, errs: errs.join('\n'), row: projectRail(readRailRows(root)).lastByKind.rail! };
};

test('a host that took the build counts as installed while a fleet launch holds the canary ledger', async () => {
  // The launch path: canaryLedger → IMMEDIATE transaction → SSH. Here the lock is taken once every host is installing.
  const launch = canaryLedger(root);
  let installing = 0;
  try {
    const r = await rail(async host => {
      if (++installing === 4) launch.exec('BEGIN IMMEDIATE');
      await Bun.sleep(50);
      return { ok: true, detail: host };
    });
    expect(r.errs).not.toContain('database is locked');
    expect(r).toMatchObject({ rc: 0, row: { outcome: 'ok', target: SHA } });
    expect(r.row.failedHosts).toBeUndefined();
  } finally { launch.exec('ROLLBACK'); launch.close(); }
}, 90000);

test('an install that failed is still a failure, and markers come and go when the ledger is free', async () => {
  const seen: string[][] = [];
  const r = await rail(async host => { await Bun.sleep(50); seen.push([...installingHosts(root)].sort()); return host === 'far' ? { ok: false, detail: 'no disk' } : { ok: true }; });
  expect(r.row.failedHosts).toEqual([{ host: 'far', detail: 'no disk' }]);
  expect([...r.row.installedHosts!].sort()).toEqual(['near', 'side']); // the canary runs on these only
  expect(seen[0]).toEqual(['far', 'hq', 'near', 'side']);
  expect([...installingHosts(root)]).toEqual([]);
});
