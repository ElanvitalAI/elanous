import { expect, test } from 'bun:test';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cancel, fileDeskStore, submit } from './index.js';
import { jobKindsPath, loadJobKinds } from './live.js';
import { observeJobQueue } from './queue-observation.js';
import { loadIncidentPolicy, readIncidents } from '../incident/index.js';

test('queue rate uses a minimum sample, strict threshold and reports malformed input as unknown', () => {
  const root = mkdtempSync(join(tmpdir(), 'queue-observe-'));
  try {
    const desk = join(root, 'gate-desk');
    let now = Date.now();
    const store = fileDeskStore(desk, () => now);
    const kinds = loadJobKinds(), policyText = readFileSync(jobKindsPath(), 'utf8');
    for (let n = 0; n < 10; n++) {
      const job = submit(store, kinds, { kind: 'land-facts', by: 'TRAIN', params: { pr: String(n), head: 'h', fp: 'f' } }, now++).job;
      if (n < 5) cancel(store, job.key, now++, undefined, { by: 'gate-desk' });
    }
    const read = () => JSON.parse(readFileSync(join(desk, 'queue-observation.json'), 'utf8'));
    observeJobQueue(root, desk, policyText, now);
    expect(read().rates['land-facts'].rate).toBe(0.5);
    const policy = loadIncidentPolicy().policy!;
    expect(readIncidents({ stateRoot: root, policy }).filter(i => i.key.startsWith('job-queue-cancel:'))).toHaveLength(0);
    appendFileSync(join(desk, 'events.jsonl'), '{broken\n');
    observeJobQueue(root, desk, policyText, now);
    expect(read().status).toBe('unknown');
    expect(read().rates).toBeUndefined();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the queue rate reads the end of the ledger: rows from days ago neither cost anything nor hide the answer', () => {
  const root = mkdtempSync(join(tmpdir(), 'queue-observe-'));
  try {
    const desk = join(root, 'gate-desk'), now = Date.parse('2026-12-25T10:00:00Z');
    const row = (min: number, o: object): string => JSON.stringify({ at: new Date(now + min * 60_000).toISOString(), ...o }) + '\n';
    mkdirSync(join(desk, 'jobs'), { recursive: true });
    // days ago: a torn row, a cancellation without its attempt, and 3 MB of other rows
    writeFileSync(join(desk, 'events.jsonl'), '{torn\n' + row(-5000, { ev: 'cancelled', key: 'old' })
      + Array.from({ length: 30_000 }, (_, i) => row(-4000 + i / 10, { ev: 'placement', key: `p${i}`, pad: 'x'.repeat(40) })).join('')
      + Array.from({ length: 12 }, (_, i) => row(-30, { ev: 'submitted', key: `j${i}`, kind: 'land-facts', by: 'TRAIN' })).join('')
      + Array.from({ length: 3 }, (_, i) => row(-20, { ev: 'cancelled', key: `j${i}`, attempt: 1 })).join('')
      + row(-10, { ev: 'cancelled', key: 'sent-long-before', attempt: 1 }));
    writeFileSync(join(desk, 'capacity.jsonl'), '');
    observeJobQueue(root, desk, readFileSync(jobKindsPath(), 'utf8'), now);
    const seen = JSON.parse(readFileSync(join(desk, 'queue-observation.json'), 'utf8'));
    expect(seen.status).toBe('measured');
    expect(seen.rates['land-facts']).toEqual({ samples: 12, cancelled: 3, rate: 0.25, requesters: ['TRAIN'] });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the count of jobs takes the list the desk already holds, and a list that left a job out is unknown', () => {
  const root = mkdtempSync(join(tmpdir(), 'queue-observe-'));
  try {
    const desk = join(root, 'gate-desk'), now = Date.now(), store = fileDeskStore(desk, () => now), kinds = loadJobKinds();
    for (const pr of ['1', '2']) submit(store, kinds, { kind: 'land-facts', by: 'TRAIN', params: { pr, head: 'h', fp: 'f' } }, now);
    const see = (listed?: () => ReturnType<typeof store.list>) => {
      observeJobQueue(root, desk, readFileSync(jobKindsPath(), 'utf8'), now, listed);
      const { status, distribution } = JSON.parse(readFileSync(join(desk, 'queue-observation.json'), 'utf8'));
      return { status, distribution };
    };
    const read = see();
    expect(read).toMatchObject({ status: 'measured', distribution: { by: { TRAIN: 2 } } });
    expect(see(() => store.list())).toEqual(read);
    writeFileSync(join(desk, 'jobs', 'torn.json'), '{torn');
    expect([see().status, see(() => store.list()).status]).toEqual(['unknown', 'unknown']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
