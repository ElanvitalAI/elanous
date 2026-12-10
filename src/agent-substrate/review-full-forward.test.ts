// REVIEW-FULL-NOT-FORWARDED-1: `self review --full` must reach the remote review host.
// A full review re-pulls the whole diff for PRs whose delta-base is invalid (#43813: the
// same head came back from the remote — the remote argv had no --full, so the train held).
// This test walks the real CLI assembly: selfReviewArgvOf → selfReviewOptionsOf →
// placedReviewArgv → remoteReviewCommand, exactly as index.ts wires them.
import { describe, expect, test } from 'bun:test';
import { selfReviewArgvOf, selfReviewOptionsOf, remoteReviewCommand, loadReviewPlacementPolicy } from './review-placement.js';
import { placedReviewArgv, type PlacedReviewBrain } from './review-brain-placement.js';

const policy = loadReviewPlacementPolicy();

describe('REVIEW-FULL-NOT-FORWARDED-1', () => {
  test('the real remote argv assembly forwards --full (a full review re-reviews the whole diff)', () => {
    // index.ts:6808 — the argv snapshot after `self review`
    const argv = selfReviewArgvOf(['bun', 'elanous.mjs', '--config-dir', '/x', 'self', 'review', '43813', '--full']);
    expect(argv).toEqual(['43813', '--full']);

    // index.ts:6809-6811 — valueOptions = Commander required options (--full is a boolean flag: not one)
    const valueOptions = new Set(['--save', '--model']);
    const options = selfReviewOptionsOf(argv, valueOptions);
    const neutralOptions = selfReviewOptionsOf(argv, valueOptions, new Set(['--model', '--acp', '--acp-model', '--acp-backend']));
    expect(options).toContain('--full');
    expect(neutralOptions).toContain('--full');

    // A placed brain WITHOUT a decision (fallback/none) keeps the caller's options (review-brain-placement.ts:70)
    const brain: PlacedReviewBrain = { reviewer: 'terra', account: 'first' };
    const remoteArgv = placedReviewArgv('43813', options, neutralOptions, brain, false);
    expect(remoteArgv).toContain('--full');

    // review-placement.ts:305 — the ssh command the remote host runs
    const command = remoteReviewCommand(policy, remoteArgv);
    expect(command).toContain(' self review ');
    expect(command).toContain("'--full'");
    // the PR number leads the argv
    expect(command).toContain("'43813'");
  });

  test('the full flag survives the value-option split (a flag never eats the next argv word as its value)', () => {
    // --full is a boolean flag: the real valueOptions (Commander required options only) never
    // claims it, so it never swallows a following word as its value.
    const argv = selfReviewArgvOf(['bun', 'elanous.mjs', 'self', 'review', '43813', '--full', '--json']);
    expect(selfReviewOptionsOf(argv, new Set(['--save']))).toEqual(['--full', '--json']);
    // the positional PR number never enters the options walk — placedReviewArgv re-adds it as argv[0]
    expect(selfReviewOptionsOf(argv, new Set(['--save'])).includes('43813')).toBe(false);
  });
});
