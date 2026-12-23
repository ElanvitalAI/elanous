// HOMEOSTASIS-DRILL-TEST-ROOT (12-06): the weekly drill names its own test universe — a bare `--test` refused under the trigger
// runner (cwd outside any git tree) and drill.json kept one empty line.
import { describe, expect, test } from 'bun:test';
import type { SpawnSyncReturns } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { failedRunReason } from '../../graph-runner/failure-reason.js';
import { drillArgv, drillLines, drillUniverseDir, runNode } from './nodes.js';

const fakeSpawn = (status: number | null, stdout: string, stderr = ''): (() => SpawnSyncReturns<string>) => () =>
  ({ pid: 1, output: [null, stdout, stderr], stdout, stderr, status, signal: null });

describe('homeostasis drill node', () => {
  test('passes an explicit isolated root, never a bare --test', () => {
    const u = drillUniverseDir('/state/homeostasis');
    expect(u).toBe('/state/homeostasis/drill-universe');
    const argv = drillArgv(u);
    expect(argv[0]).toBe('--test=/state/homeostasis/drill-universe');
    expect(argv).not.toContain('--test');
    expect(argv.slice(1)).toEqual(['sim', 'run', '--pack', 'homeostasis']);
  });

  test('a failed drill names its last line or exit status via runNode, so the run reason is not «no-reason»', async () => {
    const root = mkdtempSync(join(tmpdir(), 'homeo-drill-node-'));
    try {
      const named = await runNode(['drill'], {
        stateRoot: root,
        spawnDrill: fakeSpawn(1, 'PASS S1\nFAIL E4 guardian tick frozen\n'),
      });
      const namedReason = failedRunReason([{ nodeId: 'drill', ok: true, output: named }], 'failed');
      expect(namedReason).toContain('FAIL E4 guardian tick frozen');
      expect(namedReason).not.toContain('no-reason');

      const silent = await runNode(['drill'], {
        stateRoot: root,
        spawnDrill: fakeSpawn(2, ''),
      });
      const silentReason = failedRunReason([{ nodeId: 'drill', ok: true, output: silent }], 'failed');
      expect(silentReason).toContain('homeostasis drill exited 2');
      expect(silentReason).not.toContain('no-reason');

      const blank = await runNode(['drill'], {
        stateRoot: root,
        spawnDrill: fakeSpawn(null, '  '),
      });
      const blankReason = failedRunReason([{ nodeId: 'drill', ok: true, output: blank }], 'failed');
      expect(blankReason).toContain('homeostasis drill exited null');
      expect(blankReason).not.toContain('no-reason');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('a failed drill output without why preserves «no-reason» in failedRunReason', () => {
    const reason = failedRunReason(
      [{ nodeId: 'drill', ok: true, output: { outcome: 'fail', lines: ['PASS S1', 'FAIL E4 guardian tick frozen'] } }],
      'failed',
    );
    expect(reason).toContain('no-reason');
    expect(reason).toBe('no-reason: node drill routed to failed (outcome fail) without a reason');
  });

  test('an empty stdout keeps the stderr reason in drill.json', () => {
    expect(drillLines('', '[--test] 격리 루트를 정할 수 없습니다\n')).toEqual(['[--test] 격리 루트를 정할 수 없습니다']);
    expect(drillLines('PASS A\nOK homeostasis\n', 'noise')).toEqual(['PASS A', 'OK homeostasis']);
    expect(drillLines('', '')).toEqual([]);
  });
});
