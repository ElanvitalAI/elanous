import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import {
  evaluateOfficeCutChecks,
  MISSING_LIVE_OFFICE_CUT_REASON,
} from './cloud-hq-office-cut-vm-hands.js';

const ROOT = resolve(import.meta.dir, '../../../..');

test('evaluateOfficeCutChecks enforces every done-when axis and fails on broken rules', () => {
  expect(evaluateOfficeCutChecks({
    scaleOutWithin5m: true,
    releasePlanPure: true,
    scaleInOnRecovery: true,
    liveAutomationWired: true,
  })).toEqual({ ok: true });

  expect(evaluateOfficeCutChecks({
    scaleOutWithin5m: true,
    releasePlanPure: true,
    scaleInOnRecovery: true,
    liveAutomationWired: false,
  })).toEqual({
    ok: false,
    reason: MISSING_LIVE_OFFICE_CUT_REASON,
    diff: 'missing src/kit/guard/office-cut.live.ts, guardian trigger recipe, and automatic ledger/receipt persistence',
  });

  expect(evaluateOfficeCutChecks({
    scaleOutWithin5m: false,
    releasePlanPure: true,
    scaleInOnRecovery: true,
    liveAutomationWired: false,
  })).toEqual({
    ok: false,
    reason: 'pure scale-out plan within 5m failed literal expectations',
    diff: 'scaleOutWithin5m=false',
  });

  expect(evaluateOfficeCutChecks({
    scaleOutWithin5m: true,
    releasePlanPure: true,
    scaleInOnRecovery: false,
    liveAutomationWired: false,
  })).toEqual({
    ok: false,
    reason: 'pure scale-in plan on recovery failed literal expectations',
    diff: 'scaleInOnRecovery=false',
  });
});

test('CLOUD-HQ-OFFICE-CUT-VM-HANDS scene runs on both engines as registered xfail for missing live wiring', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'office-cut-scene-'));
  try {
    const result = await runSimWorldPackInProcess({
      world: 'hands',
      packRoot: join(ROOT, 'src/ux-sim/worlds'),
      only: 'CLOUD-HQ-OFFICE-CUT-VM-HANDS',
      seed: 1,
      engine: 'both',
      expectFile: join(ROOT, 'src/ux-sim/worlds/expect/hands/cloud-hq-office-cut-vm-hands.json'),
      expectBaseFile: null,
      runDir,
    });
    expect(result.rows.map((row) => `${row.engine}:${row.actual}:${row.verdict}:${row.observedReason}`)).toEqual([
      `legacy:fail:xfail:${MISSING_LIVE_OFFICE_CUT_REASON}`,
      `graph:fail:xfail:${MISSING_LIVE_OFFICE_CUT_REASON}`,
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});
