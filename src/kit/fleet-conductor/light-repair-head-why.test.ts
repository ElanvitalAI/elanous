import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { repairHeadWhyReader, refusalOf } from './light-repair.js';
import type { ConductorDeps, GoalRow } from './graph-nodes.js';

test('same-head red light check precedes same-head review, never a different head', () => {
  const root = mkdtempSync(join(tmpdir(), 'repair-why-'));
  try {
    const seat = join(root, 'seat'), head = 'a'.repeat(40), other = 'b'.repeat(40), pr = 321;
    const dir = join(seat, 'RES/evidence/PREGATE-RED', `${pr}-${head.slice(0, 12)}-spot`);
    mkdirSync(dir, { recursive: true }); mkdirSync(join(root, 'review-results'));
    writeFileSync(join(root, 'review-results', `pr-${pr}-${head.slice(0, 12)}.json`), JSON.stringify({ headCommit: head, findings: [{ class: 'core', text: 'broken behavior' }] }));
    const read = repairHeadWhyReader(root, seat);
    expect(read(pr, head)).toBe('broken behavior');
    writeFileSync(join(dir, 'receipt.json'), JSON.stringify({ pr, head, host: 'spot', mode: 'light', status: 'RED', mergedOk: true, focused: [], steps: [{ name: 'focused', exit: 1 }] }));
    expect(read(pr, head)).toBe('red light check: focused exit 1');
    expect(read(pr, other)).toBeNull();
    const d = { ports: { repairWhy: () => { throw Error('unavailable'); }, repairHeadWhy: read } } as unknown as Pick<ConductorDeps, 'ports'>;
    const g = { title: 'Repair', goal: '' } as GoalRow;
    expect(refusalOf(d, g, { pr, head, branch: 'fleet/x' })).toBe('red light check: focused exit 1');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
