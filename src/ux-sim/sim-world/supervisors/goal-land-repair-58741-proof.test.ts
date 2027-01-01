import { expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { proveRehearsal, proveRehearsalEdge } from './GOAL-RTCU-AZURE-X64-REHEARSAL-LANE-PROOF.js';

test('PR #58741 rehearsal proof retains exclusion after a failed round', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-58741-main-'));
  try {
    const result = await proveRehearsal(root);
    expect(result).toEqual({ runs: 3, overlap: 0, competing: 'blocked', failure: 'retained-lock' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 240_000);

test('PR #58741 rehearsal edge proof runs the real failover and queue paths', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-58741-'));
  try {
    const result = await proveRehearsalEdge(root);
    expect(result).toEqual({ failoverHost: 'azure-x64', queuedRuns: 2, qStarts: 6, qOverlap: 0 });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 240_000);

test('PR #58741 failover proof persists all three selected-host receipts', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-58741-receipts-'));
  try {
    await proveRehearsalEdge(root);
    const laneDir = join(root, 'failover', 'rtcu-rehearsal');
    const run = readdirSync(laneDir).find(name => name.startsWith('run-'));
    expect(run).toBeDefined();
    const lane = JSON.parse(readFileSync(join(laneDir, run!, 'lane.json'), 'utf8')) as {
      rounds?: { receipt?: { host?: string } }[];
    };
    expect(lane.rounds).toHaveLength(3);
    expect(lane.rounds?.every(round => round.receipt?.host)).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 240_000);
