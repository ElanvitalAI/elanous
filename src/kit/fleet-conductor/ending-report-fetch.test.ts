import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSpotCheckpointPolicy } from '../../worker/spot-checkpoint.js';
import { publishRunReport, type RunReport } from '../../worker/run-report-outbox.js';
import { liveFetchCheckpoints } from './spot-checkpoint-hq.js';

test('a checkpoint pull without reports preserves the existing return shape', () => {
  const root = mkdtempSync(join(tmpdir(), 'report-empty-'));
  try {
    const repo = join(root, 'repo');
    execFileSync('git', ['init', '-q', repo]);
    const pulled = liveFetchCheckpoints('server', { policy: loadSpotCheckpointPolicy('graphs/policies/spot-checkpoint.yaml'), storeAbs: join(root, 'store'), objectsFromAbs: repo, remoteRepo: repo, url: () => repo });
    expect(pulled).toEqual({ ok: true, refs: [] });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a checkpoint pull reads immutable report refs even without work refs', () => {
  const root = mkdtempSync(join(tmpdir(), 'report-fetch-'));
  try {
    const repo = join(root, 'repo');
    execFileSync('git', ['init', '-q', repo]);
    const row: RunReport = { version: 1, eventId: '9be5fe27-2897-40cc-82a4-eb240bb974bc', endingId: 'b/g#1', source: 'run', phase: 'end', status: 'done', at: '2026-12-27T00:00:00Z' };
    publishRunReport(repo, row);
    const pulled = liveFetchCheckpoints('server', { policy: loadSpotCheckpointPolicy('graphs/policies/spot-checkpoint.yaml'), storeAbs: join(root, 'store'), objectsFromAbs: repo, remoteRepo: repo, url: () => repo });
    expect(pulled.ok).toBe(true);
    if (pulled.ok) { expect(pulled.refs).toEqual([]); expect(pulled.reports).toEqual([row]); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
