import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { runSimKit } from '../../simkit/run.js';

const tempDirs: string[] = [];
afterEach(() => { for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

test.each([
  'GOAL-WEAVE-PLAY-ERROR-PATH-FU-PROOF', 'GOAL-WEAVE-PLAY-ERROR-PATH-FU-THROW-PROOF',
  'GOAL-WEAVE-PLAY-ERROR-PATH-FU-FIVE-ROWS-PROOF', 'GOAL-WEAVE-PLAY-ERROR-PATH-FU-LEGACY-REOPEN-PROOF',
])('%s is green', async id => {
  const parent = mkdtempSync(join(isInsideOpsRoot(tmpdir()) ? process.cwd() : tmpdir(), 'weave-error-path-'));
  tempDirs.push(parent);
  const result = await runSimKit({ ref: `supervisors/${id}`, onlyScenes: [id], seeds: [1, 2], engine: 'graph', isolate: 'inline', parent,
    publish: () => null, sourceHead: null, isolationDeps: { lockParent: parent, portFree: async () => true } });
  expect(result.receipt.why).toEqual([]);
  expect(result.receipt.verdict).toBe('green');
  expect(result.receipt.scenes).toEqual([id]);
}, 120_000);
