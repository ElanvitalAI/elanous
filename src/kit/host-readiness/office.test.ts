// OFFICE-PC-READINESS — an office PC is judged by what it answers over the relay, takes office checks only, and is never reached by ssh.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import type { HostFact } from '../resource-facts/types.js';
import { loadHostTagSchema } from '../resource-facts/host-tags.js';
import { eligibility, ROUTE_PURPOSES } from '../resource-facts/route.js';
import { loadReadinessPolicy, readinessBlocks, readinessPolicyPath, type ReadinessRow } from './index.js';
import { sweepReadiness, sweepTargets } from './live.js';
import { measuredTags } from './capability.js';
import { judgeOffice, parseOfficePolicy } from './office.js';

const P = loadReadinessPolicy(), O = P.office!;
const NOW = Date.parse('2026-12-23T00:00:00Z');
const GIB = 1024 ** 3;
const pc = (over: Partial<HostFact> = {}): HostFact => ({ host: 'pc-a', roles: [], tags: ['os:windows', 'billing:owned', O.tag], registryHealth: 'ready', ...over }) as HostFact;
const row = (over: Partial<ReadinessRow> = {}): ReadinessRow => ({ verdict: 'ready', at: '2026-12-22T23:50:00Z', failed: [], passed: ['relay', 'app', 'disk'], ...over });
const blocks = (f: HostFact, purpose = 'office-check') => readinessBlocks(f, purpose, P, null, null, NOW);

test('the shipped standard asks for no ssh, source or build tool, and its tag is a registry role', () => {
  expect([...O.required]).toEqual(['relay', 'app', 'disk']);
  expect(loadHostTagSchema().axes.role!.values).toContain(O.tag.slice('role:'.length));
  const shipped = parse(readFileSync(readinessPolicyPath(), 'utf8')).platforms.office;
  expect(parseOfficePolicy(shipped)).toEqual(O);
  for (const bad of [{ required: ['app'] }, { required: ['relay', 'git'] }, { tag: 'pc-a' }, { min_free_gb: 'much' }, { purposes: [] }])
    expect(() => parseOfficePolicy({ ...shipped, ...bad })).toThrow('platforms.office');
});

test('a full drive or a missing app version is not ready, and says which', () => {
  expect(judgeOffice({ appVersion: '0.4.24', freeDiskBytes: 40 * GIB }, O)).toMatchObject({ verdict: 'ready', failed: [], passed: ['relay', 'app', 'disk'] });
  expect(judgeOffice({ appVersion: '0.4.24', freeDiskBytes: 1 * GIB }, O)).toMatchObject({ verdict: 'not-ready', failed: ['disk'] });
  expect(judgeOffice({ appVersion: '', freeDiskBytes: Number.NaN }, O).failed).toEqual(['app', 'disk']);
});

test('only a fresh ready answer admits an office check; onboarding, silence and age do not', () => {
  expect(blocks(pc({ readiness: row() }))).toBeNull();
  expect(blocks(pc())).toContain('unmeasured');
  expect(blocks(pc({ registryHealth: 'onboarding', readiness: row() }))).toContain('held');
  expect(blocks(pc({ readiness: row({ verdict: 'not-ready', failed: ['disk'] }) }))).toContain('not-ready: disk');
  expect(blocks(pc({ readiness: row({ at: '2026-12-22T22:50:00Z' }) }))).toContain('stale');
  expect(blocks(pc({ readiness: row({ passed: ['base'] }) }))).toContain('unmeasured: relay,app,disk');
  expect(blocks(pc({ readiness: row(), registryHealthAt: '2026-12-22T23:55:00Z' }))).toContain('unmeasured');
});

test('no build, review or mission goes to an office PC, whatever other role it carries', () => {
  const f = pc({ roles: ['hand', 'review', 'test'], tags: ['os:windows', O.tag, 'role:hand'], readiness: row({ passed: ['base', 'ssh', 'bun', 'node', 'git', 'repo', 'relay', 'app', 'disk'] }) });
  for (const purpose of [...ROUTE_PURPOSES, 'mission']) expect(blocks(f, purpose)).toContain('takes office-check only');
});

test('the sweep asks over the relay, never by ssh, and writes no verdict for a PC that stays silent', async () => {
  const wrote: { host: string; row: ReadinessRow }[] = [], ssh: string[] = [], asked: string[] = [];
  const hosts = [pc(), pc({ host: 'pc-b' })];
  expect(sweepTargets(hosts, P).map(h => h.host)).toEqual(['pc-a', 'pc-b']);
  const report = await sweepReadiness({ policy: P, done: null, hosts, tipEpoch: null, now: () => new Date(NOW),
    ssh: async host => { ssh.push(host); return { status: 255, stdout: '', stderr: '', startMs: 0, endMs: 0 }; },
    office: async host => { asked.push(host); return host === 'pc-a' ? { appVersion: '0.4.24', freeDiskBytes: 40 * GIB } : null; },
    writeRows: rows => { wrote.push(...rows); return rows.length; } });
  expect([ssh, asked.sort()]).toEqual([[], ['pc-a', 'pc-b']]);
  expect(wrote.map(w => [w.host, w.row.verdict])).toEqual([['pc-a', 'ready']]);
  expect(report.results.find(r => r.host === 'pc-b')?.outcome).toBe('unreachable');
  expect(blocks(pc({ readiness: wrote[0]!.row }))).toBeNull();
});

test('a PC that keeps answering is never dropped for age, however long the general lifecycle lets a row live', async () => {
  const DAY_S = 86_400, STEP_MS = 5 * 60_000;
  const long = { verdictMaxAgeS: 30 * DAY_S };
  const policy = { ...P, sweepIntervalMs: STEP_MS, capabilityAge: undefined, lifecycle: new Map([...(P.lifecycle ?? new Map())].map(([kind, life]) => [kind, { ...life, ...long }])) } as typeof P;
  expect([...policy.lifecycle!.keys()]).not.toEqual([]);
  let current: ReadinessRow | undefined, tags = pc().tags!, writes = 0;
  const refused: string[] = [];
  for (let now = NOW; now <= NOW + 6 * 3_600_000; now += STEP_MS) {
    const before = current && readinessBlocks(pc({ readiness: current }), 'office-check', policy, null, null, now);
    if (before) refused.push(before);
    await sweepReadiness({ policy, done: null, hosts: [pc({ readiness: current, tags })], tipEpoch: null, now: () => new Date(now),
      ssh: async () => { throw new Error('ssh'); },
      office: async () => ({ appVersion: '0.4.24', freeDiskBytes: 40 * GIB }),
      writeRows: rows => { current = rows[0]!.row; tags = measuredTags(tags, current.passed!); writes++;   /* as the ledger writer does */ return rows.length; } });
  }
  expect(refused).toEqual([]);
  expect(writes).toBe(13);                                            // the first answer, then every half hour: not one row per sweep
});

test('the real route refuses build, review and mission for an office PC that also carries a worker role', () => {
  const gate = { policy: P, done: null, contract: null } as unknown as Parameters<typeof eligibility>[3];
  const roles = ['gate', 'hand', 'review', 'test'] as HostFact['roles'];
  const worker = { host: 'pc-a', roles, health: 'healthy', source: 'registry', registryHealth: 'ready', readiness: row({ passed: ['base', 'ssh', 'bun', 'node', 'git', 'repo', 'relay', 'app', 'disk'] }) } as unknown as HostFact;
  for (const purpose of ['pregate', 'review', 'hand-placement'] as const)
    expect([purpose, eligibility({ ...worker, tags: ['os:windows', O.tag, 'role:hand', 'role:gate', 'role:review'] }, purpose, null, gate, NOW).why]).toEqual([purpose, `readiness office PC takes office-check only, not ${purpose}`]);
});
