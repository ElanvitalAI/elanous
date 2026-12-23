import { afterEach, beforeEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareRailSource } from '../../../kit/stage-ledger/rail-world-install.js';
import { canaryLedger } from '../../../worker/fleet-canary-ledger.js';
import { railLedgerRun } from '../../../cli/rail-ledger-cli.js';
import { loadFleetConductorPolicy, nodeRead, releaseLock, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { closeRequest, entryLine, loadRailPolicy, openRequest, projectRail, readRailRows } from '../../../kit/stage-ledger/rail.js';

// 12-22: HQ ran a build that held FLEET-ONE, but each rail lost one remote host (rc 1), so FLEET-LEAD asked for FLEET-ONE again.
let root: string, repo: string, n = 0;
const git = (...a: string[]) => {
  const r = spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { encoding: 'utf8' });
  if (r.status !== 0) throw Error(r.stderr);
  return r.stdout.trim();
};
const land = (subject: string, body = '') => {
  writeFileSync(join(repo, 'src.ts'), `export const n = ${++n};\n`); git('add', '-A');
  git('commit', '-q', '-m', subject, ...(body ? ['-m', body] : []));
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  return git('rev-parse', 'HEAD');
};
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'lead-sha-')); repo = join(root, 'repo'); mkdirSync(repo); git('init', '-q', '-b', 'main'); });
afterEach(() => rmSync(root, { recursive: true, force: true }));
const start = Date.now();
const row = (kind: string, min: number, end: number, r: { rc: number; target?: string; failedHosts?: { host: string; detail: string }[] }) => {
  const io = { stateRoot: root, policy: loadRailPolicy().policy!, host: 'hq' }, at = (m: number) => new Date(start + m * 60_000);
  const req = openRequest(io, { kind, door: 'rail run', actor: { actor: 'OP', basis: 'sim' } }, at(min));
  if (!req.ok) throw Error(req.reason);
  closeRequest(io, { ...req, kind, door: 'rail run', actor: 'OP' }, r, at(end));
};
const asked = async (at = start, lastInstallAt: string | null = new Date(start - 120 * 60_000).toISOString()) => {
  const cells: string[] = [], bases: string[] = [], dir = join(root, 'loop-agents/fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const ports: ConductorPorts = {
    boards: () => ['0.4.24'], boardList: () => [], throughput: () => ({ lands: null, target: null }), boardSet: () => false,
    brain: async () => null, hosts: () => [], accountPin: () => ({ account: null, why: 'sim' }), launch: () => { throw Error('unused'); },
    readBatch: () => null, pregateStart: () => ({ ok: false, detail: 'unused' }), pregatePoll: () => null, prView: () => null,
    prReady: () => false, mail: () => true,
    fleetLead: { lastInstallAt: () => lastInstallAt ?? undefined, railNow: c => { cells.push(c); return true; }, canary: async () => {},
      sinceInstall: sha => { bases.push(sha); return git('log', '--format=%s', sha + '..HEAD').split('\n'); } },
  };
  const runId = 'tick-' + at;
  await nodeRead({ dir, now: new Date(at), policy: loadFleetConductorPolicy(), ports, runId });
  releaseLock({ dir, runId });
  return { cells, bases };
};
const facts = resolveFacts({ policy: null, actors: ['hq', 'far', 'near', 'side'].map(host => ({ id: `host:${host}`, kind: 'host', host, declaredState: 'on', state: 'on',
  reason: null, meta: { tags: ['os:linux', 'role:hand'], registryHealth: 'ready', health: 'healthy' } })) });
/** The rail graph's install step for one request, on an HQ that runs `installed`. */
const rail = async (cell: string, installed: string, o: { down?: string; hosts?: string; prepare?: (host: string, sha: string) => Promise<any>; onInstall?: () => void; actor?: string; worldFacts?: typeof facts } = {}) => {
  const hosts: string[] = [], out: string[] = [], head = git('rev-parse', 'HEAD');
  mkdirSync(join(root, 'land-rail'), { recursive: true });
  writeFileSync(join(root, 'land-rail/main-status.json'), JSON.stringify({ status: 'green', head, checkedAt: new Date().toISOString(), failingChecks: [] }));
  const rc = await railLedgerRun([], { stateRoot: root, host: 'hq', railAllowed: () => true, readWorldFacts: () => o.worldFacts ?? facts, installedCommit: () => installed,
    prepareHost: o.prepare, installHost: async c => { o.onInstall?.(); hosts.push(c.host); return c.host === o.down ? { ok: false, installedSha: null, detail: 'database is locked' } : { ok: true, installedSha: c.sha }; },
    out: l => out.push(l), err: () => {}, observeHostFailure: () => {}, raiseIncident: () => 'raised',
    env: { ELANOUS_ACTOR: o.actor ?? 'FLEET-LEAD', OPS_GRAPH: 'rail', OPS_IN_WHY: cell, ...(o.hosts ? { RAIL_HOSTS: o.hosts } : {}) },
  }, { worldHosts: true, pinRepo: repo, railDir: join(root, 'rail') });
  return { rc, hosts, out: out.join('\n') };
};

test('FLEET-LEAD asks only for cells the HQ build does not hold, though every later rail lost a host', async () => {
  const base = land('base'), one = land('[OP] First (FLEET-ONE) (#1)');
  row('rail', -60, -50, { rc: 0, target: base });
  row('rail', -40, -20, { rc: 1, failedHosts: [{ host: 'far', detail: 'database is locked' }] });
  row('install', -39, -30, { rc: 0, target: 'versions/0.4.24-dev.0-' + one.slice(0, 12) });
  row('rail', -10, -5, { rc: 0, target: land('docs: a rail of remote hosts only (#2)') }); // HQ did not take this one
  expect(await asked()).toEqual({ cells: [], bases: [one.slice(0, 12)] });
});

test('a new fleet landing after the HQ build is still asked for', async () => {
  const one = land('[OP] First (FLEET-ONE) (#1)');
  row('rail', -40, -20, { rc: 0, target: one });
  row('install', -39, -30, { rc: 0, target: 'versions/0.4.24-dev.0-' + one.slice(0, 12) });
  land('[OP] Second (FLEET-TWO) (#2)');
  expect((await asked()).cells).toEqual(['FLEET-TWO']);
});

test('the rail ledger says the HQ result and the failed hosts apart from the rail rc', () => {
  const one = land('[OP] First (FLEET-ONE) (#1)');
  row('rail', -40, -20, { rc: 5, target: one, failedHosts: [{ host: 'far', detail: 'database is locked' }] });
  row('install', -39, -30, { rc: 0, target: 'versions/0.4.24-dev.0-' + one.slice(0, 12) });
  const line = entryLine(projectRail(readRailRows(root)).lastByKind.rail!);
  expect(line).toContain('failed rc=5');
  expect(line).toContain('본부 설치됨 ' + one.slice(0, 12));
  expect(line).toContain('실패 호스트 far');
  row('rail', -15, -12, { rc: 78 });
  row('install', -5, -4, { rc: 0 }); // after that rail ended: not its install
  expect(projectRail(readRailRows(root)).lastByKind.rail?.hq).toBeUndefined();
});

test('the retry of a partial rail does not install again for a cell HQ already runs, and names the host left behind', async () => {
  const base = land('base'), one = land('[OP] First (FLEET-ONE) (#1)');
  const first = await rail('FLEET-ONE', base, { down: 'far' });
  expect(first).toMatchObject({ rc: 5, hosts: ['far', 'hq', 'near', 'side'] });
  land('docs: main moved (#2)', 'Mentions FLEET-ONE in its body only.');
  const retry = await rail('FLEET-ONE', one);
  expect(retry).toMatchObject({ rc: 4, hosts: [] });
  expect(retry.out).toContain('FLEET-ONE is already in the installed build ' + one.slice(0, 12));
  expect(retry.out).toContain('hosts behind, left to the next regular rail: far');
  expect(projectRail(readRailRows(root)).lastByKind.rail).toMatchObject({ outcome: 'up-to-date', target: one, failedHosts: [{ host: 'far' }] });
});

test('the rail still installs when the cell landed again, never landed, names no cell, or asks for named hosts', async () => {
  const one = land('[OP] First (FLEET-ONE) (#1)');
  land('docs: main moved (#2)');
  expect((await rail('FLEET-NEVER', one)).hosts).toHaveLength(4);
  expect((await rail('regular', one)).hosts).toHaveLength(4);
  expect((await rail('FLEET-ONE', one, { hosts: 'far' })).hosts).toEqual(['far']);
  land('[OP] First again (FLEET-ONE) (#3)');
  expect((await rail('FLEET-ONE', one)).hosts).toHaveLength(4);
});


test('fleet request waits for the installed record and retries on the next pass', async () => {
  const one = land('base');
  row('rail', -30, -24, { rc: 0, target: one });
  land('[OP] Repair (FLEET-TWO) (#2)');
  const last = new Date(start - 24 * 60_000).toISOString();
  expect((await asked(start, last)).cells).toEqual([]);
  const db = canaryLedger(root);
  const rows = db.query('SELECT row FROM chain').all() as { row: string }[];
  db.close();
  expect(rows).toHaveLength(1);
  expect(JSON.parse(rows[0]!.row).errors).toEqual(['install spacing held until ' + new Date(start + 36 * 60_000).toISOString()]);
  expect((await asked(start + 1 * 60_000, null)).cells).toEqual([]);
  const again = canaryLedger(root);
  const unreadable = again.query('SELECT row FROM chain ORDER BY rowid DESC LIMIT 1').get() as { row: string };
  again.close();
  expect(JSON.parse(unreadable.row).errors).toContain('install spacing held: last install time unreadable');
  expect((await asked(start + 37 * 60_000, last)).cells).toEqual(['FLEET-TWO']);
});

test('a failed source delivery isolates only that server before HQ installs; OP is accepted', async () => {
  const base = land('base'); land('[OP] Repair (FLEET-TWO) (#2)');
  const prepared: string[] = [];
  const result = await rail('FLEET-TWO', base, { actor: 'OP', onInstall: () => expect(prepared).toHaveLength(3), prepare: async (host, sha) => {
    prepared.push(host);
    return host === 'far' ? { ok: false, installedSha: null, detail: 'source unavailable' } : { ok: true, installedSha: sha };
  } });
  expect(prepared.sort()).toEqual(['far', 'near', 'side']);
  expect(result.hosts).toEqual(['hq', 'near', 'side']);
  expect(projectRail(readRailRows(root)).lastByKind.rail?.failedHosts).toMatchObject([{ host: 'far' }]);
});


test('a hung server holds up only itself: HQ and the other 33 are installed while it is still silent', async () => {
  const base = land('base'); const sha = land('[OP] Repair (FLEET-PARALLEL) (#2)');
  const names = Array.from({ length: 34 }, (_, i) => `spot${i}`);
  const worldFacts = resolveFacts({ policy: null, actors: ['hq', ...names].map(host => ({ id: `host:${host}`, kind: 'host', host, declaredState: 'on', state: 'on',
    reason: null, meta: { tags: ['os:linux', 'role:hand'], registryHealth: 'ready', health: 'healthy' } })) });
  let active = 0, peak = 0, complete = 0;
  let installs = 0, installsBeforeTimeout = 0;
  const result = await rail('FLEET-PARALLEL', base, { worldFacts, onInstall: () => { installs++; }, prepare: async host => {
    active++; peak = Math.max(peak, active);
    try {
      if (host === 'spot0') {
        const outcome = await prepareRailSource(host, sha, repo, { origin: 'mirror.git', timeoutMs: 1000,
          runner: { local: async () => ({ rc: 0, stdout: '', stderr: '' }), ssh: async () => new Promise<never>(() => {}) } });
        installsBeforeTimeout = installs;
        return outcome;
      }
      await new Promise(resolve => setTimeout(resolve, 10)); complete++;
      return { ok: true, installedSha: sha };
    } finally { active--; }
  } });
  expect(peak).toBe(8);
  expect(complete).toBe(33);
  expect(installsBeforeTimeout).toBe(34);
  expect(result.hosts).toHaveLength(34);
  expect(result.hosts).not.toContain('spot0');
  expect(projectRail(readRailRows(root)).lastByKind.rail?.failedHosts).toMatchObject([{ host: 'spot0', detail: 'source preparation timed out' }]);
});
