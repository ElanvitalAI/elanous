import { expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cellBody, failures, recordFleetOutcome, submitFailure, sweepFailures } from './index.js';

test('a ledger-blocked decided failure receives the first goal in the next sweep', async () => {
  const root = mkdtempSync(join(tmpdir(), 'decided-sweep-'));
  try {
    const now = Date.parse('2026-12-23T03:15:00Z');
    const blocked = await submitFailure('Old repair needs a fleet hand', { kind: 'loop', ref: 'old', by: 'TEST' }, root, now - 60_000);
    appendFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({ ...blocked, status: 'routed', routed: now - 60_000,
      verdict: 'STRUCTURAL', priority: 'P0', owner: 'RECOVERY', error: 'conductor holds the ledger' }) + '\n');
    writeFileSync(join(root, 'failure-inbox-sweep.json'), JSON.stringify({ cursor: { [blocked.id]: { touched: now + 100000 } } }));
    for (let i = 0; i < 24; i++) await submitFailure('New unrelated failure ' + i, { kind: 'loop', ref: 'new-' + i, by: 'TEST' }, root, now + i);
    const registered: string[] = [];
    await sweepFailures(root, now + 1000, { brain: async () => 'P0 surgery STRUCTURAL', register(_version, cell) { registered.push(cell.id); } });
    expect(registered[0]).toBe('FU-RECOVERY-' + blocked.id);
    expect(failures(root).find(r => r.id === blocked.id)?.goalId).toBe('FU-RECOVERY-' + blocked.id);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('a mass failure case names a landing PR, a newer-build-only installation, or no suspect, and stays open on timeout', async () => {
  const root = mkdtempSync(join(tmpdir(), 'suspect-sweep-'));
  try {
    const firstAt = Date.parse('2026-12-27T10:00:00Z');
    const now = Date.parse('2026-12-27T12:00:00Z');
    for (let i = 0; i < 200; i++) {
      recordFleetOutcome('alpha_token_crash on host', {
        kind: 'other', ref: 'fleet:outcome', by: 'fleet-conductor', signature: 'fleet:alpha',
        observedAt: firstAt, fleetTotal: 400, fleetServer: 'srv-1',
      }, root, now, `alpha-${i}`);
    }
    await sweepFailures(root, now, {
      landings: () => [
        { pr: 70001, at: firstAt - 2 * 3600_000, addedLines: ['throw new Error("alpha_token_crash on host")'] },
        { pr: 70002, at: firstAt + 30 * 60_000, addedLines: ['throw new Error("alpha_token_crash on host")'] },
      ],
    });
    const r1 = failures(root)[0]!;
    expect(r1.suspect).toBe('PR #70001');
    expect(cellBody(r1)).toContain('Suspect: PR #70001');

    // Repeated sweep does not overwrite or re-search
    await sweepFailures(root, now + 1000, { landings: () => { throw Error('should not re-search'); } });
    expect(failures(root)[0]?.suspect).toBe('PR #70001');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('a mass case seen only on newer-build servers names that build, and timeout leaves it open and whole', async () => {
  const root = mkdtempSync(join(tmpdir(), 'suspect-build-'));
  try {
    const now = Date.parse('2026-12-27T12:00:00Z');
    for (let i = 0; i < 200; i++) {
      recordFleetOutcome('beta_only_new_build', {
        kind: 'other', ref: 'fleet:outcome', by: 'fleet-conductor', signature: 'fleet:beta',
        observedAt: now - 3600_000, fleetTotal: 400, fleetServer: 'srv-new', fleetBuild: 'b2',
      }, root, now, `beta-${i}`);
    }
    await sweepFailures(root, now, {
      serverBuilds: () => [
        { server: 'srv-old', build: 'b1', order: 1 },
        { server: 'srv-new', build: 'b2', order: 2 },
      ],
    });
    expect(failures(root)[0]?.suspect).toBe('build b2');

    const rootTimeout = mkdtempSync(join(tmpdir(), 'suspect-timeout-'));
    try {
      for (let i = 0; i < 200; i++) {
        recordFleetOutcome('gamma_timeout', {
          kind: 'other', ref: 'fleet:outcome', by: 'fleet-conductor', signature: 'fleet:gamma',
          observedAt: now - 3600_000, fleetTotal: 400, fleetServer: 'srv-1',
        }, rootTimeout, now, `gamma-${i}`);
      }
      await sweepFailures(rootTimeout, now, {
        landings: () => new Promise(() => {}),
        suspectTimeoutMs: 20,
      });
      const row = failures(rootTimeout)[0]!;
      expect(row.closed).toBeUndefined();
      expect(row.suspect).toBeUndefined();
      expect(row.count).toBe(200);
      expect(row.mass).toBe('count');
    } finally { rmSync(rootTimeout, { recursive: true, force: true }); }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);
