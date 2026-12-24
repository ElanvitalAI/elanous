import { expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { debug } from '../../debug/log.js';
import { createGreenIntake } from '../../land-graph/train/green-intake.js';
import { loadLandTrainPolicyFile } from '../../land-graph/train/live.js';
import { parseLandTrainPolicy } from '../../land-graph/train/plan.js';
import { fileQueueStore, greenMark } from '../../land-graph/train/queue.js';
import type { SimWorldScenarioContext } from '../../ux-sim/sim-world/types.js';
import { runLatestRefreshTimeout, simWorldScenarios } from '../../ux-sim/sim-world/supervisors/latest-refresh-timeout-unreadable.js';
import { writePregateReceipt } from '../receipt/index.js';

test('GOAL-LAND-REPAIR-45880: train intake boards a same-head GREEN after a loaded refresh', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-45880-'));
  try {
    const result = await runLatestRefreshTimeout(root, 'timeout', 900_000);
    expect(result.attempts.map(attempt => attempt.timeout)).toEqual([180_000, 200_000]);
    // shipped YAML: wall = stale_max_sec 1200 ⊕ retained_grace_sec 300 (the latest attempt kept the heads) · age 900 s now
    expect(result.wallMs).toBe(1_500_000);
    const left = result.wallMs - 900_000;
    expect(result.prNow(101, result.now + left - 1)?.head).toBe(result.head);
    expect(result.prNow(101, result.now + left)).toBeNull();

    const dir = join(root, 'GREEN');
    const name = '101-222222222222-fixture';
    writePregateReceipt(join(dir, name), { pr: 101, head: result.head, status: 'LIGHT_PASS_NOT_FULL_GATE' });
    utimesSync(join(dir, name, 'receipt.json'), result.now / 1000, result.now / 1000);
    const queue = fileQueueStore(join(root, 'train.queue'));
    const policy = parseLandTrainPolicy(loadLandTrainPolicyFile());
    const readCurrent = () => {
      const pr = result.prNow(101);
      return pr ? { head: pr.head, state: pr.state, draft: pr.draft, roundCap: false } : undefined;
    };
    await createGreenIntake({
      dir, queue, now: () => result.now, ledger: () => {},
      ledgerFile: join(root, 'train.jsonl'),
      readCurrent,
      facts: async () => {
        const pr = readCurrent();
        return new Map(pr ? [[101, pr]] : []);
      },
    }, {
      cap: policy.intake.greenReadmitCap!,
      tickMs: policy.intake.idleSec * 1000,
      windowMs: policy.train.receiptMaxAgeMin * 60_000,
    }).sweep();
    expect(queue.snapshot()).toBe(`101|p1 green-intake head=222222222222 receipt=101-222222222222-fixture${greenMark(result.now)}\n`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('LATEST-REFRESH-TIMEOUT-UNREADABLE · two timeouts leave train intake readable with one warning', async () => {
  const root = mkdtempSync(`${tmpdir()}/latest-refresh-timeout-`);
  const log = spyOn(debug, 'log').mockImplementation(() => {});
  try {
    const ctx = { universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    const warnings = log.mock.calls.filter(([category, event, , opts]) =>
      category === 'gh.governor' && event === 'latest-refresh-timeout' && opts?.level === 'warn');
    expect(warnings).toHaveLength(1);
  } finally {
    log.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
});

test('an incomplete retry keeps the published heads and uses their immutable diff range', async () => {
  const root = mkdtempSync(`${tmpdir()}/latest-refresh-partial-`);
  try {
    const result = await runLatestRefreshTimeout(root, 'partial');
    expect(result.attempts.map(attempt => attempt.refs)).toEqual([2, 1, 1]);
    expect(result.heads).toEqual([result.head, result.head]);
    expect([...new Set(result.diffRanges)]).toEqual([`${result.main}...${result.head}`]);
    expect(result.refreshed.state.lastOkAt).toBe(result.seeded.state.lastOkAt);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('all smaller batches must succeed before publishing the updated heads', async () => {
  const root = mkdtempSync(`${tmpdir()}/latest-refresh-retry-`);
  try {
    const result = await runLatestRefreshTimeout(root, 'success');
    expect(result.attempts.map(attempt => attempt.refs)).toEqual([2, 1, 1]);
    expect(result.heads).toEqual([result.updatedHead, result.updatedHead]);
    expect(result.refreshed.state.lastOkAt).toBeGreaterThan(result.seeded.state.lastOkAt!);
    expect(result.refreshed.state.lastFailure).toBeNull();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
