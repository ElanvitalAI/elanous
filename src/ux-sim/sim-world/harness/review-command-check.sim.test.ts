import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { verifyReviewGoalCommand } from './review-command-check.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const EXPECTED_COMMAND = 'eln self review 43188 --json';
const dirs: string[] = [];

function scratch(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('REVIEW-COMMAND-CHECK', () => {
  test('shipped review-loop goal.yaml matches requested command', () => {
    const res = verifyReviewGoalCommand(
      join(REPO_ROOT, 'graphs', 'loop-agents', 'review-loop', 'goal.yaml'),
      EXPECTED_COMMAND,
    );
    expect(res).toEqual({ status: 'pass', ok: true, command: EXPECTED_COMMAND });
  });

  test('passes on exact match and fails on command mismatch or trailing flags', () => {
    const root = scratch('review-cmd-');
    const matchPath = join(root, 'match.yaml');
    const otherPrPath = join(root, 'other-pr.yaml');
    const extraFlagPath = join(root, 'extra-flag.yaml');

    writeFileSync(matchPath, `goal: "이번 캡슐의 일회성 명령: ${EXPECTED_COMMAND}"\n`);
    writeFileSync(otherPrPath, 'goal: "이번 캡슐의 일회성 명령: eln self review 99999 --json"\n');
    writeFileSync(extraFlagPath, `goal: "이번 캡슐의 일회성 명령: ${EXPECTED_COMMAND} --extra"\n`);

    expect(verifyReviewGoalCommand(matchPath, EXPECTED_COMMAND)).toEqual({
      status: 'pass',
      ok: true,
      command: EXPECTED_COMMAND,
    });
    expect(verifyReviewGoalCommand(otherPrPath, EXPECTED_COMMAND).status).toBe('fail');
    expect(verifyReviewGoalCommand(extraFlagPath, EXPECTED_COMMAND).status).toBe('fail');
  });

  test('observes 확인 불가 when goal.yaml cannot be read or parsed', () => {
    const root = scratch('review-cmd-err-');
    const missing = join(root, 'missing', 'goal.yaml');
    const broken = join(root, 'broken.yaml');
    mkdirSync(join(root, 'dir-as-file'), { recursive: true });
    writeFileSync(broken, 'id: review-loop\n');

    const r1 = verifyReviewGoalCommand(missing, EXPECTED_COMMAND);
    expect(r1.status).toBe('unreadable');
    expect(r1.ok).toBe(false);
    if (r1.status === 'unreadable') expect(r1.observable).toBe('확인 불가');

    const r2 = verifyReviewGoalCommand(broken, EXPECTED_COMMAND);
    expect(r2.status).toBe('unreadable');
    if (r2.status === 'unreadable') expect(r2.observable).toBe('확인 불가');

    const r3 = verifyReviewGoalCommand(join(root, 'dir-as-file'), EXPECTED_COMMAND);
    expect(r3.status).toBe('unreadable');
    if (r3.status === 'unreadable') expect(r3.observable).toBe('확인 불가');
  });
});
