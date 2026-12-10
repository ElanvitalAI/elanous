// REVIEW-CAP-CLAIM-ROLLBACK-1 — verification on real `runSelfReviewCliCommand` + `cap-override-<pr>.json` + `waiver-events.jsonl`:
//   1) An interrupted extra re-review (preparation throws / review fails without saving) rolls back its over-cap claim (`cap-override` unlinked, `uses: 0`)
//   2) A second extra re-review on the same PR after the interruption is accepted (`failed: 0`, `reviewed: true`), writes canonical result, and records `uses: 1`
//   3) Outside hold/retry conditions (duplicate already-spent head, or non-allowlisted PR) remain refused (`cap-refused` / `waiver-needed`) unchanged
import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSelfReviewCliCommand } from '../agent-substrate/self-review-cli.js';
import { HEAD_NORMAL, OPTS, harness } from '../agent-substrate/self-review-cli-test-fixture.js';
import { readWaiverEvents } from '../release-loop/waiver-events.js';

test('interrupted extra re-review rolls back over-cap claim so a second retry on the same PR succeeds', async () => {
  const root = mkdtempSync(join(tmpdir(), 'elanous-rcap-rollback-1-'));
  const previous = process.env.ELANOUS_STATE_DIR;
  const previousTraffic = process.env.ELANOUS_TRAFFIC_SIGNAL;
  process.env.ELANOUS_STATE_DIR = root;
  process.env.ELANOUS_TRAFFIC_SIGNAL = join(root, 'traffic.json');
  try {
    const dir = join(root, 'review-results');
    mkdirSync(dir, { recursive: true });
    for (let i = 0; i < 5; i += 1) {
      const head = String(i).repeat(40);
      writeFileSync(join(dir, `prior-5502-${head.slice(0, 12)}.json`), JSON.stringify({ pr: '5502', headCommit: head, reviewed: true }));
    }
    writeFileSync(process.env.ELANOUS_TRAFFIC_SIGNAL, JSON.stringify({ reviewOverCapAllow: [5502] }));

    const claim = join(dir, 'cap-override-5502.json');
    const ledger = join(dir, 'waiver-events.jsonl');
    const opts = { ...OPTS, json: true, full: true, model: 'gpt-6-sol', overCapReason: 'Retry after interrupted extra review' };

    // 1) Synthetic interrupted extra re-review (preparation throws after claim is written).
    const interrupted = harness();
    const gh = interrupted.deps.gh;
    interrupted.deps.gh = (args, timeout) => {
      if (args[args.indexOf('--json') + 1] === 'title,body') {
        expect(existsSync(claim)).toBe(true);
        throw new Error('Injected interruption during extra re-review');
      }
      return gh(args, timeout);
    };
    await expect(runSelfReviewCliCommand(['5502'], opts, interrupted.deps)).rejects.toThrow('Injected interruption during extra re-review');
    expect(existsSync(claim)).toBe(false);
    expect(readWaiverEvents(ledger).every((e) => e.uses === 0)).toBe(true);

    // 2) Second extra re-review on the same PR is accepted (not blocked by phantom claim).
    const retried = harness();
    const retryOut = await runSelfReviewCliCommand(['5502'], opts, retried.deps);
    expect(retryOut.failed).toBe(0);
    expect(retryOut.results[0]).toMatchObject({ pr: '5502', reviewed: true });
    expect(retried.reviewInputs).toHaveLength(1);
    expect(readWaiverEvents(ledger).filter((e) => e.uses === 1)).toHaveLength(2);
    expect(existsSync(join(dir, `pr-5502-${HEAD_NORMAL.slice(0, 12)}.json`))).toBe(true);

    // 3) Edge E1: a completed extra re-review without OP over-cap reuse still refuses subsequent retries on the same head.
    const duplicate = harness();
    const dupOut = await runSelfReviewCliCommand(['5502'], { ...opts, reviewerMix: null }, duplicate.deps);
    expect(dupOut.results[0]).toMatchObject({ refusal: 'cap-refused' });
    expect(duplicate.reviewInputs).toHaveLength(0);

    // Non-allowlisted PR past r5 still refuses as waiver-needed.
    for (let i = 0; i < 5; i += 1) {
      const head = String(i + 1).repeat(40);
      writeFileSync(join(dir, `prior-5599-${head.slice(0, 12)}.json`), JSON.stringify({ pr: '5599', headCommit: head, reviewed: true }));
    }
    const disallowed = harness({ prUrl: 'https://github.com/joosung80/elanous-agent/pull/5599' });
    const disOut = await runSelfReviewCliCommand(['5599'], { ...OPTS, json: true }, disallowed.deps);
    expect(disOut.results[0]).toMatchObject({ pr: '5599', refusal: 'waiver-needed' });
    expect(JSON.parse(readFileSync(claim, 'utf8')).pr).toBe('5502');
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = previous;
    if (previousTraffic === undefined) delete process.env.ELANOUS_TRAFFIC_SIGNAL;
    else process.env.ELANOUS_TRAFFIC_SIGNAL = previousTraffic;
    rmSync(root, { recursive: true, force: true });
  }
});
