// DESK-OPEN-INDEX (12-22 11:0x: 11,877 job files, 359–489 ms per full read, one full read per superseding submit).
import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cancel, fileDeskStore, submit, type Job } from './index.js';
import { loadJobKinds } from './live.js';
import { judgeEvidenceDemand } from '../stage-slots/judge-evidence.js';
import { finisherDesk } from '../../land-graph/finisher-desk.js';
import { deskPregateWaiting } from '../bottleneck-doctor/live.js';
import { landDesk } from '../../land-graph/land-desk.js';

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

    raw({ ...old('older-build', 'running'), host: 'sim-host' }); // written beside the index: seen at once, and still seen after a full list
    expect(open()).toContain('older-build');
    store.list();
    expect(open()).toContain('older-build');
    raw(old('older-build', 'done')); // finished without clearing its mark
    expect(open()).not.toContain('older-build');

    cancel(store, second.key, now);
    store.remove('before-index');
    expect(open()).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// 12-23: every tick of six organs parsed all 9,700 job files to find the 500 open ones.
test('readers that want the open jobs only never ask for the finished ones', () => {
  const root = mkdtempSync(join(tmpdir(), 'desk-open-'));
  try {
    expect(fileDeskStore(join(root, 'none')).open()).toEqual([]);
    expect(existsSync(join(root, 'none'))).toBe(false);
    const desk = join(root, 'gate-desk'), base = fileDeskStore(desk);
    const job = (key: string, status: Job['status'], kind: string): Job => ({ ...old(key, status), kind, params: { cell: key, pr: '7', head: 'a'.repeat(40) } });
    base.write(job('waiting', 'queued', 'e4-evidence'));
    base.write(job('gate', 'queued', 'pregate-light'));
    expect(base.open().map(j => j.key).sort()).toEqual(['gate', 'waiting']);
    // Traps: finished long ago as far as the index knows, but their files say «queued». Whoever reads every file counts them.
    for (const [key, kind] of [['trap-e4', 'e4-evidence'], ['trap-gate', 'pregate-light']] as const) {
      const file = join(desk, 'jobs', key + '.json');
      writeFileSync(file, JSON.stringify(job(key, 'queued', kind)));
      utimesSync(file, new Date(at), new Date(at));
    }
    expect(judgeEvidenceDemand(root, now + 60_000)).toMatchObject({ queuedJobs: 1, busyJobs: 0 });
    expect(deskPregateWaiting(root)).toBe(1);
    const store = { ...base, list: () => { throw Error('full list'); } };
    expect(finisherDesk(store, kinds, () => now, root).open()).toEqual([]);
    expect(landDesk(store, kinds, () => now).open()).toEqual([]);
    expect(base.list().filter(j => j.key.startsWith('trap')).length).toBe(2); // the traps are real: a full read does find them

    // Head moves also reserve completed answers until they are acknowledged (#55577).
    const finished: Job = { ...job('finished-move', 'done', 'offload-run'), by: 'land-graph-head-move', params: { candidates: '[{"pr":{"number":42},"kind":"refresh"}]' } };
    base.write(finished);
    const finisher = finisherDesk(base, kinds, () => now, root);
    expect(finisher.headMoves!()).toEqual([42]);
    expect(finisher.collectHeadMoves!().map(j => j.key)).toEqual(['finished-move']);
    finisher.ackHeadMove!(finished);
    expect(finisher.headMoves!()).toEqual([]);
    expect(finisher.collectHeadMoves!()).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
