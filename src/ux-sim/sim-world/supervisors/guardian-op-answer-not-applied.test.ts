import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { proposalKey, repeatOf } from '../../../resource-ledger/host-proposals.js';
import type { WorldHostProposalEvent } from '../../../resource-ledger/world-ledger-events.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const SHARD_EXPECT = join(REPO, 'src/ux-sim/worlds/expect/supervisors/guardian-op-answer-not-applied.json');

describe('SIM-WORLD shard: supervisors/guardian-op-answer-not-applied', () => {
  test('seed 1 passes on legacy and graph engines', async () => {
    const runDir = mkdtempSync(join(tmpdir(), 'sim-guardian-proposals-s1-'));
    try {
      const out = await runSimWorldPackInProcess({
        world: 'supervisors', packRoot: PACK_ROOT, only: 'GUARDIAN-OP-ANSWER-NOT-APPLIED', seed: 1, engine: 'both',
        expectFile: SHARD_EXPECT, expectBaseFile: null, runDir,
      });
      expect(out.rows.map((r) => `${r.engine}:${r.actual}:${r.verdict}`)).toEqual(['legacy:pass:pass', 'graph:pass:pass']);
    } finally { rmSync(runDir, { recursive: true, force: true }); }
  });
});

describe('repeatOf (the write door fold)', () => {
  const row = (at: string, why = 'h is not in the registry — add it first'): WorldHostProposalEvent =>
    ({ event: 'world-host-proposal', at, by: 'GUARDIAN', host: 'h', op: 'set', change: { health: 'down' }, reason: 'r', result: 'refused', why });
  test('an equal row inside the window folds · outside it or with another why does not', () => {
    const events = [row('2026-12-11T01:00:00.000Z')];
    expect(repeatOf(events, row('2026-12-11T01:30:00.000Z'), 60)?.at).toBe('2026-12-11T01:00:00.000Z');
    expect(repeatOf(events, row('2026-12-11T02:30:00.000Z'), 60)).toBeNull();
    expect(repeatOf(events, row('2026-12-11T01:30:00.000Z', 'other'), 60)).toBeNull();
    expect(repeatOf(events, row('2026-12-11T01:30:00.000Z'), 0)).toBeNull();
  });
  test('a proposed row the guardian already answered is not a repeat (a re-proposal is a new request)', () => {
    const p = { ...row('2026-12-11T01:00:00.000Z', 'OP is not a registry writer'), by: 'OP', result: 'proposed' as const };
    const answer = { event: 'world-host-cognition', at: '2026-12-11T01:05:00.000Z', changeKey: proposalKey(p) };
    expect(repeatOf([p], { ...p, at: '2026-12-11T01:30:00.000Z' }, 60)?.at).toBe('2026-12-11T01:00:00.000Z');
    expect(repeatOf([p, answer], { ...p, at: '2026-12-11T01:30:00.000Z' }, 60)).toBeNull();
  });
});
