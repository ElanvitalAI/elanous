// DESK-OPEN-INDEX (12-22 11:0x: 11,877 job files, 359–489 ms per full read, one full read per superseding submit).
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cancel, fileDeskStore, submit, type Job } from './index.js';
import { loadJobKinds } from './live.js';

const at = '2026-12-22T00:00:00.000Z', now = Date.parse(at);
const kinds = loadJobKinds();
const ask = (main: string) => ({ kind: 'cheap-check', by: 'land-train', params: { pr: '7', head: 'a'.repeat(40), main: main.repeat(40), protocol: 'sim' } });
const old = (key: string, status: Job['status']): Job => ({ schema: 1, key, kind: 'cheap-check', by: 'land-train', params: { pr: key }, status, attempt: 1, submittedAt: at, queuedAt: at, updatedAt: at });

test('a submit supersedes through the open index without reading finished jobs, and a full list repairs a missing mark', () => {
  const root = mkdtempSync(join(tmpdir(), 'desk-open-'));
  try {
    const jobs = join(root, 'jobs'); mkdirSync(jobs, { recursive: true });
    const raw = (j: Job) => writeFileSync(join(jobs, `${j.key}.json`), JSON.stringify(j)); // = an older build: no mark
    for (let i = 0; i < 50; i++) raw(old(`finished-${i}`, 'done'));
    raw(old('before-index', 'queued'));
    const base = fileDeskStore(root);
    let full = 0;
    const store = { ...base, list: (prefix?: string) => { full++; return base.list(prefix); } };
    const open = () => store.open().map(j => j.key).sort();

    expect(open()).toEqual(['before-index']); // the first read seeds the index from the ledger
    const first = submit(store, kinds, ask('b'), now).job;
    const second = submit(store, kinds, ask('c'), now).job;
    expect(store.read(first.key)).toMatchObject({ status: 'cancelled', cancellation: { why: 'superseded' } });
    expect(open()).toEqual(['before-index', second.key].sort());
    expect(full).toBe(0);
    expect(readdirSync(join(root, 'open')).sort()).toEqual(['.ready', 'before-index', second.key].sort());

    raw(old('older-build', 'running'));
    expect(open()).not.toContain('older-build');
    store.list();
    expect(open()).toContain('older-build');
    raw(old('older-build', 'done')); // finished without clearing its mark
    expect(open()).not.toContain('older-build');

    cancel(store, second.key, now);
    store.remove('before-index');
    expect(open()).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
