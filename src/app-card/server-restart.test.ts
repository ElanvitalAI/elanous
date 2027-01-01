import { expect, test, setSystemTime } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { listAppCards } from './list.js';
import { noteState } from '../app-run/state.js';
import type { AppCardSources } from './list.js';

test('a stale health failure is checking and listing never calls the network', () => {
  const root = mkdtempSync(join(tmpdir(), 'app-card-health-stale-'));
  const originalFetch = globalThis.fetch;
  let calls = 0;
  try {
    globalThis.fetch = (() => { calls++; throw new Error('network forbidden'); }) as unknown as typeof fetch;
    const now = Date.now();
    const source = {
      root, host: { slugs: ['notes'], getManifest: () => ({ title: 'Notes', version: 'v1' }) },
      lifecycles: () => [{ appId: 'notes', status: 'live', currentVersion: 'v1', latestEvent: { occurredAt: '2026-01-01T00:00:00.000Z' } }],
      versions: () => ({ list: () => [{ versionId: 'v1', environment: 'live' }], close: () => {} }),
    } as unknown as AppCardSources;
    expect(noteState(root, 'notes', { state: 'alive', observedAt: now - 100, healthPeriodMs: 1000, aliveSince: now - 5000, restartsToday: 0, lastHealth: { ok: false, at: now - 2000 } })).toBe(true);
    expect(listAppCards(source, 'http://localhost')[0]?.state).toBe('checking');
    expect(calls).toBe(0);
  } finally { globalThis.fetch = originalFetch; rmSync(root, { recursive: true, force: true }); }
});

test('expired runtime observations are checking regardless of their last state', () => {
  const root = mkdtempSync(join(tmpdir(), 'app-card-expired-'));
  try {
    const now = Date.now();
    const source = {
      root, host: { slugs: ['notes'], getManifest: () => ({ title: 'Notes', version: 'v1' }) },
      lifecycles: () => [{ appId: 'notes', status: 'live', currentVersion: 'v1', latestEvent: { occurredAt: '2026-01-01T00:00:00.000Z' } }],
      versions: () => ({ list: () => [{ versionId: 'v1', environment: 'live' }], close: () => {} }),
    } as unknown as AppCardSources;
    setSystemTime(now);
    expect(noteState(root, 'notes', { state: 'failing', observedAt: now, healthPeriodMs: 1000, restartsToday: 0 })).toBe(true);
    setSystemTime(now + 1000);
    expect(listAppCards(source, 'http://localhost')[0]?.state).toBe('checking');
  } finally { setSystemTime(); rmSync(root, { recursive: true, force: true }); }
});

test('cards retain when the current alive or asleep state began across observations', () => {
  const root = mkdtempSync(join(tmpdir(), 'app-card-since-'));
  try {
    const now = Date.now() - 1000;
    const source = {
      root, host: { slugs: ['notes'], getManifest: () => ({ title: 'Notes', version: 'v1' }) },
      lifecycles: () => [{ appId: 'notes', status: 'live', currentVersion: 'v1', latestEvent: { occurredAt: '2026-01-01T00:00:00.000Z' } }],
      versions: () => ({ list: () => [{ versionId: 'v1', environment: 'live' }], close: () => {} }),
    } as unknown as AppCardSources;
    expect(noteState(root, 'notes', { state: 'alive', observedAt: now + 200, healthPeriodMs: 60000, aliveSince: now, restartsToday: 0, lastHealth: { ok: true, at: now + 200 } })).toBe(true);
    expect(listAppCards(source, 'http://localhost')[0]?.changedAt).toBe(new Date(now).toISOString());
    expect(noteState(root, 'notes', { state: 'asleep', observedAt: now + 400, healthPeriodMs: 60000, asleepSince: now + 300, restartsToday: 0 })).toBe(true);
    expect(listAppCards(source, 'http://localhost')[0]?.changedAt).toBe(new Date(now + 300).toISOString());
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a fresh failed health result makes an alive process failing', () => {
  const root = mkdtempSync(join(tmpdir(), 'app-card-health-failed-'));
  try {
    const at = Date.now() - 100;
    const source = {
      root, host: { slugs: ['notes'], getManifest: () => ({ title: 'Notes', version: 'v1' }) },
      lifecycles: () => [{ appId: 'notes', status: 'live', currentVersion: 'v1', latestEvent: { occurredAt: '2026-01-01T00:00:00.000Z' } }],
      versions: () => ({ list: () => [{ versionId: 'v1', environment: 'live' }], close: () => {} }),
    } as unknown as AppCardSources;
    expect(noteState(root, 'notes', { state: 'alive', observedAt: at + 10, healthPeriodMs: 60000, aliveSince: at, restartsToday: 0, lastHealth: { ok: false, at } })).toBe(true);
    const card = listAppCards(source, 'http://localhost')[0];
    expect([card?.state, card?.changedAt]).toEqual(['failing', new Date(at).toISOString()]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a fresh observation from yesterday does not count yesterday restarts as today', () => {
  const root = mkdtempSync(join(tmpdir(), 'app-card-midnight-'));
  try {
    const yesterday = new Date(2026, 5, 1, 23, 59, 59).getTime();
    setSystemTime(yesterday);
    const source = {
      root, host: { slugs: ['notes'], getManifest: () => ({ title: 'Notes', version: 'v1' }) },
      lifecycles: () => [{ appId: 'notes', status: 'live', currentVersion: 'v1', latestEvent: { occurredAt: '2026-01-01T00:00:00.000Z' } }],
      versions: () => ({ list: () => [{ versionId: 'v1', environment: 'live' }], close: () => {} }),
    } as unknown as AppCardSources;
    expect(noteState(root, 'notes', { state: 'alive', observedAt: yesterday, healthPeriodMs: 60000, aliveSince: yesterday, restartsToday: 1, lastHealth: { ok: true, at: yesterday } })).toBe(true);
    setSystemTime(yesterday + 2000);
    expect(listAppCards(source, 'http://localhost')[0]?.restartsToday).toBe(0);
  } finally { setSystemTime(); rmSync(root, { recursive: true, force: true }); }
});

test('a new process cannot inherit the previous process health result', () => {
  const root = mkdtempSync(join(tmpdir(), 'app-card-health-'));
  try {
    const now = Date.now() - 100;
    const source = {
      root, host: { slugs: ['notes'], getManifest: () => ({ title: 'Notes', version: 'v1' }) },
      lifecycles: () => [{ appId: 'notes', status: 'live', currentVersion: 'v1', latestEvent: { occurredAt: '2026-01-01T00:00:00.000Z' } }],
      versions: () => ({ list: () => [{ versionId: 'v1', environment: 'live' }], close: () => {} }),
    } as unknown as AppCardSources;
    expect(noteState(root, 'notes', { state: 'alive', observedAt: now, healthPeriodMs: 60000, aliveSince: now, restartsToday: 0, lastHealth: { ok: true, at: now } })).toBe(true);
    expect(noteState(root, 'notes', { state: 'alive', observedAt: now + 1, healthPeriodMs: 60000, aliveSince: now + 1, restartsToday: 1 })).toBe(true);
    expect(listAppCards(source, 'http://localhost')[0]?.state).toBe('checking');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a new server process lists an old live app as checking, not alive', () => {
  const root = mkdtempSync(join(tmpdir(), 'app-card-restart-'));
  const routes = pathToFileURL(join(process.cwd(), 'src/app-card/routes.ts')).href;
  const state = pathToFileURL(join(process.cwd(), 'src/app-run/state.ts')).href;
  const script = `
    import { handleMyApps } from ${JSON.stringify(routes)};
    import { noteState } from ${JSON.stringify(state)};
    const root = process.argv[1];
    if (process.argv[2] === 'before') {
      const at = Date.now();
      if (!noteState(root, 'notes', { state: 'alive', observedAt: at, healthPeriodMs: 60000, restartsToday: 0, lastHealth: {ok:true, at} })) throw new Error('observation rejected');
    }
    const source = {
      root, host: { slugs: ['notes'], getManifest: () => ({ title: 'Notes', version: 'v1' }) },
      lifecycles: () => [{ appId: 'notes', status: 'live', currentVersion: 'v1', latestEvent: {occurredAt: '2026-01-01T00:00:00.000Z'} }],
      versions: () => ({ list: () => [{versionId:'v1', environment:'live'}], close: () => {} }),
    };
    const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: req => handleMyApps(req, source) });
    try {
      const response = await fetch('http://127.0.0.1:' + server.port + '/v1/my-apps');
      if (response.status !== 200) throw new Error('list failed: ' + response.status);
      const body = await response.json();
      const card = body.apps.find(row => row.id === 'hosted:notes');
      if (!card) throw new Error('card missing');
      console.log(card.state);
    } finally { server.stop(true); }
  `;
  const listFromNewProcess = (mode: string) => {
    const child = spawnSync(process.execPath, ['-e', script, root, mode], { encoding: 'utf8', timeout: 10_000 });
    expect(child.status, child.stderr).toBe(0);
    return child.stdout.trim();
  };
  try {
    const before = listFromNewProcess('before');
    const after = listFromNewProcess('after');
    expect(before).toBe('live');
    expect(after).toBe('checking');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
