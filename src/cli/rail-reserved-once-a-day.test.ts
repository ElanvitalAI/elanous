import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { railLedgerRun } from './rail-ledger-cli.js';
import type { ResourceFacts } from '../kit/resource-facts/types.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

test('rail installs a reserved host after the other hosts, at most once in 24 hours', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rail-reserved-test-'));
  roots.push(root);
  const sha = 'b'.repeat(40);
  const facts = { hosts: [
    { host: 'hq', hq: true, health: 'healthy', source: 'ledger', paid: false },
    { host: 'worker', hq: false, health: 'healthy', source: 'ledger', paid: false },
    { host: 'reserved', hq: false, health: 'reserved', source: 'ledger', paid: false },
    { host: 'default-reserved', hq: false, health: 'reserved', source: 'default', paid: false },
  ] } as unknown as ResourceFacts;
  const calls: string[] = [];
  let now = new Date('2026-12-24T00:00:00.000Z');
  const run = () => railLedgerRun([], {
    stateRoot: root, host: 'hq', env: { ELANOUS_ACTOR: 'graph:rail' }, now: () => now,
    out: () => {}, err: () => {}, railAllowed: () => true, readWorldFacts: () => facts,
    installHost: async call => { calls.push(call.host); return { ok: true, installedSha: call.sha, screenSha: call.sha }; },
    spawn: () => { throw new Error('unexpected shell wrapper'); },
  }, { worldHosts: true, railDir: join(root, 'rail'), pin: sha, hosts: 'all' });
  expect(await run()).toBe(0);
  expect(calls).not.toContain('default-reserved');
  expect(calls).toContain('reserved');
  expect(calls.indexOf('reserved')).toBeGreaterThan(calls.indexOf('hq'));
  expect(calls.indexOf('reserved')).toBeGreaterThan(calls.indexOf('worker'));
  now = new Date('2026-12-24T23:59:59.999Z');
  expect(await run()).toBe(0);
  expect(calls.filter(host => host === 'reserved')).toHaveLength(1);
  now = new Date('2026-12-25T00:00:00.000Z');
  expect(await run()).toBe(0);
  expect(calls.filter(host => host === 'reserved')).toHaveLength(2);
});

test('a hanging reserved install does not hold the rail or delay the next run', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rail-reserved-hang-'));
  roots.push(root);
  const sha = 'd'.repeat(40);
  const facts = { hosts: [
    { host: 'hq', hq: true, health: 'healthy', source: 'ledger', paid: false },
    { host: 'worker', hq: false, health: 'healthy', source: 'ledger', paid: false },
    { host: 'reserved', hq: false, health: 'reserved', source: 'ledger', paid: false },
  ] } as unknown as ResourceFacts;
  const rows: string[] = [], calls: string[] = [];
  let enter!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  let finish!: () => void;
  const hanging = new Promise<void>(resolve => { finish = resolve; });
  let record!: () => void;
  const recorded = new Promise<void>(resolve => { record = resolve; });
  const run = () => railLedgerRun([], {
    stateRoot: root, host: 'hq', env: { ELANOUS_ACTOR: 'graph:rail' },
    now: () => new Date('2026-12-24T00:00:00.000Z'),
    out: line => { rows.push(line); if (line.startsWith('reserved reserved:')) record(); }, err: line => rows.push(line), railAllowed: () => true, readWorldFacts: () => facts,
    installHost: async call => {
      calls.push(call.host);
      if (call.host === 'reserved') {
        enter();
        await hanging;
        return { ok: false, installedSha: null, detail: 'host did not answer' };
      }
      return { ok: true, installedSha: call.sha, screenSha: call.sha };
    },
    spawn: () => { throw new Error('unexpected shell wrapper'); },
  }, { worldHosts: true, railDir: join(root, 'rail'), pin: sha });
  const first = run();
  await entered;
  try {
    // Bound a broken implementation so it fails rather than hanging the suite.
    expect(await Promise.race([first, Bun.sleep(1000).then(() => 'still pending')])).toBe(0);
    // The first reserved call is still pending while the next real rail runs.
    expect(await run()).toBe(0);
    expect(calls.filter(host => host === 'worker')).toHaveLength(2);
    expect(calls.filter(host => host === 'reserved')).toHaveLength(1);
  } finally { finish(); }
  await recorded;
  expect(rows.filter(row => row.startsWith('reserved reserved:'))).toEqual(['reserved reserved: host did not answer']);
});

test('an unreachable reserved host produces one row after ordinary hosts complete', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rail-reserved-unreachable-'));
  roots.push(root);
  const sha = 'c'.repeat(40);
  const facts = { hosts: [
    { host: 'hq', hq: true, health: 'healthy', source: 'ledger', paid: false },
    { host: 'worker', hq: false, health: 'healthy', source: 'ledger', paid: false },
    { host: 'reserved', hq: false, health: 'reserved', source: 'ledger', paid: false },
    { host: 'default-reserved', hq: false, health: 'reserved', source: 'default', paid: false },
  ] } as unknown as ResourceFacts;
  const completed: string[] = [], rows: string[] = [];
  const rc = await railLedgerRun([], {
    stateRoot: root, host: 'hq', env: { ELANOUS_ACTOR: 'graph:rail' },
    now: () => new Date('2026-12-24T00:00:00.000Z'),
    out: line => rows.push(line), err: line => rows.push(line), railAllowed: () => true, readWorldFacts: () => facts,
    installHost: async call => {
      if (call.host === 'reserved') {
        expect(completed).toContain('hq');
        expect(completed).toContain('worker');
        return { ok: false, installedSha: null, transportRc: 255, detail: 'host did not answer' };
      }
      completed.push(call.host);
      return { ok: true, installedSha: call.sha, screenSha: call.sha };
    },
    spawn: () => { throw new Error('unexpected shell wrapper'); },
  }, { worldHosts: true, railDir: join(root, 'rail'), pin: sha });
  expect(rc).toBe(0);
  expect(rows.filter(row => row.includes('reserved'))).toHaveLength(1);
});
