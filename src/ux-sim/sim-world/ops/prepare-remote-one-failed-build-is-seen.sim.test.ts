import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { formatPrepareRemoteResult } from '../../../../scripts/release-loop/prepare-remote.js';

test('prepare output reports recovery only on success with failed builds', () => {
  const failedBuilds = [{ host: 'first', outcome: 'prepare-failed' as const, detail: 'log=/tmp/build.log' }];
  expect(formatPrepareRemoteResult({ ok: true, host: 'second', attempts: [], failedBuilds })).toBe('{"ok":true,"host":"second","attempts":[],"failedBuilds":[{"host":"first","outcome":"prepare-failed","detail":"log=/tmp/build.log"}]}\nPREPARE_REMOTE_RECOVERED={"host":"second","failedBuilds":[{"host":"first","outcome":"prepare-failed","detail":"log=/tmp/build.log"}]}\n');
  expect(formatPrepareRemoteResult({ ok: false, attempts: [], failedBuilds })).not.toContain('PREPARE_REMOTE_RECOVERED=');
  expect(formatPrepareRemoteResult({ ok: true, host: 'second', attempts: [] })).not.toContain('PREPARE_REMOTE_RECOVERED=');
});

test('PREPARE-REMOTE-ONE-FAILED-BUILD-IS-SEEN', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'prepare-seen-'));
  try {
    const summary = await runSimWorlds({ worldId: 'ops', only: 'PREPARE-REMOTE-ONE-FAILED-BUILD-IS-SEEN', stateRoot,
      runId: 'prepare-seen', engine: 'both', seed: 1, expectBaseFile: null, isolate: 'inline' });
    expect(summary.scenarios.map(row => [row.engine, row.verdict])).toEqual([['legacy', 'pass'], ['graph', 'pass']]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 60_000);
