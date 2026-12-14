import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadIncidentPolicy, raise, readIncidents, resolve } from './index.js';
import { runSimWorlds } from '../../ux-sim/sim-world/kernel.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

test('readIncidents merges unresolved incidents from rotated ledger (incident.jsonl.1) with current file', () => {
  const root = mkdtempSync(join(process.cwd(), '.incident-rotation-')); roots.push(root);
  const policy = loadIncidentPolicy().policy!;
  const io = { stateRoot: root, policy };
  expect(raise(io, { key: 'rotation-open', owner: 'TC', by: 'OP', detail: 'open' }, new Date('2026-01-01T00:00:00Z')).outcome).toBe('opened');
  const file = join(root, 'cases', `${policy.domain}.jsonl`);
  renameSync(file, `${file}.1`);
  writeFileSync(file, '');
  expect(readIncidents(io).map(i => i.key)).toEqual(['rotation-open']);
});

test('current-only ledger is unchanged with no backup', () => {
  const root = mkdtempSync(join(process.cwd(), '.incident-rotation-')); roots.push(root);
  const policy = loadIncidentPolicy().policy!;
  const io = { stateRoot: root, policy };
  raise(io, { key: 'current', owner: 'TC', by: 'OP', detail: 'current' }, new Date('2026-01-01T00:00:00Z'));
  expect(readIncidents(io).map(i => [i.key, i.state, i.owner, i.detectedAt, i.meta.count])).toEqual([
    ['current', 'detected', 'TC', '2026-01-01T00:00:00.000Z', 1],
  ]);
});

test('current rows override rotated rows and rotated incidents remain actionable', () => {
  const root = mkdtempSync(join(process.cwd(), '.incident-rotation-')); roots.push(root);
  const policy = loadIncidentPolicy().policy!;
  const io = { stateRoot: root, policy };
  const now = new Date('2026-01-01T00:00:00Z');
  raise(io, { key: 'open', owner: 'TC', by: 'OP', detail: 'open' }, now);
  raise(io, { key: 'closed', owner: 'TC', by: 'OP', detail: 'closed' }, now);
  const file = join(root, 'cases', `${policy.domain}.jsonl`);
  renameSync(file, file + policy.ledgerBackupSuffixes![0]);
  expect(resolve(io, 'closed', { by: 'TC', why: 'fixed' }, now)?.state).toBe('resolved');
  expect(raise(io, { key: 'open', owner: 'TC', by: 'OP', detail: 'again' }, now).incident?.meta.count).toBe(2);
  expect(readIncidents(io).map(i => [i.key, i.state, i.meta.count])).toEqual([['open', 'detected', 2], ['closed', 'resolved', 1]]);
});

for (const seed of [1, 2, 3]) {
  test(`guardian rotation scene passes both engines seed ${seed}`, async () => {
    const root = mkdtempSync(join(process.cwd(), '.incident-sim-')); roots.push(root);
    const result = await runSimWorlds({ worldId: 'guardian', seed, engine: 'both', only: 'INCIDENT-ROTATION-DROPS-OPEN', stateRoot: root, runId: `incident-rotation-${seed}`, expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.scenario, row.verdict, row.observedReason])).toEqual([
      ['legacy', 'INCIDENT-ROTATION-DROPS-OPEN', 'pass', null],
      ['graph', 'INCIDENT-ROTATION-DROPS-OPEN', 'pass', null],
    ]);
  });
}

test('newer duplicate snapshot wins and missing current file still recovers backup', () => {
  const root = mkdtempSync(join(process.cwd(), '.incident-rotation-')); roots.push(root);
  const policy = loadIncidentPolicy().policy!;
  const io = { stateRoot: root, policy };
  const now = new Date('2026-01-01T00:00:00Z');
  raise(io, { key: 'same', owner: 'TC', by: 'OP', detail: 'old' }, now);
  const file = join(root, 'cases', `${policy.domain}.jsonl`);
  const row = JSON.parse(readFileSync(file, 'utf8'));
  renameSync(file, file + policy.ledgerBackupSuffixes![0]);
  expect(readIncidents(io)[0]?.meta.detail).toBe('old');
  writeFileSync(file, JSON.stringify({ ...row, meta: { ...row.meta, detail: 'new', count: 4 } }) + '\n');
  expect(readIncidents(io).map(i => [i.key, i.meta.detail, i.meta.count])).toEqual([['same', 'new', 4]]);
});

test('reads the beginning of large backups and folds older backups before newer ones', () => {
  const root = mkdtempSync(join(process.cwd(), '.incident-rotation-')); roots.push(root);
  const policy = loadIncidentPolicy().policy!;
  const io = { stateRoot: root, policy };
  const now = new Date('2026-01-01T00:00:00Z');
  raise(io, { key: 'long-lived', owner: 'TC', by: 'OP', detail: 'original' }, now);
  const file = join(root, 'cases', `${policy.domain}.jsonl`);
  const row = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file + policy.ledgerBackupSuffixes![1], JSON.stringify(row) + '\n' + `${JSON.stringify({ kind: 'irrelevant', padding: 'x'.repeat(512) })}\n`.repeat(5000));
  writeFileSync(file + policy.ledgerBackupSuffixes![0], JSON.stringify({ ...row, meta: { ...row.meta, detail: 'newer' } }) + '\n');
  writeFileSync(file, '');
  expect(readIncidents(io).map(i => [i.key, i.meta.detail])).toEqual([['long-lived', 'newer']]);
  writeFileSync(file + policy.ledgerBackupSuffixes![0], '');
  expect(readIncidents(io).map(i => [i.key, i.meta.detail])).toEqual([['long-lived', 'original']]);
});
