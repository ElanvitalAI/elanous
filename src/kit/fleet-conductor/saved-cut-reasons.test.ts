import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { failures } from '../failure-inbox/index.js';
import { run } from '../../ux-sim/sim-world/fleet/GOAL-CUT-BODY-GOES-ON-PROOF.js';

test('repeated saved cuts pair each end reason with its category and checkpoint in the failure inbox', async () => {
  const root = mkdtempSync(join(tmpdir(), 'saved-cut-reasons-'));
  try {
    const r = await run(root, ['max-turns: first body', 'wallclock-cap: second body', 'max-turns: third body']);
    expect(r.goal.cuts?.length).toBe(3);
    const report = failures(root).find(f => f.ref === 'CUT-CELL');
    expect(report).toBeDefined();
    const line = report!.line;
    for (const [i, reason] of ['max-turns: first body', 'wallclock-cap: second body', 'max-turns: third body'].entries()) {
      const head = r.goal.cuts![i]!.head.slice(0, 12);
      expect(line).toMatch(new RegExp(`turn or time limit \\([^·]*reason: ${reason}, saved ${head}`));
    }
    expect(r.placed).toEqual([2, 3, 3]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
