import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, finish, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import { DEFAULT_HOSTS } from '../../../kit/resource-facts/defaults.js';
import { simWorldScenarios } from './desk-avoid-hosts-honored.js';
import type { SimWorldScenarioContext } from '../types.js';

const kinds = parseJobKinds(readFileSync('graphs/policies/job-kinds.yaml', 'utf8'));
const hosts = DEFAULT_HOSTS.filter((h) => h.roles.includes('gate')).map((h) => h.host);
const [first, second, third] = hosts as [string, string, string];
const input = (avoid_hosts?: string) => ({ kind: 'pregate-light', by: 'TEST', params: { pr: '1', head: 'abc', ...(avoid_hosts !== undefined ? { avoid_hosts } : {}) } });
const deps = (room: { host: string; free: number }[], nowMs = 1) => ({ nowMs, runnerHost: third, alive: () => true, kill: () => {}, launch: () => 1, room: () => room, registryHosts: () => new Set(hosts) });

for (const withFullHost of [false, true]) test(`DESK-AVOID-HARD: avoided room only, full alternative=${withFullHost}`, () => {
  const dir = mkdtempSync(join(tmpdir(), 'desk-avoid-'));
  try {
    const store = fileDeskStore(dir, () => 0);
    const job = submit(store, kinds, input(first), 0).job;
    const report = dispatchOnce(store, kinds, deps([{ host: first, free: 1 }, ...(withFullHost ? [{ host: second, free: 0 }] : [])]));
    expect(report.launched).toEqual([]);
    expect(store.read(job.key)?.status).toBe('queued');
    expect(report.stalled?.pregate?.why).toContain('avoid-only-room');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('latest explicit list wins on open and terminal requests', () => {
  const dir = mkdtempSync(join(tmpdir(), 'desk-union-'));
  try {
    const store = fileDeskStore(dir, () => 0);
    const job = submit(store, kinds, input(first), 0).job;
    expect(submit(store, kinds, input(second), 1).job.params.avoid_hosts).toBe(second);
    expect(submit(store, kinds, input(''), 2).job.params.avoid_hosts).toBe('');
    expect(submit(store, kinds, input(), 3).job.params.avoid_hosts).toBe('');
    expect(submit(store, kinds, input(second), 4).job.params.avoid_hosts).toBe(second);
    dispatchOnce(store, kinds, deps([{ host: third, free: 1 }]));
    finish(store, job.key, 1, { rc: null, why: 'infra lost', failed: true }, 5);
    expect(submit(store, kinds, input(second), 6).job.params.avoid_hosts).toBe([second, third].join(','));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('infra retry accumulates failed host and no-avoid job still launches', () => {
  const dir = mkdtempSync(join(tmpdir(), 'desk-infra-'));
  try {
    const store = fileDeskStore(dir, () => 0);
    const job = submit(store, kinds, input(first), 0).job;
    expect(dispatchOnce(store, kinds, deps([{ host: second, free: 1 }])).launched[0]?.host).toBe(second);
    finish(store, job.key, 1, { rc: null, why: 'infra lost', failed: true }, 2);
    const report = dispatchOnce(store, kinds, deps([{ host: first, free: 1 }, { host: second, free: 1 }], 3));
    expect(report.infraRequeued?.[0]?.avoid).toBe([first, second].join(','));
    expect(report.launched).toEqual([]);
    expect(store.read(job.key)?.status).toBe('queued');
    const other = submit(store, kinds, { ...input(), params: { pr: '2', head: 'abc' } }, 4).job;
    expect(dispatchOnce(store, kinds, deps([{ host: first, free: 1 }], 5)).launched.map((x) => x.key)).toEqual([other.key]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('ordinary capacity shortage differs from avoidance and queued age does not use the run timeout', () => {
  const dir = mkdtempSync(join(tmpdir(), 'desk-wait-'));
  try {
    const store = fileDeskStore(dir, () => 0);
    const job = submit(store, kinds, input(first), 0).job;
    const minutes = kinds.kinds.get('pregate-light')!.timeoutMin;
    const report = dispatchOnce(store, kinds, deps([{ host: first, free: 0 }], (minutes + 1) * 60_000));
    expect(report.avoidOnlyRoom).toBeUndefined();
    expect(store.read(job.key)?.status).toBe('queued');
    // Give the preferred host more room so the choice does not depend on host name ordering.
    const resumed = dispatchOnce(store, kinds, deps([{ host: first, free: 2 }, { host: second, free: 1 }], (minutes + 1) * 60_000 + 1));
    const softAfter = kinds.desk.avoidSoftAfterMin;
    const relaxed = typeof softAfter === 'number' && minutes + 1 >= softAfter;
    expect(resumed.launched.map(({ key, host }) => [key, host])).toEqual([[job.key, relaxed ? first : second]]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

for (const scenario of simWorldScenarios) test(`scene ${scenario.id}`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'desk-scene-'));
  try {
    const ctx = { universeRoot: root, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext;
    expect(await scenario.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
