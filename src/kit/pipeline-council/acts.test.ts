import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decideActs, readActs } from './acts.js';

test('an asynchronous repair cell is resolved before its act is recorded', async () => {
  const home = mkdtempSync(join(tmpdir(), 'council-acts-'));
  try {
    const board = { at: '2026-12-23T00:00:00.000Z', verdict: { front: 'pregate' }, stages: [
      { id: 'pregate', owner: 'GATE-DESK', lever: '', red: true, queue: 1, value: 0, target: 1 },
    ] };
    const policy = { stages_max: 1, check_min: 20, run_by_min: 10, bar_h: 1, better_ratio: 0.1, org_after: 3 };
    let resolveCell!: (value: { id: string; taken: boolean }) => void;
    const pending = decideActs(home, board as never, policy, {
      said: () => [], order: () => {}, value: async () => null,
      cell: () => new Promise(resolve => { resolveCell = resolve; }),
    }, Date.parse('2026-12-23T00:00:00.000Z'));
    await Promise.resolve();
    await Promise.resolve();
    expect(readActs(home)).toEqual([]);
    resolveCell({ id: 'REPAIR-1', taken: true });
    expect(await pending).toMatchObject([{ kind: 'cell', act: 'REPAIR-1', what: 'repair cell REPAIR-1 (a hand has it)' }]);
    expect(readActs(home)).toMatchObject([{ act: { kind: 'cell', act: 'REPAIR-1' }, result: null }]);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
