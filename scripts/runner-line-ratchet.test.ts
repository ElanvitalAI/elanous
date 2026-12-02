import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  RUNNER_LINE_BASELINE_REL,
  checkRunnerLineRatchet,
  countSourceLines,
  evaluateRunnerLineRatchet,
  tightenRunnerLineBaseline,
} from './runner-line-ratchet.js';

const REPO_ROOT = resolve(import.meta.dir, '..');

describe('RUNNER-LINE-RATCHET (scripts/runner-line-ratchet.ts)', () => {
  test('current src/graph-runner/runner.ts line count does not exceed ratchet baseline', () => {
    const verdict = checkRunnerLineRatchet(REPO_ROOT);
    expect(verdict.ok).toBe(true);
    expect(verdict.currentLines).toBeLessThanOrEqual(verdict.baselineLines);
    if (verdict.currentLines > verdict.goalLines) {
      expect(verdict.status).toBe('warn');
      expect(verdict.warning).toContain('PREGATE_WARNING runner-line-ratchet');
    } else {
      expect(verdict.status).toBe('ok');
      expect(verdict.warning).toBeNull();
    }
  });

  test('fails on any line count increase above baseline, warns between goal and baseline, and passes <= goal', () => {
    const grown = evaluateRunnerLineRatchet({
      targetPath: 'src/graph-runner/runner.ts',
      currentLines: 5900,
      baselineLines: 5883,
      goalLines: 2000,
    });
    expect(grown.ok).toBe(false);
    expect(grown.status).toBe('fail');
    expect(grown.deltaFromBaseline).toBe(17);
    expect(grown.message).toContain('RUNNER_LINE_RATCHET_RED');

    const shrunkStillOverGoal = evaluateRunnerLineRatchet({
      targetPath: 'src/graph-runner/runner.ts',
      currentLines: 4500,
      baselineLines: 5883,
      goalLines: 2000,
    });
    expect(shrunkStillOverGoal.ok).toBe(true);
    expect(shrunkStillOverGoal.status).toBe('warn');
    expect(shrunkStillOverGoal.canTightenBaseline).toBe(true);
    expect(shrunkStillOverGoal.warning).toContain('PREGATE_WARNING');

    const atGoal = evaluateRunnerLineRatchet({
      targetPath: 'src/graph-runner/runner.ts',
      currentLines: 1950,
      baselineLines: 2000,
      goalLines: 2000,
    });
    expect(atGoal.ok).toBe(true);
    expect(atGoal.status).toBe('ok');
    expect(atGoal.warning).toBeNull();
    expect(atGoal.remainingToGoal).toBe(0);
  });

  test('tightenRunnerLineBaseline lowers baseline monotonically and never raises it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'runner-line-ratchet-'));
    try {
      mkdirSync(join(dir, 'scripts'), { recursive: true });
      mkdirSync(join(dir, 'src/graph-runner'), { recursive: true });
      writeFileSync(
        join(dir, RUNNER_LINE_BASELINE_REL),
        JSON.stringify({
          schema: 1,
          targetPath: 'src/graph-runner/runner.ts',
          baselineLines: 10,
          goalLines: 5,
        }),
        'utf8',
      );
      writeFileSync(join(dir, 'src/graph-runner/runner.ts'), 'a\nb\nc\nd\ne\nf\n', 'utf8');
      expect(countSourceLines('a\nb\n')).toBe(2);

      const tightened = tightenRunnerLineBaseline(dir);
      expect(tightened.updated).toBe(true);
      expect(tightened.previousBaseline).toBe(10);
      expect(tightened.nextBaseline).toBe(6);

      const stored = JSON.parse(readFileSync(join(dir, RUNNER_LINE_BASELINE_REL), 'utf8'));
      expect(stored.baselineLines).toBe(6);

      writeFileSync(join(dir, 'src/graph-runner/runner.ts'), '1\n2\n3\n4\n5\n6\n7\n8\n', 'utf8');
      const noRaise = tightenRunnerLineBaseline(dir);
      expect(noRaise.updated).toBe(false);
      expect(noRaise.nextBaseline).toBe(6);
      expect(checkRunnerLineRatchet(dir).ok).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
