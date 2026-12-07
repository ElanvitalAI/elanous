import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { classifyRunFailure, RUN_NO_PROGRESS_SITE } from '../../../kit/failure-class/run.js';
import { runSimWorlds } from '../kernel.js';

import { classifyFailureKitOne } from './classify-failure-kit-one.js';

test('CLASSIFY-FAILURE-KIT-ONE: the lifecycle agents agree on a stale run', () => {
  expect(classifyFailureKitOne()).toEqual({
    supervisor: 'no-progress',
    doctor: 'run:no-progress',
    autopsy: 'run:no-progress',
  });
});

test('the kit recognizes legacy no-progress stops and sends unknown failures to triage', () => {
  expect(classifyRunFailure({ cls: 'unclassified', site: RUN_NO_PROGRESS_SITE }).cls).toBe('run:no-progress');
  expect(classifyRunFailure({ cls: 'provider-unavailable', site: RUN_NO_PROGRESS_SITE }).cls).toBe('run:provider-unavailable');
  expect(classifyRunFailure({ cls: null })).toMatchObject({ cls: 'unclassified', kind: 'unknown' });
});

test('the registered scene emits a green SimKit receipt', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'sim-failure-kit-world-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors',
      only: 'CLASSIFY-FAILURE-KIT-ONE',
      engine: 'both',
      seed: 7,
      stateRoot,
      runId: 'sim-classify-failure-kit-one',
      expectBaseFile: null,
      isolate: 'inline',
    });
    expect(result.ok).toBe(true);
    expect(result.scenarios).toHaveLength(2);
    for (const row of result.scenarios) {
      expect(row).toMatchObject({ scenario: 'CLASSIFY-FAILURE-KIT-ONE', actual: 'pass', verdict: 'pass' });
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 60_000);
