import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';
import { fileDeskStore, handleGoalFloorMissRefusal, readGoalFloorRelaunch } from '../gate-desk/index.js';
import { extractGoalFloor } from '../../self-implement/goal-elaborate.js';
import { assessCriterionForSign, checkGoalFloorAgainstDiff, hasGoalFloor } from './sign-decision.js';

const decompose = async (_cellId: string, criterion: string) => ({
  trusted: true as const,
  card: { reason: 'ok' },
  requirements: [{ id: 'R1', text: criterion, classification: 'must' as const }],
});

const judge = async () => ({
  trusted: true as const,
  policyVersion: '1',
  card: { reason: 'ok' },
  requirements: [{ id: 'R1', classification: 'must' as const, fulfilled: true, evidenceIds: ['PR-44986'], reason: 'ok' }],
});

describe('FLEET-PR-GOAL-FLOOR', () => {
  test('extractGoalFloor extracts newFiles, files, requiredOptions, scenes and ignores empty floors', () => {
    const goal = [
      '# WIN-ONBOARD-DOCTOR-NATIVE-WSL',
      '신설: src/cli/doctor-onboarding.ts',
      'newFiles(시험 신설 후보): src/cli/doctor-onboarding.test.ts',
      '하한 파일: src/cli/doctor-cli.ts',
      '필수 옵션: --onboarding',
      '필수 장면: supervisors/FLEET-PR-GOAL-FLOOR',
    ].join('\n');
    const floor = extractGoalFloor(goal);
    expect(hasGoalFloor(floor)).toBe(true);
    expect(floor.newFiles).toEqual(['src/cli/doctor-onboarding.ts', 'src/cli/doctor-onboarding.test.ts']);
    expect(floor.files).toEqual(['src/cli/doctor-cli.ts']);
    expect(floor.requiredOptions).toEqual(['--onboarding']);
    expect(floor.scenes).toEqual(['supervisors/FLEET-PR-GOAL-FLOOR']);

    const empty = extractGoalFloor('# COPY-FIX\nFix one typo in help text.');
    expect(hasGoalFloor(empty)).toBe(false);
  });

  test('checkGoalFloorAgainstDiff only counts added (+) lines in unified diff for requiredOptions', () => {
    const floor = { newFiles: ['src/a.ts'], requiredOptions: ['--onboarding'] };
    const removedOnly = checkGoalFloorAgainstDiff(floor, {
      files: ['src/a.ts'],
      addedFiles: ['src/a.ts'],
      diffText: 'diff --git a/src/a.ts b/src/a.ts\n@@ -1,2 +1,2 @@\n--- a/src/a.ts\n+++ b/src/a.ts\n---onboarding\n+const x = 1;\n',
    });
    expect(removedOnly).toEqual(['option:--onboarding']);

    const added = checkGoalFloorAgainstDiff(floor, {
      files: ['src/a.ts'],
      addedFiles: ['src/a.ts'],
      diffText: 'diff --git a/src/a.ts b/src/a.ts\n@@ -1 +1 @@\n+program.option("--onboarding");\n',
    });
    expect(added).toEqual([]);
  });

  test('checkGoalFloorAgainstDiff ignores comments/strings and requires real option registration', () => {
    const floor = { newFiles: ['src/a.ts'], requiredOptions: ['--verbose'] };
    const baseDiff = { files: ['src/a.ts'], addedFiles: ['src/a.ts'] };

    expect(checkGoalFloorAgainstDiff(floor, { ...baseDiff, diffText: 'diff --git a/src/a.ts b/src/a.ts\n+// --verbose\n' })).toEqual(['option:--verbose']);
    expect(checkGoalFloorAgainstDiff(floor, { ...baseDiff, diffText: 'diff --git a/src/a.ts b/src/a.ts\n+/* program.option("--verbose") */\n' })).toEqual(['option:--verbose']);
    expect(checkGoalFloorAgainstDiff(floor, { ...baseDiff, diffText: 'diff --git a/src/a.ts b/src/a.ts\n+const msg = "run with --verbose";\n' })).toEqual(['option:--verbose']);
    expect(checkGoalFloorAgainstDiff(floor, { ...baseDiff, diffText: 'diff --git a/src/a.ts b/src/a.ts\n+program.option("--other", "see --verbose");\n' })).toEqual(['option:--verbose']);
    expect(checkGoalFloorAgainstDiff(floor, { ...baseDiff, diffText: 'diff --git a/src/a.ts b/src/a.ts\n+program.option("--verbose-mode", "mode");\n' })).toEqual(['option:--verbose']);

    expect(checkGoalFloorAgainstDiff(floor, { ...baseDiff, diffText: 'diff --git a/src/a.ts b/src/a.ts\n+program.requiredOption("-v, --verbose", "verbose");\n' })).toEqual([]);
    expect(checkGoalFloorAgainstDiff(floor, { ...baseDiff, diffText: 'diff --git a/src/a.ts b/src/a.ts\n+cmd.addOption(new Option("--verbose", "verbose"));\n' })).toEqual([]);
    expect(checkGoalFloorAgainstDiff(floor, { ...baseDiff, diffText: 'diff --git a/src/a.ts b/src/a.ts\n+cmd.option(\n+  "--verbose",\n+  "verbose"\n+);\n' })).toEqual([]);
  });

  test('assessCriterionForSign enforces C1, E1, E2', async () => {
    const floor = extractGoalFloor('신설: src/cli/doctor-onboarding.ts\n필수 옵션: --onboarding');
    // C1: 1-line copy PR
    const c1 = await assessCriterionForSign({
      cellId: 'FLEET-PR-GOAL-FLOOR',
      criterion: 'doctor --onboarding',
      evidence: [{ id: 'PR-44986', text: '{}' }],
      goalFloor: floor,
      prDiff: { files: ['src/cli/doctor-readiness.ts'], addedFiles: [], diffText: '+copy\n' },
    }, { decompose, judge });
    expect(c1.sign).toBe(false);
    if (!c1.sign) expect(c1.refusalCode).toBe('goal-floor-miss');

    // E2: file added, option missing
    const e2 = await assessCriterionForSign({
      cellId: 'FLEET-PR-GOAL-FLOOR',
      criterion: 'doctor --onboarding',
      evidence: [{ id: 'PR-44986', text: '{}' }],
      goalFloor: floor,
      prDiff: { files: ['src/cli/doctor-onboarding.ts'], addedFiles: ['src/cli/doctor-onboarding.ts'], diffText: '+export const x = 1;\n' },
    }, { decompose, judge });
    expect(e2.sign).toBe(false);
    if (!e2.sign) expect(e2.missingFloor).toEqual(['option:--onboarding']);

    // E1: empty floor -> unchanged GREEN
    const e1 = await assessCriterionForSign({
      cellId: 'FLEET-PR-GOAL-FLOOR',
      criterion: 'copy fix',
      evidence: [{ id: 'PR-44986', text: '{}' }],
      goalFloor: extractGoalFloor('Fix typo'),
      prDiff: { files: ['src/cli/doctor-readiness.ts'], addedFiles: [], diffText: '+copy\n' },
    }, { decompose, judge });
    expect(e1.sign).toBe(true);
  });

  test('handleGoalFloorMissRefusal keeps draft, relaunches once, and does not record failed dispatch', async () => {
    const root = mkdtempSync(join(tmpdir(), 'goal-floor-desk-'));
    try {
      const store = fileDeskStore(root, () => 1_700_000_000_000);
      const goal = '신설: src/cli/doctor-onboarding.ts\n필수 옵션: --onboarding';
      const floor = extractGoalFloor(goal);
      const decision = await assessCriterionForSign({
        cellId: 'C1',
        criterion: 'x',
        evidence: [{ id: 'PR-1', text: '{}' }],
        goalFloor: floor,
        prDiff: { files: ['src/other.ts'], addedFiles: [] },
      }, { decompose: undefined, judge: undefined });

      const failed = handleGoalFloorMissRefusal(store, { cellId: 'C1', goal, pr: 44986, head: 'a'.repeat(40), decision, floor }, 1_700_000_000_000, () => ({ ok: false, error: 'down' }));
      expect(failed.action).toBe('relaunch-failed');
      expect(failed.keepDraft).toBe(true);
      expect(failed.landAllowed).toBe(false);
      expect(readGoalFloorRelaunch(store, 'C1', 44986)).toBeNull();

      let calls = 0;
      const first = handleGoalFloorMissRefusal(store, { cellId: 'C1', goal, pr: 44986, head: 'a'.repeat(40), decision, floor }, 1_700_000_001_000, () => {
        calls++;
        return { ok: true, runId: 'run-1' };
      });
      expect(first.action).toBe('relaunched');
      expect(first.keepDraft).toBe(true);
      expect(first.landAllowed).toBe(false);
      expect(calls).toBe(1);

      const second = handleGoalFloorMissRefusal(store, { cellId: 'C1', goal, pr: 44986, head: 'a'.repeat(40), decision, floor }, 1_700_000_002_000, () => {
        calls++;
        return { ok: true, runId: 'run-2' };
      });
      expect(second.action).toBe('already-relaunched');
      expect(calls).toBe(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
