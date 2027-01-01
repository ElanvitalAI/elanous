import { compositionHoldPath, readCompositionHold } from '../land-graph/train/composition-hold.js';
import * as live from '../land-graph/train/live.js';
import * as body from '../land-graph/train/body.js';
import { simCli } from '../ux-sim/in-process-cli.js';
import { expect, spyOn, test } from 'bun:test';
import { Command } from 'commander';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { appendLedger, acquireLock } from '../land-graph/land-graph.js';
import { pickTrain, parseQueue, type ServeDeps } from '../land-graph/train/queue.js';
import { parseLandTrainPolicy } from '../land-graph/train/plan.js';
import { latestOpCoreRefusals, liveClaimTake, registerLandTrainCommand, trainIdentityPorts } from './land-train-cli.js';

test('live land train plan delegates to the extracted command and keeps invalid PR handling', async () => {
  const land = new Command('land');
  registerLandTrainCommand(land);
  const train = land.commands.find(command => command.name() === 'train');
  const plan = train?.commands.find(command => command.name() === 'plan');
  expect(plan?.options.some(option => option.long === '--json')).toBe(true);
  expect(train?.commands.map(command => command.name())).toEqual(['plan', 'hand-verdict', 'ticket-cause', 'compare', 'shadow', 'urgent', 'status', 'share', 'sisters', 'drop', 'hold', 'must', 'serve', 'resolve', 'main-status', 'intake-facts', 'run']);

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

test('land train hold set/status/rm: the operator door writes <queue>.composition-hold.json and the ledger', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-hold-cli-'));
  const out: string[] = [];
  const previousExitCode = process.exitCode;
  try {
    const ledgerFile = join(root, 'ledger.jsonl');
    const paths = { ledgerFile, stateRoot: root } as never;
    let now = Date.UTC(2026, 11, 17, 5, 0);
    const run = async (...args: string[]) => {
      const land = new Command('land');
      registerLandTrainCommand(land, { paths: () => paths, now: () => now, env: {}, print: (l) => out.push(l) });
      await land.parseAsync(['train', 'hold', ...args], { from: 'user' });
    };
    const file = join(root, 'land-graph', 'train', 'hq-lane.queue.composition-hold.json');
    await run('status', '--json'); expect(JSON.parse(out.pop()!)).toMatchObject({ state: 'none', file });
    await run('set', '--reason', 'inspect rail', '--minutes', '30', '--by', 'OP', '--json');
    expect(JSON.parse(out.pop()!)).toMatchObject({ file, by: 'OP', until: new Date(now + 30 * 60_000).toISOString() });
    await run('status', '--json'); expect(JSON.parse(out.pop()!)).toMatchObject({ state: 'held', reason: 'inspect rail' });
    now += 31 * 60_000;                                                   // the timeout: held → none with no command
    await run('status', '--json'); expect(JSON.parse(out.pop()!)).toMatchObject({ state: 'none' });
    await run('set', '--reason', 'again', '--minutes', '10', '--json'); out.pop();
    await run('rm', '--json'); expect(JSON.parse(out.pop()!)).toMatchObject({ removed: true });
    await run('rm', '--json'); expect(JSON.parse(out.pop()!)).toMatchObject({ removed: false });
    writeFileSync(file, '{oops');
    await run('status', '--json'); expect(JSON.parse(out.pop()!)).toMatchObject({ state: 'INVALID' }); expect(process.exitCode).toBe(1);
    const events = readFileSync(ledgerFile, 'utf8').trim().split('\n').map((l: string) => JSON.parse(l).event);
    expect(events).toEqual(['train.composition-hold-set', 'train.composition-hold-set', 'train.composition-hold-rm']);
  } finally { process.exitCode = previousExitCode ?? 0; rmSync(root, { recursive: true, force: true }); }
});

test('land train hold set refuses an unbounded or reasonless hold', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-hold-cli-bad-'));
  const error = spyOn(console, 'error').mockImplementation(() => {});
  const previousExitCode = process.exitCode;
  try {
    const land = new Command('land');
    registerLandTrainCommand(land, { paths: () => ({ ledgerFile: join(root, 'l.jsonl'), stateRoot: root }) as never, env: {} });
    await land.parseAsync(['train', 'hold', 'set', '--reason', 'x', '--minutes', '99999'], { from: 'user' });
    expect(error.mock.calls[0]?.[0]).toContain('--minutes must be an integer 1..1440');
    expect(process.exitCode).toBe(1);
  } finally { error.mockRestore(); process.exitCode = previousExitCode ?? 0; rmSync(root, { recursive: true, force: true }); }
});

test('manual run stops before resolution on hold or read error and resumes after removal', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-run-hold-'));
  const queue = join(root, 'custom', 'queue');
  const file = queue + '.composition-hold.json';
  const previous = process.exitCode;
  const error = spyOn(console, 'error').mockImplementation(() => {});
  const log = spyOn(console, 'log').mockImplementation(() => {});
  const car = { pr: 1, head: 'a'.repeat(40), files: ['a.ts'], changedLines: 1, priorRefusals: 0, receipt: 'green' };
  const resolveCars = spyOn(live, 'resolveCars').mockResolvedValue({ cars: [car], skipped: [] });
  const ports = spyOn(live, 'livePorts').mockReturnValue({
    mainRatchet: { pin: async () => undefined, allows: () => true }, ledger: () => {},
  } as never);
  const train = spyOn(body, 'runLandTrain').mockResolvedValue({ ...body.emptyTrainResult(), status: 'done' });
  const run = async (...args: string[]) => {
    process.exitCode = 0;
    const land = new Command('land');
    registerLandTrainCommand(land, { paths: () => ({ stateRoot: root, ledgerFile: join(root, 'land-graph/train.jsonl') }) as never,
      env: { LAND_TRAIN_QUEUE: queue } });
    await land.parseAsync(['train', ...args, '--json'], { from: 'user' });
    return process.exitCode;
  };
  try {
    expect(await run('hold', 'set', '--reason', 'inspect', '--minutes', '5')).toBe(0);
    expect(await run('run', '1')).toBe(1);
    expect(error.mock.calls.at(-1)?.[0]).toContain('composition held');
    writeFileSync(file, '{');
    expect(await run('run', '1')).toBe(1);
    expect(error.mock.calls.at(-1)?.[0]).toContain('invalid composition hold');
    for (const until of ['0', '2025-02-30T00:00:00.000Z']) {
      writeFileSync(file, JSON.stringify({ reason: 'inspect', until }));
      expect(await run('run', '1')).toBe(1);
      expect(error.mock.calls.at(-1)?.[0]).toContain('invalid composition hold');
    }
    expect(resolveCars).not.toHaveBeenCalled();
    expect(await run('hold', 'rm')).toBe(0);
    resolveCars.mockImplementationOnce(async () => {
      writeFileSync(file, '{');
      return { cars: [car], skipped: [] };
    });
    expect(await run('run', '1')).toBe(1);
    expect(train).not.toHaveBeenCalled();
    expect(await run('hold', 'rm')).toBe(0);
    expect(await run('run', '1')).toBe(0);
    expect(train.mock.calls[0]?.[0]).toEqual([car]);
  } finally {
    for (const spy of [error, log, resolveCars, ports, train]) spy.mockRestore();
    process.exitCode = previous ?? 0;
    rmSync(root, { recursive: true, force: true });
  }
});

test('CLI hold set and status bootstrap an empty state root with a custom queue', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-empty-'));
  const queue = join(root, 'new', 'queue');
  const run = async (...args: string[]) => {
    const result = await simCli(['--config-dir', root, 'land', 'train', 'hold', ...args, '--json'], {
      mode: 'spawn', stateRoot: root, allowPaths: [['land', 'train', 'hold']], env: { LAND_TRAIN_QUEUE: queue },
    });
    if (result.exitCode !== 0) throw new Error(result.stderr);
    return JSON.parse(result.stdout);
  };
  try {
    expect((await run('set', '--reason', 'inspect', '--minutes', '5')).file).toBe(queue + '.composition-hold.json');
    expect(await run('status')).toMatchObject({ state: 'held', reason: 'inspect' });
    expect(readFileSync(join(root, 'land-graph/train.jsonl'), 'utf8')).toContain('train.composition-hold-set');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('CLI hold set cannot publish between the final claim read and take', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-hold-race-'));
  const queue = join(root, 'queue');
  const set = () => simCli(['--config-dir', root, 'land', 'train', 'hold', 'set', '--reason', 'inspect', '--minutes', '5', '--json'], {
    mode: 'spawn', stateRoot: root, allowPaths: [['land', 'train', 'hold']], env: { LAND_TRAIN_QUEUE: queue },
  });
  try {
    const release = acquireLock(root, Date.now(), undefined, 'claim.lock');
    if (!release) throw new Error('could not reserve claim');
    try {
      expect(readCompositionHold(compositionHoldPath(queue))).toBeNull();
      const busy = await set();
      expect(busy.exitCode).toBe(1);
      expect(busy.stderr).toContain('claim lock busy');
      expect(readCompositionHold(compositionHoldPath(queue))).toBeNull();
    } finally { release(); }
    expect((await set()).exitCode).toBe(0);
    expect(readCompositionHold(compositionHoldPath(queue))?.reason).toBe('inspect');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('train status keeps one refusal per PR and clears it after boarding', () => {
  const skip = { event: 'train.green-intake-skip', pr: 48090, head: 'aaaaaaaaaaaa', why: 'round-cap', opCoreRefused: 'missing stamp' };
  const changed = { ...skip, opCoreRefused: 'a FAIL is not before the stamp', why: 'review-fail' };
  const tail = [skip, skip, changed, { ...skip, pr: 48626 }, { event: 'train.green-intake', pr: 48626 }]
    .map(row => JSON.stringify(row)).join('\n');
  expect(latestOpCoreRefusals(tail + '\n{')).toEqual([
    { pr: skip.pr, head: skip.head, why: changed.why, opCoreRefused: changed.opCoreRefused },
  ]);
});
