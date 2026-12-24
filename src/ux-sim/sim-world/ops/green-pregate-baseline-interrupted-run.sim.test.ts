import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('interrupted focused runs are rejected through the registered scene', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'sim-interrupted-test-'));
  const previousTmpdir = process.env.TMPDIR;
  const linkedTmpdir = `${stateRoot}-link`;
  symlinkSync(stateRoot, linkedTmpdir);
  process.env.TMPDIR = linkedTmpdir;
  try {
    const summary = await runSimWorlds({ worldId: 'ops', seed: 1, engine: 'legacy', only: 'GREEN-PREGATE-BASELINE-INTERRUPTED-RUN', expectBaseFile: null, stateRoot, runId: 'interrupted-test', isolate: 'inline' });
    expect(summary.ok).toBe(true);
    expect(summary.counts.pass).toBe(1);
  } finally {
    if (previousTmpdir === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = previousTmpdir;
    rmSync(linkedTmpdir, { force: true });
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 30000);
