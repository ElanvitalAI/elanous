import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { failures } from '../kit/failure-inbox/index.js';
import { run } from './sim-world/fleet/GOAL-CUT-BODY-GOES-ON-PROOF.js';

test('cut reports preserve both main and PR detail in registered scenes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-61579-'));
  try {
    const result = await run(root, [
      'agent exited with code 1: max turns; main: typecheck failed at src/main.ts:42; PR #61579: focused test failed',
      'stopped: goal timeout: wallclock-cap: 90 min',
      'continue cap 3 spent',
    ]);
    const reports = failures(root).filter(row => row.ref === 'CUT-CELL');
    expect(reports).toHaveLength(1);
    expect(result.placed).toEqual([2, 3, 3]);
    expect(result.files).toEqual(['part-0.ts', 'part-1.ts', 'part-2.ts']);
    expect(result.goal.cuts?.map(c => [c.cut, c.reason])).toEqual([
      ['max turns', 'agent exited with code 1: max turns; main: typecheck failed at src/main.ts:42; PR #61579: focused test failed'],
      ['goal timeout', 'stopped: goal timeout: wallclock-cap: 90 min'],
      ['continuation cap', 'continue cap 3 spent'],
    ]);
    const line = reports[0]!.line;
    expect(line).toContain('agent exited with code 1: max turns; main: typecheck failed at src/main.ts:42; PR #61579: focused test failed');
    expect(line).toContain('stopped: goal timeout: wallclock-cap: 90 min');
    expect(line).toContain('continue cap 3 spent');
    for (const cut of result.goal.cuts!) {
      expect(line).toContain(cut.head.slice(0, 12));
      expect(line).toContain(cut.host);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);
