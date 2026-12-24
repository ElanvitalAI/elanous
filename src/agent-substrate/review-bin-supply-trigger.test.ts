import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setUserConfigOverlay } from '../user-config.js';
import { liveReviewMixPorts } from '../kit/elan-organ/guardian-levers.js';
import { emptyReviewLoopState, readReviewLoopState, writeReviewLoopState } from '../kit/review-loop/index.js';
import { actsPath, readActs } from '../kit/elan-organ/act-doors.js';
import { reviewPullRequest } from './pr-reviewer.js';
import { runSelfReviewCliCommand } from './self-review-cli.js';
import { OPTS, harness, isolateReviewState } from './self-review-cli-test-fixture.js';

const state = isolateReviewState();

test('a non-executable ACP binary is not classified as missing', () => {
  const root = mkdtempSync(join(tmpdir(), 'review-bin-mode-'));
  const path = join(root, 'grok');
  writeFileSync(path, '#!/bin/sh\n', { mode: 0o600 });
  const previous = setUserConfigOverlay(config => ({ ...config, acp: { ...config.acp, binaryPaths: { ...config.acp.binaryPaths, grok: path } } }));
  try {
    expect(liveReviewMixPorts(state.root).binaryMissing('grok').missing).toBeNull();
  } finally {
    setUserConfigOverlay(previous);
    rmSync(root, { recursive: true, force: true });
  }
});

test('the third consecutive missing binary review invokes the guardian lever', async () => {
  const home = join(state.root, 'loop-agents', 'review-loop');
  expect(writeReviewLoopState(home, emptyReviewLoopState())).toBe(true);
  const previous = setUserConfigOverlay(config => ({ ...config, acp: { ...config.acp,
    binaryPaths: { ...config.acp.binaryPaths, claude: join(state.root, 'missing-claude-acp') } } }));
  try {
  const h = harness();
  h.deps.reviewPullRequest = reviewPullRequest;
  h.deps.makeAcpLlm = () => async () => { throw new Error('reviewer-bin-missing: ACP_BIN_BLOCKED(binary-missing)'); };
  for (const pr of ['5503', '5504', '5505', '5506', '5507', '5508', '5509']) {
    const outcome = await runSelfReviewCliCommand([pr], {
      ...OPTS, acp: true, acpBackend: 'claude', json: true,
      placedBrain: { reviewer: 'claude-acp', account: 'default' },
    }, h.deps);
    expect(outcome.results[0]).toMatchObject({ reviewed: false, reviewErrorCode: 'reviewer-bin-missing' });
    const acts = readActs(actsPath(state.root, 'guardian')).filter(row => row.door === 'review-bin-supply');
    expect(acts.length).toBe(pr === '5503' || pr === '5504' ? 0 : 1);
    if (acts.length) {
      expect(acts[0]).toMatchObject({ ok: true, door: 'review-bin-supply', version: 'review-mix:claude-acp',
        why: expect.stringContaining('3 consecutive ACP_BIN_BLOCKED(binary-missing) review results') });
      expect(readReviewLoopState(home).overload['claude-acp']?.streak).toBeGreaterThan(0); // 출처: #52193 — consecutive failed reviews require a positive streak.
    }
  }
  } finally { setUserConfigOverlay(previous); }
}, 180_000);
