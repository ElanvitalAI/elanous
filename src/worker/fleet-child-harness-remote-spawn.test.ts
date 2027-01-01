// CHILD-HARNESS-BATCH-REMOTE-SPAWN-2 — focused regression for the HQ side of a placed child-harness batch: the production
// SSH adapter (liveBatchRemote) with only the ssh binary faked. Remote CHILD_RESULT · lease heartbeats · process stop ·
// HQ receipt of a salvaged push · a receipt above the 16 MiB inline limit arrives as an HQ artifact path (-6).
import { afterEach, expect, test, vi } from 'bun:test';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { endAfterSalvage, salvagePush, type SalvagePushOps } from './capsule-salvage-push.js';
import { loadFleetBatchPolicy, runFleetBatch, type BatchEnvelope } from './fleet-batch.js';
import { liveBatchRemote } from './fleet-batch-remote.js';
import { withRemoteBatchRunRecord } from './fleet-batch-run-record.js';
import { loadRunLedger } from '../self-implement/run-ledger.js';
import { loadFleetPoolPolicy } from './fleet-pool.js';
import { setTestStateRoot } from '../nexus/paths.js';

const ORIGIN = 'https://example.invalid/fleet/repo.git';
const roots: string[] = [];
const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), 'fleet-remote-receipt-')); roots.push(d); return d; };
afterEach(() => {
  vi.useRealTimers();
  setTestStateRoot(null);
  for (const d of roots.splice(0)) rmSync(d, { recursive: true, force: true });
});

type Reply = { readonly code: number | null; readonly stdout?: Buffer | string; readonly stderr?: string } | 'hold';
interface FakeCall { readonly host: string; readonly kind: 'probe' | 'run'; readonly goal: unknown; readonly signal?: AbortSignal }

/** The ssh binary: probe scripts answer from the plan, a run script reads its goal line, counts heartbeat lines, and replies. */
function fakeSsh(plan: (call: FakeCall) => Reply, log: { calls: string[]; beats: number; stops: string[] }) {
  return (argv: readonly string[], signal?: AbortSignal): ChildProcessWithoutNullStreams => {
    const host = argv[argv.length - 2]!;
    const kind = /command -v|git fetch/.test(argv[argv.length - 1]!) ? 'probe' : 'run';
    log.calls.push(`${kind}:${host}`);
    const out = new PassThrough();
    const err = new PassThrough();
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: out, stderr: err }) as
      unknown as ChildProcessWithoutNullStreams;
    let closed = false;
    const close = (code: number | null, stdout: Buffer | string = '', stderr = ''): void => {
      if (closed) return;
      closed = true;
      let open = 2;
      const ended = (): void => { if (--open === 0) child.emit('close', code, null); };
      out.once('end', ended);
      err.once('end', ended);
      const bytes = Buffer.from(stdout);
      // Split inside the first multi-byte character, then 64 KiB slices: the saved receipt must be byte-exact.
      const first = bytes.indexOf(0xc3) + 1;
      let at = 0;
      if (first > 0) { out.write(bytes.subarray(0, first)); at = first; }
      for (; at < bytes.length; at += 65536) out.write(bytes.subarray(at, at + 65536));
      out.end();
      err.end(stderr);
    };
    (child as unknown as { kill: () => boolean }).kill = () => { close(null); return true; };
    // node's spawn({ signal }) kills the child and emits an AbortError before close.
    signal?.addEventListener('abort', () => {
      if (closed) return;
      log.stops.push(`${host}:${String(signal.reason)}`);
      child.emit('error', Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }));
      close(null);
    }, { once: true });
    const answer = (goal: unknown): void => {
      const reply = plan({ host, kind, goal, ...(signal ? { signal } : {}) });
      if (reply !== 'hold') setTimeout(() => close(reply.code, reply.stdout, reply.stderr), 0);
    };
    if (kind === 'probe') answer(null);
    else {
      let buffered = '';
      let goal: unknown;
      child.stdin.on('data', (chunk: Buffer) => {
        buffered += chunk.toString();
        for (let nl = buffered.indexOf('\n'); nl >= 0; nl = buffered.indexOf('\n')) {
          const line = buffered.slice(0, nl);
          buffered = buffered.slice(nl + 1);
          if (goal === undefined) { goal = JSON.parse(line); answer(goal); } else if (line === '') log.beats++;
        }
      });
    }
    return child;
  };
}

const receipt = (id: string, summary: string, extra: Partial<BatchEnvelope> = {}): string => JSON.stringify({
  plan: { kind: 'child-harness' },
  envelopes: [{ id, goal: 'Build feature', lane: `lane:${id}`, workerId: 'remote-child', state: 'done', summary, left: [], ...extra }],
});
const newLog = () => ({ calls: [] as string[], beats: 0, stops: [] as string[] });
const goal = { id: 'CELL-1', cellId: 'CELL-1', goal: 'Build feature' };

test('HQ records the lease sent through the real SSH adapter', async () => {
  const root = tmp();
  let command = '';
  const ssh = fakeSsh(() => ({ code: 0, stdout: receipt('CELL-1', 'Completed') }), newLog());
  const remote = liveBatchRemote(ORIGIN, 60_000, { artifactRoot: join(root, 'artifacts'), exec: (argv, signal) => {
    command = argv.at(-1)!;
    return ssh(argv, signal);
  } }, { runId: 'batch-lease-test' });
  const wrapped = withRemoteBatchRunRecord(remote, { runId: 'batch-lease-test', originHost: 'hq', ledgerDir: root });
  const result = await wrapped.run('worker-a', goal);
  expect(result.state).toBe('finished');
  const rows = loadRunLedger('batch-lease-test', root)!;
  expect(rows.length).toBe(1);
  const lease = rows[0]!.data.lease;
  expect(typeof lease).toBe('string');
  expect(command).toContain('ELANOUS_FLEET_BATCH_DISPATCH_LEASE=');
  expect(command).toContain(lease as string);
});

test('remote CHILD_RESULT: the worker gets the goal without the HQ cell claim and the receipt returns inline', async () => {
  const root = tmp();
  const log = newLog();
  const goals: unknown[] = [];
  const remote = liveBatchRemote(ORIGIN, 60_000, { artifactRoot: join(root, 'artifacts'), exec: fakeSsh(({ goal: g }) => {
    goals.push(g);
    return { code: 0, stdout: receipt('CELL-1', 'built\nCHILD_RESULT CELL-1 pr=41 head=abcdef012345', { outputPr: 'example/project#41' }) };
  }, log) });
  expect(await remote.run('worker-a', goal)).toEqual({ state: 'finished', envelope: {
    id: 'CELL-1', goal: 'Build feature', lane: 'lane:CELL-1', workerId: 'remote-child', state: 'done',
    summary: 'built\nCHILD_RESULT CELL-1 pr=41 head=abcdef012345', outputPr: 'example/project#41', left: [],
  } });
  expect(log.calls).toEqual(['run:worker-a']);
  expect(goals).toEqual([[{ id: 'CELL-1', goal: 'Build feature' }]]);
  expect(existsSync(join(root, 'artifacts'))).toBe(false);
});

test('a remote process failure cannot turn a printed done receipt into success', async () => {
  const run = async (code: number, state: BatchEnvelope['state']) => {
    const remote = liveBatchRemote(ORIGIN, 60_000, { artifactRoot: join(tmp(), 'artifacts'),
      exec: fakeSsh(() => ({ code, stdout: receipt('CELL-1', 'child result', { state }), stderr: 'error: cleanup failed' }), newLog()) });
    return remote.run('worker-a', goal);
  };
  const success = await run(0, 'done');
  const failed = await run(1, 'done');
  const refused = await run(1, 'refused');
  expect(success.state === 'finished' && success.envelope.state).toBe('done');
  expect(failed.state === 'finished' && [failed.envelope.state, failed.envelope.summary]).toEqual([
    'failed', 'worker batch exited 1 after reporting done',
  ]);
  expect(refused.state === 'finished' && refused.envelope.state).toBe('refused');
});

test('empty, broken and unknown remote answers never become completed work', async () => {
  for (const stdout of ['', '{broken', receipt('CELL-1', 'uncertain').replace('"state":"done"', '"state":"unknown"')]) {
    const remote = liveBatchRemote(ORIGIN, 60_000, { artifactRoot: join(tmp(), 'artifacts'),
      exec: fakeSsh(() => ({ code: 0, stdout }), newLog()) });
    const answer = await remote.run('worker-a', goal);
    expect(answer.state === 'finished' && answer.envelope.state).toBe('failed');
  }
  const disconnected = liveBatchRemote(ORIGIN, 60_000, { artifactRoot: join(tmp(), 'artifacts'),
    exec: fakeSsh(() => ({ code: 255 }), newLog()) });
  expect((await disconnected.run('worker-a', goal)).state).toBe('lost');
});

test('lease heartbeats: one stdin newline per policy tick while the claim renews · a refused renewal ends the attempt as lost', async () => {
  vi.useFakeTimers();
  const log = newLog();
  const remote = liveBatchRemote(ORIGIN, 600_000, { artifactRoot: join(tmp(), 'artifacts'), exec: fakeSsh(() => 'hold', log) });
  let renewals = 0;
  const run = remote.run('worker-a', goal, undefined, () => ++renewals < 3);
  const tickMs = loadFleetPoolPolicy().tickS * 1000;
  for (let i = 0; i < 3; i++) {
    vi.advanceTimersByTime(tickMs);
    for (let j = 0; j < 5; j++) await Promise.resolve();
  }
  vi.useRealTimers();
  expect(await run).toEqual({ state: 'lost', detail: 'worker connection closed' });
  expect([renewals, log.beats]).toEqual([3, 2]);
});

test('process stop: an aborted batch kills the ssh child, holds the claim one lease, then reads stopped', async () => {
  const log = newLog();
  const waits: number[] = [];
  const abort = new AbortController();
  const out = await runFleetBatch({
    goals: [goal], kind: 'child-harness', signal: abort.signal,
    host: { hostname: 'hq', totalRamMb: 4096, freeRamMb: 0, cpus: 4, load1: 4 }, hqHost: 'hq', hqIdentity: 'hq',
    byHost: { hq: { idle: 9, working: 0 }, 'worker-a': { idle: 3, working: 0 } },
    policy: loadFleetBatchPolicy(),
    sleep: async (ms) => { waits.push(ms); },
    fleet: {
      async spawn() { throw new Error('HQ must never spawn'); },
      async collect() { throw new Error('HQ must never collect'); },
      async stop() { throw new Error('HQ must never stop a local child'); },
    },
    cellDoor: { claim: () => ({ ok: true }), bind() {}, release() {} },
    remote: liveBatchRemote(ORIGIN, 60_000, { artifactRoot: join(tmp(), 'artifacts'), exec: fakeSsh(({ kind }) => {
      if (kind === 'probe') return { code: 0 };
      abort.abort('operator stop');
      return 'hold';
    }, log) }),
  });
  expect(log.calls).toEqual(['probe:worker-a', 'run:worker-a']);
  expect(log.stops).toEqual(['worker-a:operator stop']);
  expect(waits).toEqual([90_000]);
  expect(out.envelopes.map((e) => [e.state, e.summary])).toEqual([
    ['stopped', 'worker-a lease expired: The operation was aborted · batch stopped'],
  ]);
});

test('HQ salvage/push: a salvaged remote capsule keeps its draft PR through HQ when the receipt spills to an artifact', async () => {
  const root = tmp();
  const pushed: string[] = [];
  const ops: SalvagePushOps = {
    git(args) {
      if (args[0] === 'status') return pushed.length ? '' : ' M src/feature.ts\n';
      if (args[0] === 'rev-list') return '1\n';
      if (args[0] === 'symbolic-ref') return 'origin/main\n';
      if (args[0] === 'push') pushed.push(args.join(' '));
      return '';
    },
    openDraftPr: () => 'https://example.invalid/project/pull/77',
  };
  const end = { state: 'blocked' as const, turns: 3, sessionId: null, reply: `${'progress line\n'.repeat(600)}stopped at the tool budget`, reason: 'tool budget' };
  const salvaged = endAfterSalvage(end, salvagePush({ id: 'cap-1', goal: 'Build feature', baseSha: 'a'.repeat(40), end,
    policy: { remote: 'origin', branchPrefix: 'capsule/', titlePrefix: 'capsule salvage:' }, ops }));
  const stdout = receipt('CELL-1', salvaged.reply, { state: 'failed', outputPr: 'example/project#77' });
  const remote = liveBatchRemote(ORIGIN, 60_000, { artifactRoot: join(root, 'artifacts'), inlineMaxBytes: 4096,
    exec: fakeSsh(() => ({ code: 0, stdout }), newLog()) });
  const out = await remote.run('worker-a', goal);
  if (out.state !== 'finished') throw new Error('expected a finished receipt');
  expect(pushed).toEqual(['push -q origin HEAD:refs/heads/capsule/cap-1']);
  expect([out.envelope.state, out.envelope.outputPr, out.envelope.summary.split('\n')]).toEqual(['failed', 'example/project#77', [
    `remote receipt (${Buffer.byteLength(stdout)} bytes) exceeded the 4096-byte inline limit · artifact ${out.envelope.artifactPath}`,
    'https://example.invalid/project/pull/77',
  ]]);
  expect(readFileSync(out.envelope.artifactPath!, 'utf8')).toBe(stdout);
});

test('artifact output above 16 MiB: the shipped inline limit spills the whole receipt under the nexus root (0700 dir · 0600 file)', async () => {
  const state = tmp();
  setTestStateRoot(state);
  const big = `${'x'.repeat(16 * 1024 * 1024)}é\nCHILD_RESULT CELL-1 pr=41 head=abcdef012345`;
  const stdout = receipt('CELL-1', big, { outputPr: 'example/project#41' });
  const remote = liveBatchRemote(ORIGIN, 60_000, { exec: fakeSsh(() => ({ code: 0, stdout }), newLog()) });
  const out = await remote.run('worker-a', goal);
  if (out.state !== 'finished') throw new Error('expected a finished receipt');
  const path = out.envelope.artifactPath!;
  expect(path.startsWith(join(state, 'nexus', 'fleet-result-artifacts', 'result-'))).toBe(true);
  expect(path.endsWith('/receipt.json')).toBe(true);
  expect(readFileSync(path).equals(Buffer.from(stdout))).toBe(true);
  expect([statSync(path).mode & 0o777, statSync(join(path, '..')).mode & 0o777]).toEqual([0o600, 0o700]);
  expect([out.envelope.state, out.envelope.outputPr, out.envelope.summary.split('\n')]).toEqual(['done', 'example/project#41', [
    `remote receipt (${Buffer.byteLength(stdout)} bytes) exceeded the 16777216-byte inline limit · artifact ${path}`,
    'CHILD_RESULT CELL-1 pr=41 head=abcdef012345',
  ]]);
}, 60_000);

test('a spilled receipt that is not this goal\'s, or one past the artifact cap, fails without redispatch and leaves no artifact', async () => {
  const root = join(tmp(), 'artifacts');
  const wrong = liveBatchRemote(ORIGIN, 60_000, { artifactRoot: root, inlineMaxBytes: 1024,
    exec: fakeSsh(() => ({ code: 0, stdout: receipt('OTHER', 'y'.repeat(4096)) }), newLog()) });
  const capped = liveBatchRemote(ORIGIN, 60_000, { artifactRoot: root, inlineMaxBytes: 1024, artifactMaxBytes: 2048,
    exec: fakeSsh(() => ({ code: 0, stdout: receipt('CELL-1', 'z'.repeat(4096)) }), newLog()) });
  const a = await wrong.run('worker-a', goal);
  const b = await capped.run('worker-a', goal);
  expect([a.state, a.state === 'finished' ? [a.envelope.state, a.envelope.summary] : null]).toEqual(['finished',
    ['failed', 'worker batch exited 0 without a valid receipt']]);
  expect([b.state, b.state === 'finished' ? [b.envelope.state, b.envelope.summary] : null]).toEqual(['finished',
    ['failed', 'remote receipt exceeded the 2048-byte artifact cap — refused']]);
  expect(readdirSync(root)).toEqual([]);
});

test('artifacts older than the keep window are swept when the next receipt spills', async () => {
  const root = join(tmp(), 'artifacts');
  mkdirSync(join(root, 'result-old'), { recursive: true });
  mkdirSync(join(root, 'result-recent'), { recursive: true });
  const old = new Date(Date.now() - 8 * 24 * 3600 * 1000);
  utimesSync(join(root, 'result-old'), old, old);
  const remote = liveBatchRemote(ORIGIN, 60_000, { artifactRoot: root, inlineMaxBytes: 1024,
    exec: fakeSsh(() => ({ code: 0, stdout: receipt('CELL-1', `${'w'.repeat(4096)}\nCHILD_RESULT CELL-1 pr=41 head=abcdef012345`) }), newLog()) });
  const out = await remote.run('worker-a', goal);
  if (out.state !== 'finished') throw new Error('expected a finished receipt');
  const left = readdirSync(root).sort();
  expect(left.length).toBe(2);
  expect(left).toContain('result-recent');
  expect(left).not.toContain('result-old');
});

test('union verb keeps its new aggregate base and CODE receipt through the live remote transport', async () => {
  const base = 'b'.repeat(40); const head = 'c'.repeat(40);
  const code = { kind: 'CODE' as const, branch: 'member/verify', base, head, files: ['verify.txt'],
    tests: { head, command: 'bun test changed.test.ts', exitCode: 0, receipt: 'PASS' } };
  let sent: unknown;
  const remote = liveBatchRemote(ORIGIN, 60_000, { artifactRoot: join(tmp(), 'artifacts'), exec: fakeSsh(call => {
    if (call.kind === 'probe') return { code: 0, stdout: base };
    sent = call.goal;
    return { code: 0, stdout: receipt('verify-unit', 'verified', { code, pid: 123 }) };
  }, newLog()) }, { implementBase: 'a'.repeat(40) });
  expect(await remote.ready('worker-a')).toBe(true);
  const received = await remote.run('worker-a', { id: 'verify-unit', goal: 'verify combined change', verb: 'verify', deliverable: 'code', base });
  expect(sent).toEqual([{ id: 'verify-unit', goal: 'verify combined change', verb: 'verify', deliverable: 'code', base }]);
  expect(received.state === 'finished' && received.envelope.code).toEqual(code);
});
