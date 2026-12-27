// RES-LEDGER-ONE-READ — fixtures shaped like RES's three operator files (pool gate TSV · util TSV · phase JSON) are POSTed as
// observations through the real owner-auth route, appended to a temp resource ledger, and `eln resources status` must print
// the very values the fixtures hold. Synthetic host names only (host-a · host-b · host-c).
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { handleOpsApi } from '../nexus/api/ops-api.js';
import { setResourceObservationRecorderForTest } from '../nexus/api/resource-ledger.js';
import type { MetaApiOpts } from '../nexus/api/meta-api.js';
import { registerResourceLedgerCommands } from '../cli/resource-ledger-cli.js';
import { readResourceLedger, recordResourceObservations } from './resource-ledger.js';
import { loadResourceObservationPolicy, parseResourceObservationPolicy, resourceStatusView } from './resource-observation.js';

const OWNER = 'owner-token-for-observations';
const NOW = new Date('2026-12-01T05:00:00.000Z');
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

// Shaped like the RES pool-gate TSV (member · registry · digest==pin · credential call · verdict · in pool).
const POOL_GATE_TSV = [
  'member\tregistry_name\timage_digest==pin\tcred_call\tstatus\tin_podPool\tnote',
  'host-a\tOK\tOK\tOK\tGREEN\tY\t-',
  'host-b\tOK\tRED\tRED\tRED(제외)\tN\tcredential call failed',
].join('\n');
// Shaped like a RES util TSV (a subset of its columns, same names).
const UTIL_TSV = [
  'host\tload1\trunning_pods\treview_slots_used_cap\tcodex_team_used_pct',
  'host-a\t18.87\t7\t2/8\t42',
  'host-b\t4.35\t5\t0/6\t42',
  'host-c\tstopped\t0\t0/4\t42',
].join('\n');
// Shaped like the OP phase JSON.
const PHASE_JSON = '{"phase":"land-flood","since":"2026-11-30T21:54:00.000Z","by":"OP"}';

const tsvRows = (tsv: string) => {
  const [header, ...rows] = tsv.split('\n').map(line => line.split('\t'));
  return rows.map(cells => Object.fromEntries(header!.map((key, i) => [key, cells[i] ?? ''])));
};
const num = (value: string) => Number.isFinite(Number(value)) ? Number(value) : null;

/** What a RES script would POST: the product never reads these files itself. */
function observationsFromFixtures(at: string) {
  const phase = JSON.parse(PHASE_JSON) as { phase: string; since: string };
  const util = tsvRows(UTIL_TSV);
  return [
    { event: 'phase-declared', at, by: 'res-script', phase: phase.phase, since: phase.since },
    { event: 'phase-policy', at, by: 'res-script', phase: phase.phase, version: 'phase-policy-v1' },
    ...tsvRows(POOL_GATE_TSV).map(row => ({ event: 'pool-gate-observed', at, by: 'res-script', host: row.member,
      registry: row.registry_name, imagePin: row['image_digest==pin'], credCall: row.cred_call, status: row.status,
      inPool: row.in_podPool === 'Y', note: row.note })),
    ...util.map(row => {
      const [used, cap] = row.review_slots_used_cap!.split('/');
      return { event: 'host-util-observed', at, by: 'res-script', host: row.host, slotsUsed: num(used!), slotsCap: num(cap!),
        pods: num(row.running_pods!), load1: num(row.load1!) };
    }),
    ...util.map(row => ({ event: 'vm-state-observed', at, by: 'res-script', host: row.host, state: row.load1 === 'stopped' ? 'stopped' : 'running' })),
    { event: 'image-pin-observed', at, by: 'res-script', host: 'host-a', digest: 'sha256:caeedfd0ac1e' },
    { event: 'subscription-observed', at, by: 'res-script', provider: 'codex-pool-1', usedPercent: num(util[0]!.codex_team_used_pct!), resetAt: null },
  ];
}

let dir = '';
let ledger = '';
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'res-observation-'));
  ledger = join(dir, 'events.jsonl');
  setResourceObservationRecorderForTest(events => recordResourceObservations(events, ledger));
});
afterEach(() => {
  setResourceObservationRecorderForTest(null);
  rmSync(dir, { recursive: true, force: true });
});

const meta = { bearerToken: OWNER } as MetaApiOpts;
const post = (body: unknown, headers: Record<string, string> = { authorization: `Bearer ${OWNER}` }, metaApi: MetaApiOpts = meta) =>
  Promise.resolve(handleOpsApi(new Request('http://127.0.0.1/v1/ops/resources/observations', {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body),
  }), metaApi));

async function statusLines(configuredHosts: string[]): Promise<string[]> {
  const lines: string[] = [];
  const original = console.log;
  console.log = (line: unknown) => { lines.push(String(line)); };
  try {
    const program = new Command();
    const resources = program.command('resources');
    registerResourceLedgerCommands(resources, { events: () => readResourceLedger(ledger), hosts: () => configuredHosts.map(host => ({ host })), now: () => NOW });
    await program.parseAsync(['resources', 'status'], { from: 'user' });
  } finally { console.log = original; }
  return lines;
}
const row = (lines: string[], host: string) => lines.find(line => line.split('\t')[0] === host || line.split('\t')[0] === `${host} (설정 밖)`);

test('fixture observations POSTed by the owner print the same values in eln resources status', async () => {
  const response = await post({ observations: observationsFromFixtures(minutesAgo(2)) });
  expect(response.status).toBe(201);
  expect(((await response.json()) as { recorded: number }).recorded).toBe(observationsFromFixtures(minutesAgo(2)).length);

  const lines = await statusLines(['host-a', 'host-b']);
  expect(lines[0]).toBe('국면\tland-flood (since 2026-11-30T21:54:00.000Z)\t정책 phase-policy-v1\t관측 2m\t(낡음 기준 15분)');
  expect(row(lines, 'host-a')).toBe('host-a\trunning\tGREEN (OK·OK·OK·Y)\t2/8\t7\tsha256:caeedfd0ac1e\t2m');
  expect(row(lines, 'host-b')).toBe('host-b\trunning\tRED(제외) (OK·RED·RED·N)\t0/6\t5\tunknown\t2m');
  expect(lines.find(line => line.startsWith('구독\t'))).toBe('구독\tcodex-pool-1\t42%\t관측 2m');
});

test('a host outside the user config gets a row once it is observed', async () => {
  expect((await post({ observations: observationsFromFixtures(minutesAgo(1)) })).status).toBe(201);
  const lines = await statusLines(['host-a']);
  expect(row(lines, 'host-c')).toBe('host-c (설정 밖)\tstopped\tunknown\t0/4\t0\tunknown\t1m');
  // A configured host never observed still has its row — all unknown.
  const view = resourceStatusView({ events: readResourceLedger(ledger), configuredHosts: ['host-a', 'host-d'], now: NOW, policy: loadResourceObservationPolicy() });
  expect(view.hosts.find(item => item.host === 'host-d')).toEqual({ host: 'host-d', configured: true,
    vm: { value: 'unknown', observedAt: null, ageSec: null }, poolGate: { value: 'unknown', observedAt: null, ageSec: null },
    slots: { value: 'unknown', observedAt: null, ageSec: null }, pods: { value: 'unknown', observedAt: null, ageSec: null },
    digest: { value: 'unknown', observedAt: null, ageSec: null } } as never);
});

test('an observation older than the policy stale window reads unknown; a newer one wins', async () => {
  const policy = loadResourceObservationPolicy();
  expect(policy.staleAfterMin).toBe(parseResourceObservationPolicy('version: 1\nobservation:\n  stale_after_min: 15\n').staleAfterMin);
  expect((await post({ observations: observationsFromFixtures(minutesAgo(policy.staleAfterMin + 1)) })).status).toBe(201);
  let lines = await statusLines(['host-a']);
  expect(lines[0]).toBe('국면\tunknown\t정책 unknown\t관측 16m\t(낡음 기준 15분)');
  expect(row(lines, 'host-a')).toBe('host-a\tunknown\tunknown\tunknown\tunknown\tunknown\t16m');
  expect(lines.find(line => line.startsWith('구독\t'))).toBe('구독\tcodex-pool-1\tunknown\t관측 16m');

  // A fresh util row for host-a only refreshes that cell.
  expect((await post({ event: 'host-util-observed', at: minutesAgo(3), by: 'res-script', host: 'host-a', slotsUsed: 3, slotsCap: 8, pods: 6 })).status).toBe(201);
  lines = await statusLines(['host-a']);
  expect(row(lines, 'host-a')).toBe('host-a\tunknown\tunknown\t3/8\t6\tunknown\t16m');
});

test('a future-dated observation is bounded by the Nexus receive time', () => {
  const view = resourceStatusView({ now: NOW, configuredHosts: [], policy: { staleAfterMin: 15 }, events: [
    { event: 'vm-state-observed', at: '2027-01-01T00:00:00.000Z', receivedAt: minutesAgo(20), by: 'res-script', host: 'host-a', state: 'running' },
  ] as never });
  expect(view.hosts[0]!.vm.value).toBe('unknown');
});

test('a non-owner POST is refused and nothing is appended', async () => {
  const body = { observations: observationsFromFixtures(minutesAgo(1)) };
  expect((await post(body, {})).status).toBe(401);
  expect((await post(body, { authorization: 'Bearer not-the-owner' })).status).toBe(401);
  expect((await post(body, { 'x-elanous-operator': 'operator-proxy-secret' })).status).toBe(401);
  expect((await post(body, {}, { noAuth: true } as MetaApiOpts)).status).toBe(403);
  const unwired = await handleOpsApi(new Request('http://127.0.0.1/v1/ops/resources/observations', { method: 'POST', body: JSON.stringify(body) }), undefined);
  expect(unwired.status).toBe(401);
  expect(readResourceLedger(ledger)).toEqual([]);
});

test('a malformed body is refused and nothing is appended', async () => {
  expect((await post('{not json')).status).toBe(400);
  expect((await post({})).status).toBe(400);
  expect((await post({ observations: [] })).status).toBe(400);
  expect((await post({ observations: [{ event: 'lease-created', at: minutesAgo(1) }] })).status).toBe(400);
  // One bad row refuses the whole batch (host-util without a host).
  const good = observationsFromFixtures(minutesAgo(1))[0];
  expect((await post({ observations: [good, { event: 'host-util-observed', at: minutesAgo(1), by: 'res-script', slotsUsed: 1, slotsCap: 2, pods: 0 }] })).status).toBe(400);
  expect((await post({ observations: [{ event: 'pool-gate-observed', at: minutesAgo(1), by: 'res-script', host: 'host-a', registry: 'OK', imagePin: 'OK', credCall: 'OK', status: 'GREEN', inPool: 'Y' }] })).status).toBe(400);
  expect(readResourceLedger(ledger)).toEqual([]);
});


test('Guardian HQ observe is additive: existing status rows, latest facts and stale windows remain identical', async () => {
  await post({ observations: observationsFromFixtures(minutesAgo(1)) });
  const before = await statusLines(['host-a']);
  recordResourceObservations([{
    event: 'hq-memory-observed', at: minutesAgo(1), by: 'guardian', host: 'host-a',
    swapUsedPercent: 94, swapThresholdPercent: 90, action: 'reclaim', actionRef: 'pid=101',
    topRss: [{ pid: 101, rssKb: 1200000, version: '0.4.8', ageSec: 604800, command: 'bun elanous 0.4.8' }],
    staleProcesses: [{ pid: 101, rssKb: 1200000, version: '0.4.8', ageSec: 604800, command: 'bun elanous 0.4.8' }],
  }], ledger);
  expect(await statusLines(['host-a'])).toEqual(before);
  expect(readResourceLedger(ledger).filter(e => e.event === 'hq-memory-observed')).toHaveLength(1);
});
