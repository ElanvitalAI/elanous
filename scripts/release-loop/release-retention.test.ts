// RELEASE-RETENTION: the 5-release ceiling, referenced-first, orphan grace, receipts, fail-closed.
import { expect, test } from 'bun:test';
import { createScopeCoordination, gcsLeaseStore, planPartRetention, planReleaseRetention, retentionConfig, runRetention, type CoordinationLease, type LeaseStore, type StoredObject, type ObservationState } from './release-retention.js';

const cfg = retentionConfig();
const NOW = Date.parse('2026-12-19T00:00:00Z');
const old = '2026-11-01T00:00:00Z';
const fresh = '2026-12-18T00:00:00Z';
const rel = (v: string, updated = old): StoredObject[] => [`releases/${v}/a.zip`, `releases/${v}/a.zip.blockmap`].map((name) => ({ name, updated }));
const observations = () => { let state: ObservationState | null = null; let generation = 0; return { read: async () => ({ state, generation: String(generation) }), write: async (_scope: string, next: ObservationState, expected: string) => { if (expected !== String(generation)) throw new Error('conflict'); state = next; generation++; } }; };
const leaseStore = (): LeaseStore => {
  let lease: CoordinationLease | null = null;
  let generation = 0;
  return {
    read: async () => ({ lease, generation: String(generation) }),
    write: async (_scope, next, expected) => {
      if (expected !== String(generation)) throw new Error('lease conflict');
      lease = next;
      generation++;
      return String(generation);
    },
    remove: async (_scope, expected) => {
      if (expected !== String(generation)) throw new Error('lease conflict');
      lease = null;
      generation++;
    },
  };
};
const act = (p: { decisions: { name: string; action: string }[] }, v: string) => p.decisions.find((d) => d.name === `releases/${v}/a.zip`)?.action;

test('bucket listing rejects an empty response instead of reporting an empty bucket', async () => {
  const { listBucket } = await import('./release-retention.js');
  expect(() => listBucket('gs://bucket/releases/', () => '')).toThrow();
  expect(() => listBucket('gs://bucket/releases/', () => '[{"metadata":{"name":"releases/1/a"}}]')).toThrow();
  expect(() => listBucket('gs://bucket/releases/', () => '[{"metadata":{"name":"releases/1/a","updated":"unknown"}}]')).toThrow();
  expect(listBucket('gs://bucket/releases/', () => '[]')).toEqual([]);
  expect(listBucket('gs://bucket/releases/', () => '[{"metadata":{"name":"releases/1/a","updated":"2026-12-01T00:00:00Z"}}]')).toEqual([{ name: 'releases/1/a', updated: '2026-12-01T00:00:00Z' }]);
});

test('part retention never treats an object outside its prefix as an orphan', () => {
  const prefix = 'feed/doctor-remedy/';
  const name = `feed/doctor-remedyX${'a'.repeat(64)}-part`;
  const plan = planPartRetention([{ name, updated: old }], new Set(['b'.repeat(64)]), cfg, NOW, prefix, 'manifest.json');
  expect(plan.decisions).toEqual([{ name, action: 'keep', reason: 'outside part prefix' }]);
});

test('policy: ceiling 5, grace 7 days, receipts under the feed prefix', () => {
  expect(cfg.keepReleases).toBe(5);
  expect(cfg.orphanGraceMs).toBe(7 * 86_400_000);
  expect(cfg.receiptsPrefix).toBe('feed/retention-receipts/');
});

test('ceiling: 8 releases → newest 5 stay, older 3 are deleted once past grace; versions sort numerically (0.4.10 > 0.4.9)', () => {
  const vs = ['0.4.9', '0.4.10', '0.4.11', '0.4.12', '0.4.13', '0.4.14', '0.4.15', '0.4.16'];
  const plan = planReleaseRetention(vs.flatMap((v) => rel(v)), new Set(['0.4.16']), cfg, NOW);
  expect(vs.filter((v) => act(plan, v) === 'keep')).toEqual(['0.4.12', '0.4.13', '0.4.14', '0.4.15', '0.4.16']);
  expect(vs.filter((v) => act(plan, v) === 'grace')).toEqual(['0.4.9', '0.4.10', '0.4.11']);
});

test('a live-referenced old version is kept, and the total still never exceeds 5', () => {
  const vs = ['0.4.1', '0.4.12', '0.4.13', '0.4.14', '0.4.15', '0.4.16'];
  const plan = planReleaseRetention(vs.flatMap((v) => rel(v)), new Set(['0.4.16', '0.4.1']), cfg, NOW);
  expect(vs.filter((v) => act(plan, v) === 'keep')).toEqual(['0.4.1', '0.4.13', '0.4.14', '0.4.15', '0.4.16']);
  expect(act(plan, '0.4.12')).toBe('grace');
});

test('orphan inside the grace period waits; objects outside release folders are never touched', () => {
  const objs = [...rel('0.4.10', fresh), ...rel('0.4.11'), ...rel('0.4.12'), ...rel('0.4.13'), ...rel('0.4.14'), ...rel('0.4.15'), { name: 'releases/README.txt', updated: old }];
  const plan = planReleaseRetention(objs, new Set(['0.4.15']), cfg, NOW);
  expect(act(plan, '0.4.10')).toBe('grace');
  expect(plan.decisions.find((d) => d.name === 'releases/README.txt')?.action).toBe('keep');
});

test('fail-closed: no referenced versions / parts → refuse, nothing is deleted even with --apply', async () => {
  const plan = planReleaseRetention(['0.4.1', '0.4.2', '0.4.3', '0.4.4', '0.4.5', '0.4.6'].flatMap((v) => rel(v)), new Set(), cfg, NOW);
  expect(plan.refused).toBeTruthy();
  const removed: string[] = [];
  const r = await runRetention(plan, { remove: async (n) => { removed.push(n); }, writeReceipt: async () => undefined, observations: observations() }, true, new Date(NOW), cfg.receiptsPrefix, cfg.orphanGraceMs);
  expect(removed).toEqual([]);
  expect(r.refused).toBeTruthy();
  expect(planPartRetention([], new Set(), cfg, NOW, 'feed/doctor-remedy/', 'manifest.json').refused).toBeTruthy();
});

test('doctor-remedy parts: listed parts and manifest.json stay; unlisted parts wait out the grace then go; receipt written on apply only', async () => {
  const sha = (c: string) => c.repeat(64);
  const P = 'feed/doctor-remedy/';
  const objs: StoredObject[] = [
    { name: `${P}manifest.json`, updated: old }, { name: `${P}${sha('a')}-deps.tgz`, updated: old },
    { name: `${P}${sha('b')}-deps.tgz`, updated: old }, { name: `${P}${sha('c')}-deps.tgz`, updated: fresh },
  ];
  const plan = planPartRetention(objs, new Set([sha('a')]), cfg, NOW, P, 'manifest.json');
  expect(plan.decisions.map((d) => d.action)).toEqual(['keep', 'keep', 'grace', 'grace']);
  const removed: string[] = [];
  const receipts: Record<string, string> = {};
  const io = { remove: async (n: string) => { removed.push(n); }, writeReceipt: async (n: string, b: string) => { receipts[n] = b; }, observations: observations() };
  const dry = await runRetention(plan, io, false, new Date(NOW), cfg.receiptsPrefix, cfg.orphanGraceMs);
  expect([removed, Object.keys(receipts), dry.dry, dry.deleted]).toEqual([[], [], true, []]);
  const real = await runRetention(plan, io, true, new Date(NOW), cfg.receiptsPrefix, cfg.orphanGraceMs);
  expect(removed).toEqual([]);
  expect(real.refused).toBeUndefined();
  const [name, body] = Object.entries(receipts)[0]!;
  expect(name).toStartWith('feed/retention-receipts/doctor-remedy-2026-12-19');
  expect(JSON.parse(body)).toEqual(real);
  expect(real.grace).toEqual([`${P}${sha('b')}-deps.tgz`, `${P}${sha('c')}-deps.tgz`]);
});

test('apply refuses unsafe deletes until publication and GC are coordinated', async () => {
  const removed: string[] = [];
  const plan = planReleaseRetention(['0.4.1', '0.4.2', '0.4.3', '0.4.4', '0.4.5', '0.4.6'].flatMap((v) => rel(v)), new Set(['0.4.6']), cfg, NOW);
  const io = { remove: async (n: string) => { removed.push(n); }, writeReceipt: async () => {}, observations: observations() };
  await runRetention(plan, io, true, new Date(NOW - cfg.orphanGraceMs), cfg.receiptsPrefix, cfg.orphanGraceMs);
  const receipt = await runRetention(plan, io, true, new Date(NOW), cfg.receiptsPrefix, cfg.orphanGraceMs);
  expect(removed).toEqual([]);
  expect(receipt.refused).toBe('unsafe deletion: retention and publication are not coordinated');
});


test('a stale part plan cannot delete a part published during observation persistence', async () => {
  const name = `feed/doctor-remedy/${'b'.repeat(64)}-part`;
  const liveReferences = new Set(['a'.repeat(64)]);
  const plan = planPartRetention([{ name, updated: old }], liveReferences, cfg, NOW, 'feed/doctor-remedy/', 'manifest.json');
  const removed: string[] = [];
  const io = {
    observations: {
      read: async () => ({ state: { v: 1 as const, scope: 'doctor-remedy', orphans: { [name]: '2026-12-12T00:00:00.000Z' } }, generation: '1' }),
      write: async () => { liveReferences.add('b'.repeat(64)); },
    },
    remove: async (object: string) => { removed.push(object); },
    writeReceipt: async () => {},
  };
  const receipt = await runRetention(plan, io, true, new Date('2026-12-19T00:00:00.000Z'), 'receipts/', 604_800_000);
  expect(liveReferences.has('b'.repeat(64))).toBe(true);
  expect(receipt.refused).toBe('unsafe deletion: retention and publication are not coordinated');
  expect(receipt.grace).toEqual([name]);
  expect(removed).toEqual([]);
});

test('first unreferenced observation persists, expires at the boundary and resets on reference', async () => {
  const io = { remove: async () => {}, writeReceipt: async () => {}, observations: observations() };
  const part = `feed/doctor-remedy/${'b'.repeat(64)}-part`;
  const objects = [{ name: part, updated: old }];
  const plan = (refs: string[]) => planPartRetention(objects, new Set(refs), cfg, NOW, 'feed/doctor-remedy/', 'manifest.json');
  const run = (refs: string[], t: number, apply = true) => runRetention(plan(refs), io, apply, new Date(t), cfg.receiptsPrefix, cfg.orphanGraceMs);
  expect((await run(['a'.repeat(64)], NOW, false)).grace).toEqual([part]);
  expect((await run(['a'.repeat(64)], NOW, true)).grace).toEqual([part]);
  expect((await run(['a'.repeat(64)], NOW + cfg.orphanGraceMs - 1, false)).deleted).toEqual([]);
  expect((await run(['a'.repeat(64)], NOW + cfg.orphanGraceMs, false)).deleted).toEqual([part]);
  await run(['b'.repeat(64)], NOW + cfg.orphanGraceMs);
  expect((await run(['a'.repeat(64)], NOW + cfg.orphanGraceMs + 1, true)).grace).toEqual([part]);
});

test('an unreadable or conflicting observation journal never makes deletion eligible', async () => {
  const plan = planPartRetention([{ name: `feed/doctor-remedy/${'b'.repeat(64)}-x`, updated: old }], new Set(['a'.repeat(64)]), cfg, NOW, 'feed/doctor-remedy/', 'manifest.json');
  const io = { remove: async () => { throw new Error('must not remove'); }, writeReceipt: async () => {}, observations: { read: async () => { throw new Error('offline'); }, write: async () => {} } };
  const receipt = await runRetention(plan, io, true, new Date(NOW), cfg.receiptsPrefix, cfg.orphanGraceMs);
  expect(receipt.refused).toBe('observation state unavailable or changed — nothing deleted');
  expect(receipt.deleted).toEqual([]);
});

test('missing observation state with an existing generation fails closed without writing', async () => {
  let writes = 0;
  const receipt = await runRetention({ scope: 'feed', decisions: [{ name: 'releases/0.4.1/a.zip', action: 'grace', reason: 'orphan' }] }, {
    observations: { read: async () => ({ state: undefined as unknown as ObservationState, generation: '1' }), write: async () => { writes++; } },
    remove: async () => { throw new Error('must not remove'); }, writeReceipt: async () => {},
  }, true, new Date('2026-12-08T00:00:00.000Z'), 'receipts/', 604_800_000);
  expect(receipt.refused).toBe('observation state unavailable or changed — nothing deleted');
  expect(receipt.grace).toEqual(['releases/0.4.1/a.zip']);
  expect(writes).toBe(0);
});

test('inconsistent observation state and generation fail closed without writing', async () => {
  const name = `feed/doctor-remedy/${'b'.repeat(64)}-part`;
  const plan = planPartRetention([{ name, updated: old }], new Set(['a'.repeat(64)]), cfg, NOW, 'feed/doctor-remedy/', 'manifest.json');
  const state: ObservationState = { v: 1, scope: 'doctor-remedy', orphans: { [name]: '2026-12-01T00:00:00.000Z' } };
  for (const observation of [{ state: null, generation: '1' }, { state, generation: '0' }]) {
    let writes = 0;
    const receipt = await runRetention(plan, {
      observations: { read: async () => observation, write: async () => { writes++; } },
      remove: async () => { throw new Error('must not remove'); },
      writeReceipt: async () => {},
    }, true, new Date(NOW), 'receipts/', 604_800_000);
    expect(receipt.refused).toBe('observation state unavailable or changed — nothing deleted');
    expect(receipt.grace).toEqual([name]);
    expect(receipt.deleted).toEqual([]);
    expect(writes).toBe(0);
  }
});

test('overlapping observations use compare-and-swap; a cut before writing starts no clock', async () => {
  const journal = observations();
  const part = `feed/doctor-remedy/${'b'.repeat(64)}-part`;
  const plan = planPartRetention([{ name: part, updated: old }], new Set(['a'.repeat(64)]), cfg, NOW, 'feed/doctor-remedy/', 'manifest.json');
  let reads = 0;
  let release!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  const io = { remove: async () => {}, writeReceipt: async () => {}, observations: {
    read: async (scope: string) => { const result = await journal.read(); if (++reads === 2) release(); await barrier; return result; },
    write: journal.write,
  } };
  const receipts = await Promise.all([1, 2].map(() => runRetention(plan, io, true, new Date(NOW), cfg.receiptsPrefix, cfg.orphanGraceMs)));
  expect(receipts.filter(r => r.refused === 'observation state unavailable or changed — nothing deleted')).toHaveLength(1);
  expect(receipts.flatMap(r => r.deleted)).toEqual([]);
  const broken = { ...io, observations: { read: journal.read, write: async () => { throw new Error('cut'); } } };
  const reset = planPartRetention([{ name: part, updated: old }], new Set(['b'.repeat(64)]), cfg, NOW, 'feed/doctor-remedy/', 'manifest.json');
  expect((await runRetention(reset, broken, true, new Date(NOW + 1), cfg.receiptsPrefix, cfg.orphanGraceMs)).refused).toBeTruthy();
});

test('feed collects every active manifest version and fails closed if any read fails', async () => {
  const { collectFeedReferences } = await import('./release-retention.js');
  const files: Record<string, string> = {
    'pointer.json': JSON.stringify({ v: 1, channels: { stable: { version: '0.4.6', win32: { version: '0.4.5' }, linux: { version: '0.4.4' } }, dev: { version: '0.5.0-dev.1' } } }),
    'stable/win-x64/latest.yml': 'version: 0.4.1\n',
    'stable/mac-arm64/latest-mac.yml': 'version: 0.4.2\n',
    'dev/mac-arm64/dev-mac.yml': 'version: 0.4.3\n',
  };
  const get = async (path: string) => new Response(files[path] ?? '', { status: path in files ? 200 : 404 });
  const refs = await collectFeedReferences(Object.keys(files).map(n => `feed/${n}`), 'feed/', ['stable/win-x64/latest.yml', 'stable/mac-arm64/latest-mac.yml'], get);
  expect([...refs].sort()).toEqual(['0.4.1', '0.4.2', '0.4.3', '0.4.4', '0.4.5', '0.4.6', '0.5.0-dev.1']);
  await expect(collectFeedReferences(Object.keys(files).map(n => `feed/${n}`), 'feed/', ['stable/win-x64/latest.yml'], async path => path === 'stable/win-x64/latest.yml' ? new Response('', { status: 503 }) : get(path))).rejects.toThrow();
  await expect(collectFeedReferences(['feed/pointer.json'], 'feed/', ['stable/win-x64/latest.yml'], get)).rejects.toThrow();
});

test('recent signed history protects every part, and missing history refuses retention', async () => {
  const { collectRecentPartReferences } = await import('./release-retention.js');
  const live = { sequence: 3, parts: [{ sha256: 'c'.repeat(64) }] };
  const history: Record<string, string> = {
    'history/manifest-2.json': JSON.stringify({ sequence: 2, parts: [{ sha256: 'a'.repeat(64) }, { sha256: 'b'.repeat(64) }] }),
    'history/manifest-1.json': JSON.stringify({ sequence: 1, parts: [{ sha256: 'd'.repeat(64) }] }),
  };
  const verify = (text: string) => JSON.parse(text);
  const refs = await collectRecentPartReferences(live, 2, async path => history[path] ?? null, verify);
  expect([...refs].sort()).toEqual(['a'.repeat(64), 'b'.repeat(64), 'c'.repeat(64)]);
  await expect(collectRecentPartReferences(live, 3, async () => null, verify)).rejects.toThrow();
});

for (const scope of ['feed', 'doctor-remedy'] as const) {
  test(`${scope}: invalid grace periods refuse without writing observations or deleting`, async () => {
    for (const grace of [-1, NaN, Infinity]) {
      const name = scope === 'feed' ? 'releases/0.4.1/a.zip' : `feed/doctor-remedy/${'a'.repeat(64)}-part`;
      const calls: string[] = [];
      const receipt = await runRetention({ scope, decisions: [{ name, action: 'grace', reason: 'orphan' }] }, {
        observations: {
          read: async () => { calls.push('read'); return { state: null, generation: '0' }; },
          write: async () => { calls.push('write'); },
        },
        remove: async () => { calls.push('remove'); },
        writeReceipt: async () => { calls.push('receipt'); },
      }, true, new Date('2026-12-08T00:00:00.000Z'), 'receipts/', grace);
      expect(receipt.refused).toBe('invalid orphan grace period — nothing deleted');
      expect(receipt.grace).toEqual([name]);
      expect(receipt.deleted).toEqual([]);
      expect(calls).toEqual(['receipt']);
    }
  });

  test(`${scope}: an expired orphan is not deleted when observation persistence conflicts`, async () => {
    const name = scope === 'feed' ? 'releases/0.4.1/a.zip' : `feed/doctor-remedy/${'a'.repeat(64)}-part`;
    const removed: string[] = [];
    const io = {
      observations: {
        read: async () => ({ state: { v: 1 as const, scope, orphans: { [name]: '2026-12-01T00:00:00.000Z' } }, generation: '1' }),
        write: async () => { throw new Error('generation conflict'); },
      },
      remove: async (object: string) => { removed.push(object); },
      writeReceipt: async () => undefined,
    };
    const plan = { scope, decisions: [{ name, action: 'grace' as const, reason: 'orphan awaiting observation' }] };
    const receipt = await runRetention(plan, io, true, new Date('2026-12-08T00:00:00.000Z'), 'receipts/', 604_800_000);
    expect(removed).toEqual([]);
    expect(receipt.deleted).toEqual([]);
    expect(receipt.refused).toBe('observation state unavailable or changed — nothing deleted');
  });

  test(`${scope}: refused expired objects remain visible in the receipt`, async () => {
    const name = scope === 'feed' ? 'releases/0.4.1/a.zip' : `feed/doctor-remedy/${'a'.repeat(64)}-part`;
    const io = {
      observations: {
        read: async () => ({ state: { v: 1 as const, scope, orphans: { [name]: '2026-12-01T00:00:00.000Z' } }, generation: '1' }),
        write: async () => undefined,
      },
      remove: async () => { throw new Error('must not remove'); },
      writeReceipt: async () => undefined,
    };
    const receipt = await runRetention({ scope, decisions: [{ name, action: 'grace', reason: 'orphan awaiting observation' }] }, io, true, new Date('2026-12-08T00:00:00.000Z'), 'receipts/', 604_800_000);
    expect(receipt.refused).toBe('unsafe deletion: retention and publication are not coordinated');
    expect(receipt.deleted).toEqual([]);
    expect(receipt.grace).toEqual([name]);
  });

  test(`${scope}: publication after planning cannot make a live object deletable`, async () => {
    const name = scope === 'feed' ? 'releases/0.4.1/a.zip' : `feed/doctor-remedy/${'a'.repeat(64)}-part`;
    const objects = scope === 'feed'
      ? [{ name, updated: old }, { name: 'releases/0.4.2/a.zip', updated: old }]
      : [{ name, updated: old }];
    const plan = scope === 'feed'
      ? planReleaseRetention(objects, new Set(['0.4.2']), { ...cfg, keepReleases: 1 }, NOW)
      : planPartRetention(objects, new Set(['b'.repeat(64)]), cfg, NOW, 'feed/doctor-remedy/', 'manifest.json');
    let liveReferences = scope === 'feed' ? new Set(['0.4.2']) : new Set(['b'.repeat(64)]);
    const removed: string[] = [];
    const receipt = await runRetention(plan, {
      observations: {
        read: async () => ({ state: { v: 1 as const, scope, orphans: { [name]: '2026-12-01T00:00:00.000Z' } }, generation: '1' }),
        write: async () => { liveReferences = scope === 'feed' ? new Set(['0.4.1']) : new Set(['a'.repeat(64)]); },
      },
      remove: async object => { removed.push(object); },
      writeReceipt: async () => undefined,
    }, true, new Date('2026-12-08T00:00:00.000Z'), 'receipts/', 604_800_000);
    expect(liveReferences.has(scope === 'feed' ? '0.4.1' : 'a'.repeat(64))).toBe(true);
    expect(receipt.refused).toBe('unsafe deletion: retention and publication are not coordinated');
    expect(removed).toEqual([]);
    expect(receipt.grace).toContain(name);
  });

  test(`${scope}: an object uploaded for an unpublished reference is not deleted`, async () => {
    const name = scope === 'feed' ? 'releases/0.4.1/a.zip' : `feed/doctor-remedy/${'a'.repeat(64)}-part`;
    const objects = scope === 'feed'
      ? [{ name, updated: old }, { name: 'releases/0.4.2/a.zip', updated: old }]
      : [{ name, updated: old }];
    const plan = scope === 'feed'
      ? planReleaseRetention(objects, new Set(['0.4.2']), { ...cfg, keepReleases: 1 }, NOW)
      : planPartRetention(objects, new Set(['b'.repeat(64)]), cfg, NOW, 'feed/doctor-remedy/', 'manifest.json');
    let uploaded = false;
    const removed: string[] = [];
    const receipt = await runRetention(plan, {
      observations: {
        read: async () => ({ state: { v: 1 as const, scope, orphans: { [name]: '2026-12-01T00:00:00.000Z' } }, generation: '1' }),
        // A publisher reuploads the candidate before its manifest or pointer is updated.
        write: async () => { uploaded = true; },
      },
      remove: async object => { removed.push(object); },
      writeReceipt: async () => undefined,
    }, true, new Date('2026-12-08T00:00:00.000Z'), 'receipts/', 604_800_000);
    expect(uploaded).toBe(true);
    expect(receipt.refused).toBe('unsafe deletion: retention and publication are not coordinated');
    expect(removed).toEqual([]);
    expect(receipt.grace).toContain(name);
  });

  test(`${scope}: expiry boundary is reported in dry run but apply refuses uncoordinated deletion`, async () => {
    const name = scope === 'feed' ? 'releases/0.4.1/a.zip' : `feed/doctor-remedy/${'a'.repeat(64)}-part`;
    const removed: string[] = [];
    const io = {
      observations: {
        read: async () => ({ state: { v: 1 as const, scope, orphans: { [name]: '2026-12-01T00:00:00.000Z' } }, generation: '1' }),
        write: async () => undefined,
      },
      remove: async (object: string) => { removed.push(object); },
      writeReceipt: async () => undefined,
    };
    const plan = { scope, decisions: [{ name, action: 'grace' as const, reason: 'orphan awaiting observation' }] };
    const before = await runRetention(plan, io, false, new Date('2026-12-07T23:59:59.999Z'), 'receipts/', 604_800_000);
    expect(before.grace).toEqual([name]);
    expect(before.deleted).toEqual([]);
    const boundary = await runRetention(plan, io, false, new Date('2026-12-08T00:00:00.000Z'), 'receipts/', 604_800_000);
    expect(boundary.deleted).toEqual([name]);
    const applied = await runRetention(plan, io, true, new Date('2026-12-08T00:00:00.000Z'), 'receipts/', 604_800_000);
    expect(applied.refused).toBe('unsafe deletion: retention and publication are not coordinated');
    expect(applied.grace).toEqual([name]);
    expect(applied.deleted).toEqual([]);
    expect(removed).toEqual([]);
  });

  test(`${scope}: apply deletes an unreferenced object at the expiry boundary`, async () => {
    const name = scope === 'feed' ? 'releases/0.4.1/a.zip' : `feed/doctor-remedy/${'a'.repeat(64)}-part`;
    const removed: string[] = [];
    const io = {
      observations: {
        read: async () => ({ state: { v: 1 as const, scope, orphans: { [name]: '2026-12-01T00:00:00.000Z' } }, generation: '1' }),
        write: async () => undefined,
      },
      coordination: createScopeCoordination(leaseStore(), { isReferenced: async () => false }),
      remove: async (object: string) => { removed.push(object); },
      writeReceipt: async () => undefined,
    };
    const plan = { scope, decisions: [{ name, action: 'grace' as const, reason: 'orphan awaiting observation' }] };
    const receipt = await runRetention(plan, io, true, new Date('2026-12-08T00:00:00.000Z'), 'receipts/', 604_800_000);
    expect(receipt.refused).toBeUndefined();
    expect(removed).toEqual([name]);
    expect(receipt.deleted).toEqual([name]);
  });

  test(`${scope}: active publisher lease blocks retention deletion; expired lease recovers`, async () => {
    const name = scope === 'feed' ? 'releases/0.4.1/a.zip' : `feed/doctor-remedy/${'a'.repeat(64)}-part`;
    const store = leaseStore();
    const publisher = createScopeCoordination(store, { ttlMs: 60_000, holder: 'pub-1' });
    const retentionCoord = createScopeCoordination(store, { ttlMs: 60_000, holder: 'ret-1', isReferenced: async () => false });
    const at = new Date('2026-12-08T00:00:00.000Z');
    await publisher.acquire(scope, 'publish', at);
    const removed: string[] = [];
    const io = {
      observations: {
        read: async () => ({ state: { v: 1 as const, scope, orphans: { [name]: '2026-12-01T00:00:00.000Z' } }, generation: '1' }),
        write: async () => undefined,
      },
      coordination: retentionCoord,
      remove: async (object: string) => { removed.push(object); },
      writeReceipt: async () => undefined,
    };
    const plan = { scope, decisions: [{ name, action: 'grace' as const, reason: 'orphan awaiting observation' }] };
    const blocked = await runRetention(plan, io, true, at, 'receipts/', 604_800_000);
    expect(blocked.refused).toBe('unsafe deletion: retention and publication are not coordinated');
    expect(removed).toEqual([]);
    expect(blocked.grace).toEqual([name]);

    const recovered = await runRetention(plan, io, true, new Date(at.getTime() + 60_000), 'receipts/', 604_800_000);
    expect(recovered.refused).toBeUndefined();
    expect(removed).toEqual([name]);
    expect(recovered.deleted).toEqual([name]);
  });

  test(`${scope}: candidate referenced during coordination is not deleted, and remove failure is recorded in failed`, async () => {
    const name = scope === 'feed' ? 'releases/0.4.1/a.zip' : `feed/doctor-remedy/${'a'.repeat(64)}-part`;
    const removed: string[] = [];
    const plan = { scope, decisions: [{ name, action: 'grace' as const, reason: 'orphan awaiting observation' }] };
    const baseObs = {
      read: async () => ({ state: { v: 1 as const, scope, orphans: { [name]: '2026-12-01T00:00:00.000Z' } }, generation: '1' }),
      write: async () => undefined,
    };
    const reReferenced = await runRetention(plan, {
      observations: baseObs,
      coordination: createScopeCoordination(leaseStore(), { isReferenced: async () => true }),
      remove: async (object: string) => { removed.push(object); },
      writeReceipt: async () => undefined,
    }, true, new Date('2026-12-08T00:00:00.000Z'), 'receipts/', 604_800_000);
    expect(reReferenced.refused).toBe('unsafe deletion: candidate became referenced during coordination');
    expect(removed).toEqual([]);
    expect(reReferenced.grace).toEqual([name]);

    const failedRemove = await runRetention(plan, {
      observations: baseObs,
      coordination: createScopeCoordination(leaseStore(), { isReferenced: async () => false }),
      remove: async () => { throw new Error('gcs 503'); },
      writeReceipt: async () => undefined,
    }, true, new Date('2026-12-08T00:00:00.000Z'), 'receipts/', 604_800_000);
    expect(failedRemove.deleted).toEqual([]);
    expect(failedRemove.failed).toEqual([name]);
  });
}

test('gcsLeaseStore discovers a missing lease without listing a nonexistent object', async () => {
  const calls: string[][] = [];
  const store = gcsLeaseStore('gs://bucket', 'feed/receipts/', (args) => {
    calls.push(args);
    if (args[1] === 'ls' && args.includes('--recursive') && args.at(-1) === 'gs://bucket') return '[]';
    throw new Error('No URLs matched');
  });
  expect(await store.read('feed')).toEqual({ lease: null, generation: '0' });
  expect(calls).toEqual([['storage', 'ls', '--recursive', '--json', 'gs://bucket']]);
});

test('gcsLeaseStore refuses unreadable and malformed bucket listings', async () => {
  const unavailable = gcsLeaseStore('gs://bucket', 'receipts/', () => { throw new Error('timeout'); });
  const malformed = gcsLeaseStore('gs://bucket', 'receipts/', () => '{}');
  await expect(unavailable.read('feed')).rejects.toThrow('timeout');
  await expect(malformed.read('feed')).rejects.toThrow('invalid coordination lease listing');
});

test('gcsLeaseStore reads, writes with generation match, and removes by generation', async () => {
  const objects = new Map<string, { body: string; generation: number }>();
  let seq = 0;
  const store = gcsLeaseStore('gs://bucket/', 'feed/retention-receipts/', (args, input) => {
    const sub = args[1];
    if (sub === 'ls') {
      if (args.includes('--recursive')) return JSON.stringify([...objects].map(([name, entry]) => ({ metadata: { name, generation: String(entry.generation) } })));
      const name = args[3]!.replace('gs://bucket/', '');
      const entry = objects.get(name);
      return JSON.stringify(entry ? [{ metadata: { name, generation: String(entry.generation) } }] : []);
    }
    if (sub === 'cat') {
      const [path, gen] = args[2]!.replace('gs://bucket/', '').split('#');
      const entry = objects.get(path!);
      if (!entry || String(entry.generation) !== gen) throw new Error('generation mismatch');
      return entry.body;
    }
    if (sub === 'cp') {
      const name = args[3]!.replace('gs://bucket/', '');
      const expected = args.find(a => a.startsWith('--if-generation-match='))?.split('=')[1];
      const current = objects.get(name)?.generation ?? 0;
      if (expected !== String(current)) throw new Error('precondition failed');
      objects.set(name, { body: input ?? '', generation: ++seq });
      return '';
    }
    if (sub === 'rm') {
      const name = args[2]!.replace('gs://bucket/', '');
      const expected = args.find(a => a.startsWith('--if-generation-match='))?.split('=')[1];
      const current = objects.get(name)?.generation ?? 0;
      if (expected !== String(current)) throw new Error('precondition failed');
      objects.delete(name);
      return '';
    }
    throw new Error(`unexpected gcloud ${args.join(' ')}`);
  });
  const coord = createScopeCoordination(store, { holder: 'h1', ttlMs: 60_000 });
  const handle = await coord.acquire('feed', 'retention', new Date('2026-12-08T00:00:00.000Z'));
  expect(await coord.verify('feed', handle, new Date('2026-12-08T00:00:30.000Z'))).toBe(true);
  await coord.release('feed', handle);
  expect(await store.read('feed')).toEqual({ lease: null, generation: '0' });
});
