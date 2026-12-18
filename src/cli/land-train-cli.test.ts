import { expect, spyOn, test } from 'bun:test';
import { Command } from 'commander';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { appendLedger, acquireLock } from '../land-graph/land-graph.js';
import { pickTrain, parseQueue, type ServeDeps } from '../land-graph/train/queue.js';
import { parseLandTrainPolicy } from '../land-graph/train/plan.js';
import { liveClaimTake, registerLandTrainCommand, trainIdentityPorts } from './land-train-cli.js';

test('live land train plan delegates to the extracted command and keeps invalid PR handling', async () => {
  const land = new Command('land');
  registerLandTrainCommand(land);
  const train = land.commands.find(command => command.name() === 'train');
  const plan = train?.commands.find(command => command.name() === 'plan');
  expect(plan?.options.some(option => option.long === '--json')).toBe(true);
  expect(train?.commands.map(command => command.name())).toEqual(['plan', 'status', 'drop', 'serve', 'resolve', 'run']);

  const error = spyOn(console, 'error').mockImplementation(() => {});
  const previousExitCode = process.exitCode;
  try {
    await land.parseAsync(['train', 'plan', 'not-a-pr'], { from: 'user' });
    expect(error).toHaveBeenCalledWith('land train plan: PR numbers required (eln land train run 123 456 …)');
    expect(process.exitCode).toBe(1);
  } finally {
    error.mockRestore();
    process.exitCode = previousExitCode ?? 0;
  }
});

test('serve identity ports use the train checkout and propagate unreadable results', () => {
  const calls: unknown[][] = [];
  const ports = trainIdentityPorts({
    liveReviewSettled: (stateRoot, repo) => {
      calls.push(['review', stateRoot, repo]);
      return (_pr, head) => head === 'unreadable' ? null : head === 'settled';
    },
    liveSameReceiptIdentity: repo => {
      calls.push(['identity', repo]);
      return (_pr, oldHead, newHead) => oldHead === 'old' && newHead === 'same';
    },
  }, { stateRoot: '/state', repo: '/train-checkout' });
  expect(calls).toEqual([['review', '/state', '/train-checkout'], ['identity', '/train-checkout']]);
  expect(ports.reviewSettled(1, 'settled')).toBe(true);
  expect(ports.reviewSettled(1, 'unreadable')).toBeNull();
  expect(ports.sameIdentity(1, 'old', 'same')).toBe(true);
  expect(ports.sameIdentity(1, 'old', 'unknown')).toBe(false);
});

test('compose rechecks the single lane at the atomic take boundary', async () => {
  const policy = parseLandTrainPolicy(readFileSync(new URL('../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
  const cars = [1, 2].map(pr => ({ pr, head: String(pr).repeat(40), files: [`src/${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: 'GREEN' }));
  let lines = parseQueue('1\n2');
  const rows: Record<string, unknown>[] = [];
  const root = mkdtempSync(join(tmpdir(), 'train-compose-'));
  const deps: ServeDeps = {
    queue: { read: () => lines, take: (prs: readonly number[]) => { lines = lines.filter(x => !prs.includes(x.pr)); }, requeue: () => {} },
    resolve: async () => ({ cars, skipped: [] }), ledger: (r: Record<string, unknown>) => { rows.push(r); },
    runTrain: async () => { throw new Error('unused'); }, wait: async () => {},
    claimTake: liveClaimTake(root),
  };
  try {
    appendLedger(root, { at: new Date().toISOString(), mode: 'live', event: 'landing', pr: 1, head: '1'.repeat(40) });
    expect((await pickTrain(deps, policy, new Set(), new Set())).map(c => c.pr)).toEqual([2]);
    expect(lines.map(x => x.pr)).toEqual([1]);
    expect(rows).toEqual([
      { event: 'train.intake-skip', skipped: [expect.objectContaining({ pr: 1 })] },
      { event: 'train.take', prs: [2] },
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('live claim lock excludes an in-flight head and release makes it boardable', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-claim-'));
  const head = 'a'.repeat(40);
  const cars = [1, 2].map(pr => ({ pr, head, files: [`src/${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: 'GREEN' }));
  const row = (event: 'landing' | 'refused') => appendLedger(root, { at: new Date().toISOString(), mode: 'live', event, pr: 1, head });
  try {
    row('landing');
    let taken: number[] = [];
    const claim = liveClaimTake(root);
    claim(cars, accepted => { taken = accepted.map(c => c.pr); });
    expect(taken).toEqual([2]);
    row('refused');
    claim(cars, accepted => { taken = accepted.map(c => c.pr); });
    expect(taken).toEqual([1, 2]);
    // TRAIN-QUEUE-RESOLUTION-CLAIM-BUSY: a running land tick (tick.lock) no longer blocks the take — only the short claim lock does
    const tick = acquireLock(root)!;
    taken = [];
    try { claim(cars, accepted => { taken = accepted.map(c => c.pr); }); expect(taken).toEqual([1, 2]); }
    finally { tick(); }
    const release = acquireLock(root, Date.now(), undefined, 'claim.lock')!;
    taken = [];
    try { liveClaimTake(root, { tries: 1 })(cars, accepted => { taken = accepted.map(c => c.pr); }); expect(taken).toEqual([]); }
    finally { release(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
