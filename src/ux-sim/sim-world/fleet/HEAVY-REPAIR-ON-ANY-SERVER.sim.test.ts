import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runHeavyRepair } from './HEAVY-REPAIR-ON-ANY-SERVER.js';
import { shipLocal, loadShipToHqPolicy } from '../../../worker/capsule-ship-to-hq.js';
import { workerFleetPolicyPath } from '../../../worker/fleet.js';
for (const seed of [1, 42]) test(`heavy repair on a ready server seed ${seed}`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'heavy-repair-'));
  try { expect(await runHeavyRepair(root, seed)).toEqual([]); } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);

test('an unreadable repair ancestry cannot be shipped', () => {
  for (const ancestry of ['', 'unknown', 'broken line']) {
    const result = shipLocal({ id: 'test', goalId: 'LAND-REPAIR-42', goal: 'repair', baseSha: 'a'.repeat(40),
      end: { state: 'done', turns: 1, sessionId: null, reason: 'done', reply: '' },
      policy: loadShipToHqPolicy(workerFleetPolicyPath()), repair: { pr: 42, mark: { trailer: 'Reviewed', value: 'yes' } },
      git: args => {
        if (args[0] === 'status') return '';
        if (args[0] === 'rev-parse' || args[0] === 'merge-base') return '';
        if (args[0] === 'rev-list') return args[1] === '--count' ? '1' : ancestry;
        if (args[0] === 'log') return ''; // the names of files in the body's own commits: a read
        throw new Error('unexpected write');
      },
    });
    expect(result.branch).toBeNull();
    expect(result.line).toBe('ship-to-hq failed: Invalid repair base ancestry from git');
  }
});
