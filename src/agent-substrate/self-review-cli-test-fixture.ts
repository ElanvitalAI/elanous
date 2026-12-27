import { afterEach, beforeEach } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isInsideOpsRoot } from '../instance/test-write-guard.js';

export {
  BASE_NORMAL,
  fixtureSource,
  harness,
  HEAD_A,
  HEAD_B,
  HEAD_C,
  HEAD_D,
  HEAD_NORMAL,
  OPTS,
  REVIEW_FIXTURE_MODEL,
  type Emitted,
} from './self-review-cli-repo-fixture.js';

export function isolateReviewState(): { root: string } {
  const state = { root: '' };
  let previousStateRoot: string | undefined;
  beforeEach(() => {
    previousStateRoot = process.env.ELANOUS_STATE_DIR;
    const tempRoot = tmpdir();
    // Mission capsules can set TMPDIR under the operational instance, where ledger writes are refused.
    state.root = mkdtempSync(join(isInsideOpsRoot(tempRoot) ? '/tmp' : tempRoot, 'elanous-self-review-test-state-'));
    process.env.ELANOUS_STATE_DIR = state.root;
  });
  afterEach(() => {
    if (previousStateRoot === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = previousStateRoot;
    rmSync(state.root, { recursive: true, force: true });
  });
  return state;
}
