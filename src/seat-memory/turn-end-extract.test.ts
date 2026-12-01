import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findSeatMemory, listSeatMemories } from './seat-memory.js';
import { runTurnEndMemoryExtract, type TurnEndMemoryCandidate } from './turn-end-extract.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

function syntheticToken(): string {
  return ['ghp', '1234567890abcdef1234567890abcdef1234'].join('_');
}

describe('MEMORY-TURN-END-EXTRACT', () => {
  test('respects opt-in flag (disabled performs 0 writes)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'turn-end-optin-'));
    temps.push(dir);
    const out = runTurnEndMemoryExtract({
      enabled: false,
      seat: 'OP',
      dir,
      candidates: [
        {
          name: 'durable-lesson',
          description: 'always annotate numeric bounds',
          body: 'Annotate numeric bounds with policy file source.',
          sourceEventId: 'turn:101',
        },
      ],
    });
    expect(out.enabled).toBe(false);
    expect(out.added).toBe(0);
    expect(out.noop).toBe(1);
    expect(listSeatMemories(dir).length).toBe(0);
  });

  test('routes candidates through ADD / UPDATE / DELETE / NOOP while excluding sourceless, ephemeral, and secret entries', () => {
    const dir = mkdtempSync(join(tmpdir(), 'turn-end-extract-'));
    temps.push(dir);
    const now = new Date('2026-12-01T12:00:00.000Z');

    const batch: TurnEndMemoryCandidate[] = [
      // 1) Valid sourced durable lesson -> ADD
      {
        name: 'standalone-sim-shard',
        description: 'Use standalone SIM-WORLD shards',
        body: 'Always place new SIM-WORLD scenarios in standalone shard YAML and JSON files to avoid merge conflicts.',
        sourceEventId: 'turn:201',
        kind: '확인된 방법',
        scope: 'seat',
      },
      // 2) Sourceless candidate -> NOOP
      {
        name: 'unverified-hunch',
        description: 'Unsourced claim',
        body: 'Maybe skip tests next time.',
      },
      // 3) Ephemeral one-shot status -> NOOP
      {
        name: 'ephemeral-status',
        description: 'Currently waiting for pregate',
        body: 'PR is currently running and waiting for pregate right now.',
        sourceEventId: 'turn:202',
      },
      // 4) Secret-bearing candidate -> NOOP
      {
        name: 'leaked-cred',
        description: 'API token note',
        body: `Use token ${syntheticToken()} for requests`,
        sourceEventId: 'turn:203',
      },
    ];

    const r1 = runTurnEndMemoryExtract({ enabled: true, seat: 'OP', dir, candidates: batch, now });
    expect(r1.added).toBe(1);
    expect(r1.noop).toBe(3);
    expect(r1.ephemeralSaved).toBe(0);
    expect(r1.secretSaved).toBe(0);
    expect(r1.sourcelessNoop).toBe(1);
    expect(listSeatMemories(dir).map((m) => m.name)).toEqual(['standalone-sim-shard']);

    // UPDATE existing sourced candidate
    const r2 = runTurnEndMemoryExtract({
      enabled: true,
      seat: 'OP',
      dir,
      now,
      candidates: [
        {
          name: 'standalone-sim-shard',
          description: 'Use standalone SIM-WORLD shards with expectBaseFile null',
          body: 'Place new SIM-WORLD scenarios in standalone shard YAML/JSON with expectBaseFile: null.',
          sourceEventId: 'turn:204',
        },
      ],
    });
    expect(r2.updated).toBe(1);
    expect(findSeatMemory(dir, 'standalone-sim-shard')?.description).toContain('expectBaseFile null');

    // DELETE existing sourced candidate
    const r3 = runTurnEndMemoryExtract({
      enabled: true,
      seat: 'OP',
      dir,
      now,
      candidates: [
        {
          name: 'standalone-sim-shard',
          description: 'Retract obsolete rule',
          body: 'Retracting old rule after migration.',
          sourceEventId: 'turn:205',
          retract: true,
        },
      ],
    });
    expect(r3.deleted).toBe(1);
    expect(findSeatMemory(dir, 'standalone-sim-shard')).toBeNull();
  });
});
