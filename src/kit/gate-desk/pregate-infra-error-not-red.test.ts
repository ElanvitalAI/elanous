// PREGATE-INFRA-ERROR-NOT-RED (OP 12-16 · #46892 · #46929 · #46933 · #46913): a pregate whose only failing step measured nothing
// (slot refused · killed compiler · ratchet runner cut at its cap) is an infra outcome — no RED lane dir · desk re-queues elsewhere.
import { expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveGateRemoteSettings } from '../../self-implement/gate-remote.js';
import { dispatchOnce, fileDeskStore, finish, isInfraOutcome, parseJobKinds, requeueBusy, stepWasKilled, submit } from './index.js';
import { buildPregateLightScript, liveRoom, loadPregateRatchet, pregateUnmeasuredWhy, runPregateLightJob } from './live.js';

const HEAD = 'c'.repeat(40);
// Source: 12-16 minim5 changed-tsc.raw (#46892 0646b041 · orphan ledger lock).
const SLOT_REFUSED = [
  'TSC_SLOT waiting kind=affected owner=pregate:621e14d49e95 why="ledger lock busy"',
  'TSC_SLOT refused kind=affected owner=pregate:621e14d49e95 reason=no-free-slot why="ledger lock busy" waited=601s',
  '[tsc-gate] tsgo 못 잼(tsgo slot 없음 — no-free-slot: ledger lock busy) → tsc 로 확정한다.',
].join('\n');
const RATCHET_CAP_SEC = loadPregateRatchet()!.timeoutSec; // Source: graphs/policies/pregate-light.yaml ratchet.timeout_sec

test('an explicit retry gets a fresh two-host timeout budget', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pregate-retry-budget-'));
  try {
    const now = 1_700_000_000_000;
    const kinds = parseJobKinds(readFileSync(join(import.meta.dir, '../../../graphs/policies/job-kinds.yaml'), 'utf8'));
    const store = fileDeskStore(dir, () => now);
    const input = { kind: 'pregate-light', by: 'test', params: { pr: '53992', head: HEAD } };
    const sub = submit(store, kinds, input, now);
    const base = { nowMs: now, runnerHost: 'ctrl', alive: () => true, kill: () => {}, launch: () => process.pid };
    const room = () => [{ host: 'one', free: 1 }, { host: 'two', free: 1 }, { host: 'three', free: 1 }];
    const timeout = { head: HEAD, grade: 'L2', focused: [], steps: [{ name: 'focused', exit: 124 }], failure: 'focused' };
    const fail = (at: number) => {
      const job = store.read(sub.job.key)!;
      const out = runPregateLightJob(job, { stateRoot: dir, seatState: dir, timeoutMs: Number.POSITIVE_INFINITY, ratchet: null, ensureCommit: () => ({ ok: true }), runRemote: () => ({ kind: 'done', rc: 1, stdout: `__GATE_DESK_PREGATE_BEGIN__\n${JSON.stringify(timeout)}\n__GATE_DESK_PREGATE_END__`, stderr: '' }) });
      finish(store, sub.job.key, job.attempt, out as Exclude<typeof out, { busy: string }>, at);
    };
    expect(dispatchOnce(store, kinds, { ...base, room }).launched).toHaveLength(1);
    fail(now + 1000);
    expect(dispatchOnce(store, kinds, { ...base, room, nowMs: now + 2000 }).launched).toHaveLength(1);
    fail(now + 3000);
    expect(store.read(sub.job.key)?.result?.why).toContain('pregate infra-red exhausted');
    expect(submit(store, kinds, { ...input, params: { ...input.params, infra_retry: 'repaired' } }, now + 4000).requeued).toBe(true);
    expect(dispatchOnce(store, kinds, { ...base, room, nowMs: now + 5000 }).launched).toHaveLength(1);
    fail(now + 6000);
    expect(dispatchOnce(store, kinds, { ...base, room, nowMs: now + 7000 }).launched).toHaveLength(1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a pass reads what an owner collected only for a job that no brain could be reached for (COLLECTED-IS-ASKED-LAST)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'collected-asked-last-'));
  try {
    const now = 1_700_000_000_000, kinds = parseJobKinds(readFileSync(join(import.meta.dir, '../../../graphs/policies/job-kinds.yaml'), 'utf8'));
    const store = fileDeskStore(dir, () => now), asked: string[] = [];
    const counted = { ...store, collected: (by: string) => { asked.push(by); return store.collected(by); } };
    const pass = (at: number) => dispatchOnce(counted, kinds, { nowMs: at, runnerHost: 'ctrl', alive: () => true, kill: () => {}, launch: () => process.pid, room: () => [] });
    const ended = (by: string, why: string, solverOutcome?: 'no-brain-road') => {
      const { job } = submit(store, kinds, { kind: 'pregate-light', by, params: { pr: '53992', head: HEAD, for: by } }, now);
      store.write({ ...store.read(job.key)!, status: 'failed', host: 'one', result: { rc: null, why, ...(solverOutcome ? { solverOutcome } : {}) }, endedAt: new Date(now).toISOString() });
      return job;
    };
    ended('measured', 'focused: 1 fail');
    const none = ended('no-brain', 'infra no-brain-road', 'no-brain-road');
    store.setCollected('no-brain', { [none.key]: none.attempt });
    pass(now + 1000);
    expect(new Set(asked)).toEqual(new Set(['no-brain']));
    expect(store.read(none.key)?.status).toBe('failed'); // its owner has the answer: not started again
    store.setCollected('no-brain', {});
    pass(now + 2000);
    expect(store.read(none.key)?.status).toBe('queued'); // nobody took it yet: it goes back
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('explicit retry after two-host timeout exhaustion reruns the same head once', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pregate-exhaust-retry-'));
  try {
    const now = 1_700_000_000_000;
    const kinds = parseJobKinds(readFileSync(join(import.meta.dir, '../../../graphs/policies/job-kinds.yaml'), 'utf8'));
    const store = fileDeskStore(dir, () => now);
    const input = { kind: 'pregate-light', by: 'test', params: { pr: '53992', head: HEAD } };
    const sub = submit(store, kinds, input, now);
    const base = { nowMs: now, runnerHost: 'ctrl', alive: () => true, kill: () => {}, launch: () => process.pid };
    const timeout = { head: HEAD, grade: 'L2', focused: [], steps: [{ name: 'focused', exit: 124 }], failure: 'focused' };
    const run = () => runPregateLightJob(store.read(sub.job.key)!, { stateRoot: dir, seatState: dir, timeoutMs: Number.POSITIVE_INFINITY, ratchet: null, ensureCommit: () => ({ ok: true }), runRemote: () => ({ kind: 'done', rc: 1, stdout: `__GATE_DESK_PREGATE_BEGIN__\n${JSON.stringify(timeout)}\n__GATE_DESK_PREGATE_END__`, stderr: '' }) });
    dispatchOnce(store, kinds, { ...base, room: () => [{ host: 'one', free: 1 }] });
    finish(store, sub.job.key, 1, run() as Exclude<ReturnType<typeof run>, { busy: string }>, now + 1000);
    dispatchOnce(store, kinds, { ...base, nowMs: now + 2000, room: () => [{ host: 'one', free: 1 }, { host: 'two', free: 1 }] });
    finish(store, sub.job.key, 2, run() as Exclude<ReturnType<typeof run>, { busy: string }>, now + 3000);
    expect(store.read(sub.job.key)?.result?.why).toContain('pregate infra-red exhausted');
    expect(submit(store, kinds, input, now + 4000).requeued).toBe(false);
    const retry = { ...input, params: { ...input.params, infra_retry: 'repaired' } };
    expect(submit(store, kinds, retry, now + 5000).requeued).toBe(true);
    expect(submit(store, kinds, retry, now + 5001).requeued).toBe(false);
    const dispatched = dispatchOnce(store, kinds, { ...base, nowMs: now + 6000, room: () => [{ host: 'one', free: 1 }, { host: 'two', free: 1 }] });
    expect(dispatched.launched).toHaveLength(1);
    const running = store.read(sub.job.key)!;
    const green = { head: HEAD, grade: 'L2', focused: [], steps: [{ name: 'focused', exit: 0 }], failure: null };
    const out = runPregateLightJob(running, { stateRoot: dir, seatState: dir, timeoutMs: Number.POSITIVE_INFINITY, ratchet: null, ensureCommit: () => ({ ok: true }), runRemote: () => ({ kind: 'done', rc: 0, stdout: `__GATE_DESK_PREGATE_BEGIN__\n${JSON.stringify(green)}\n__GATE_DESK_PREGATE_END__`, stderr: '' }) });
    expect((out as { rc: number }).rc).toBe(0);
    finish(store, sub.job.key, running.attempt, out as Exclude<typeof out, { busy: string }>, now + 7000);
    expect(store.read(sub.job.key)?.result?.rc).toBe(0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('infra requeue preserves both not-measured and pregate retry markers', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pregate-requeue-markers-'));
  try {
    const now = 1_700_000_000_000;
    const kinds = parseJobKinds(readFileSync(join(import.meta.dir, '../../../graphs/policies/job-kinds.yaml'), 'utf8'));
    const store = fileDeskStore(dir, () => now);
    const sub = submit(store, kinds, { kind: 'pregate-light', by: 'test', params: { pr: '53992', head: HEAD } }, now);
    const base = { nowMs: now, runnerHost: 'ctrl', alive: () => true, kill: () => {}, launch: () => process.pid };
    expect(dispatchOnce(store, kinds, { ...base, room: () => [{ host: 'host-a', free: 1 }] }).launched).toHaveLength(1);
    const running = store.read(sub.job.key)!;
    const failed = finish(store, sub.job.key, running.attempt, {
      rc: null, failed: true, why: 'infra pregate-unmeasured on host-a: missing tool package', solverOutcome: 'not-measured',
    }, now + 1000);
    expect(failed?.status).toBe('failed');
    const report = dispatchOnce(store, kinds, { ...base, nowMs: now + 2000, room: () => [{ host: 'host-b', free: 1 }] });
    expect(report.infraRequeued?.map(({ key }) => key)).toContain(sub.job.key);
    const retried = store.read(sub.job.key)!;
    expect(retried.params.head_move_not_measured).toBe('1');
    expect(retried.params.failed_host).toBe('host-a');
    expect(retried.params.pregate_infra_retry).toBe('1');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

type Step = { name: string; exit: number; signal?: string; sec?: number };
const ok = (name: string): Step => ({ name, exit: 0 });

test('changed-tsc exit 124 is unmeasured unless another step or a TS diagnostic failed', () => {
  expect(pregateUnmeasuredWhy([ok('focused'), { name: 'changed-tsc', exit: 124 }], 'changed-tsc', '', RATCHET_CAP_SEC)).toContain('timeout');
  expect(pregateUnmeasuredWhy([{ name: 'focused', exit: 1 }, { name: 'changed-tsc', exit: 124 }], 'focused', '', RATCHET_CAP_SEC)).toBeNull();
  expect(pregateUnmeasuredWhy([{ name: 'changed-tsc', exit: 124 }], 'changed-tsc', 'src/a.ts(1,1): error TS2322: bad', RATCHET_CAP_SEC)).toBeNull();
  expect(pregateUnmeasuredWhy([{ name: 'changed-tsc', exit: 1 }], 'changed-tsc', 'compiler timed out', RATCHET_CAP_SEC)).toContain('timeout');
  expect(pregateUnmeasuredWhy([{ name: 'focused', exit: 124 }, { name: 'ratchet', exit: 1 }], 'focused', '', RATCHET_CAP_SEC)).toBeNull();
});

test('slot refusal with no TS diagnostic is unmeasured · a TS error keeps the RED', () => {
  const steps = [ok('diff-check'), ok('focused'), { name: 'changed-tsc', exit: 1 }];
  expect(pregateUnmeasuredWhy(steps, 'changed-tsc', SLOT_REFUSED, RATCHET_CAP_SEC)).toContain('no-free-slot');
  expect(pregateUnmeasuredWhy(steps, 'changed-tsc', `${SLOT_REFUSED}\nsrc/a.ts(3,1): error TS7053: Element implicitly has an 'any' type`, RATCHET_CAP_SEC)).toBeNull();
  expect(pregateUnmeasuredWhy(steps, 'changed-tsc', 'src/a.ts(3,1): error TS2322: x', RATCHET_CAP_SEC)).toBeNull();
  expect(pregateUnmeasuredWhy([ok('focused'), { name: 'changed-tsc', exit: 1, signal: 'SIGKILL' }], 'changed-tsc', '', RATCHET_CAP_SEC)).toContain('SIGKILL');
});

test('ratchet runner cut (kill signal) is unmeasured · a ratchet assertion is RED', () => {
  expect(pregateUnmeasuredWhy([ok('focused'), ok('changed-tsc'), { name: 'ratchet', exit: 1, sec: RATCHET_CAP_SEC, signal: 'SIGKILL' }], 'ratchet', '', RATCHET_CAP_SEC)).toContain('killed');
  // r1 #46939: an assertion failure that rounds to the wall — without the kill signal it is RED.
  expect(pregateUnmeasuredWhy([ok('focused'), ok('changed-tsc'), { name: 'ratchet', exit: 1, sec: RATCHET_CAP_SEC }], 'ratchet', '', RATCHET_CAP_SEC)).toBeNull();
  expect(pregateUnmeasuredWhy([ok('focused'), ok('changed-tsc'), { name: 'ratchet', exit: 1, sec: RATCHET_CAP_SEC - 1 }], 'ratchet', '', RATCHET_CAP_SEC)).toBeNull();
  expect(pregateUnmeasuredWhy([ok('focused'), ok('changed-tsc'), { name: 'ratchet', exit: 1, sec: 73 }], 'ratchet', '', RATCHET_CAP_SEC)).toBeNull();
});

test('another failing step keeps the RED (focused failed, then the slot refused)', () => {
  const steps = [ok('diff-check'), { name: 'focused', exit: 1 }, { name: 'changed-tsc', exit: 1 }];
  expect(pregateUnmeasuredWhy(steps, 'focused', SLOT_REFUSED, RATCHET_CAP_SEC)).toBeNull();
  expect(pregateUnmeasuredWhy([ok('focused'), { name: 'changed-tsc', exit: 1 }, { name: 'ratchet', exit: 1, sec: RATCHET_CAP_SEC }], 'changed-tsc', SLOT_REFUSED, RATCHET_CAP_SEC)).toBeNull();
  expect(pregateUnmeasuredWhy([ok('focused')], null, SLOT_REFUSED, RATCHET_CAP_SEC)).toBeNull();
});

test('runPregateLightJob: an unmeasured run is an infra outcome and seals no RED lane dir', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pregate-infra-'));
  try {
    const job = { schema: 1, key: 'pregate-infra', kind: 'pregate-light', by: 'test', params: { pr: '46892', head: HEAD }, status: 'running' as const, attempt: 1, submittedAt: '', queuedAt: '', updatedAt: '', host: 'minim5' };
    const payload = { head: HEAD, grade: 'L2', focused: ['src/a.test.ts'], steps: [ok('diff-check'), ok('focused'), { name: 'changed-tsc', exit: 1 }], focusedRaw: '1 pass', changedTscRaw: SLOT_REFUSED, failure: 'changed-tsc', failureTail: SLOT_REFUSED };
    const result = runPregateLightJob(job, { stateRoot: dir, seatState: dir, timeoutMs: 1_000, ratchet: null, ensureCommit: () => ({ ok: true }), runRemote: () => ({ kind: 'done', rc: 1, stdout: `__GATE_DESK_PREGATE_BEGIN__\n${JSON.stringify(payload)}\n__GATE_DESK_PREGATE_END__`, stderr: '' }) });
    expect('failed' in result && result.failed).toBe(true);
    const why = (result as { why: string }).why;
    expect(why.startsWith('infra pregate-unmeasured on minim5')).toBe(true);
    expect(isInfraOutcome({ status: 'failed', result: { rc: null, why } })).toBe(true);
    const infraReceipt = JSON.parse(readFileSync(join(dir, 'RES', 'evidence', 'PREGATE-INFRA', `46892-${HEAD.slice(0, 12)}-minim5`, 'receipt.json'), 'utf8'));
    expect(infraReceipt.infra_red).toBe(true);
    expect(infraReceipt.reason).toContain('no-free-slot');
    expect(existsSync(join(dir, 'RES', 'evidence', 'PREGATE-RED', `46892-${HEAD.slice(0, 12)}-minim5`))).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('stepWasKilled and pregateUnmeasuredWhy: exit 137/143/signal across all 4 steps, two kills, and real finding + kill', () => {
  expect(stepWasKilled({ exit: 137 })).toBe(true);
  expect(stepWasKilled({ exit: 143 })).toBe(true);
  expect(stepWasKilled({ exit: 1, signal: 'SIGKILL' })).toBe(true);
  expect(stepWasKilled({ exit: 1, signal: 'SIGTERM' })).toBe(true);
  expect(stepWasKilled({ exit: 1 })).toBe(false);
  expect(stepWasKilled({ exit: 0 })).toBe(false);
  expect(stepWasKilled({ exit: 1, signal: 'unknown' })).toBe(false);

  for (const step of ['changed-tsc', 'focused', 'ratchet', 'public-imports'] as const) {
    expect(pregateUnmeasuredWhy([{ name: step, exit: 137 }], step, '', RATCHET_CAP_SEC)).toBeTruthy();
    expect(pregateUnmeasuredWhy([{ name: step, exit: 143 }], step, '', RATCHET_CAP_SEC)).toBeTruthy();
    expect(pregateUnmeasuredWhy([{ name: step, exit: 1, signal: 'SIGKILL' }], step, '', RATCHET_CAP_SEC)).toBeTruthy();
  }

  // Two killed steps in one run are unmeasured.
  expect(pregateUnmeasuredWhy(
    [ok('diff-check'), { name: 'changed-tsc', exit: 137 }, { name: 'ratchet', exit: 137 }],
    'changed-tsc', '', RATCHET_CAP_SEC,
  )).toBeTruthy();
  expect(pregateUnmeasuredWhy(
    [ok('diff-check'), { name: 'focused', exit: 143 }, { name: 'ratchet', exit: 1, signal: 'SIGKILL' }],
    'focused', '', RATCHET_CAP_SEC,
  )).toBeTruthy();

  // Real finding + kill stays RED.
  expect(pregateUnmeasuredWhy(
    [{ name: 'changed-tsc', exit: 137 }], 'changed-tsc', 'src/a.ts(1,1): error TS2322: bad', RATCHET_CAP_SEC,
  )).toBeNull();
  expect(pregateUnmeasuredWhy(
    [{ name: 'focused', exit: 137 }], 'focused', '', RATCHET_CAP_SEC, '(fail) broken test [1.2ms]\n',
  )).toBeNull();
  expect(pregateUnmeasuredWhy(
    [ok('focused'), { name: 'ratchet', exit: 137 }], 'ratchet', '', RATCHET_CAP_SEC, '(fail) ratchet rule [2.0ms]\n',
  )).toBeNull();
  expect(pregateUnmeasuredWhy(
    [{ name: 'focused', exit: 1 }, { name: 'ratchet', exit: 137 }], 'focused', '', RATCHET_CAP_SEC,
  )).toBeNull();
});

test('2-host >= 16 GB free kill cap turns RED on the 2nd >= 16 GB host; < 16 GB host does not count', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pregate-2host-'));
  try {
    const kinds = parseJobKinds(require('node:fs').readFileSync(join(import.meta.dir, '../../../graphs/policies/job-kinds.yaml'), 'utf8'));
    const store = fileDeskStore(dir, () => 1_700_000_000_000);
    const base = { nowMs: 1_700_000_000_000, runnerHost: 'ctrl', alive: () => true, kill: () => {}, launch: () => process.pid };
    const sub = submit(store, kinds, { kind: 'pregate-light', by: 'test', params: { pr: '51652', head: HEAD } }, 1_700_000_000_000);
    const killedRatchet = {
      head: HEAD, grade: 'L2', focused: ['src/a.test.ts'], focusedRaw: '1 pass\n',
      steps: [ok('focused'), ok('changed-tsc'), { name: 'ratchet', exit: 137, sec: 12 }],
      failure: 'ratchet', failureTail: '',
    };
    const runKilled = (job: ReturnType<typeof store.read>) => runPregateLightJob(job!, {
      stateRoot: dir, seatState: dir, timeoutMs: 1_000, ratchet: null, ensureCommit: () => ({ ok: true }),
      runRemote: () => ({ kind: 'done', rc: 137, stdout: `__GATE_DESK_PREGATE_BEGIN__\n${JSON.stringify(killedRatchet)}\n__GATE_DESK_PREGATE_END__`, stderr: '' }),
    });

    // 1st host has < 16 GB free (8 GB): does NOT count toward the 2-host >= 16 GB cap.
    dispatchOnce(store, kinds, { ...base, room: () => [{ host: 'small-1', free: 1, memAvailGb: 8 }] });
    const out1 = runKilled(store.read(sub.job.key));
    expect('failed' in out1 && out1.failed).toBe(true);
    finish(store, sub.job.key, 1, out1 as Exclude<typeof out1, { busy: string }>, 1_700_000_001_000);

    // 2nd host has >= 16 GB free (32 GB): counts as #1.
    const d2 = dispatchOnce(store, kinds, { ...base, nowMs: 1_700_000_002_000, room: () => [{ host: 'small-1', free: 1, memAvailGb: 8 }, { host: 'big-1', free: 1, memAvailGb: 32 }] });
    expect(d2.launched.map((l) => l.host)).toEqual(['big-1']);
    const out2 = runKilled(store.read(sub.job.key));
    expect('failed' in out2 && out2.failed).toBe(true);
    finish(store, sub.job.key, 2, out2 as Exclude<typeof out2, { busy: string }>, 1_700_000_003_000);

    // 3rd host has >= 16 GB free (24 GB): counts as #2 -> becomes RED with reason.
    const d3 = dispatchOnce(store, kinds, { ...base, nowMs: 1_700_000_004_000, room: () => [{ host: 'small-1', free: 1, memAvailGb: 8 }, { host: 'big-1', free: 1, memAvailGb: 32 }, { host: 'big-2', free: 1, memAvailGb: 24 }] });
    expect(d3.launched.map((l) => l.host)).toEqual(['big-2']);
    const out3 = runKilled(store.read(sub.job.key));
    expect('failed' in out3).toBe(false);
    expect((out3 as { rc: number; outTail?: string }).rc).toBe(1);
    expect((out3 as { outTail?: string }).outTail).toContain('ratchet killed on two hosts with >= 16 GB free (big-1, big-2)');
    expect(existsSync(join(dir, 'RES', 'evidence', 'PREGATE-RED', `51652-${HEAD.slice(0, 12)}-big-2`, 'receipt.json'))).toBe(true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

function setupPregateGitRepo(files: Record<string, string>, baseFiles: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'pregate-script-'));
  const repo = join(dir, 'repo');
  const binDir = join(dir, 'bin');
  mkdirSync(repo, { recursive: true });
  mkdirSync(binDir, { recursive: true });
  const git = (args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 'test@invalid']);
  git(['config', 'user.name', 'Test']);
  for (const [rel, content] of Object.entries({ 'README.md': 'base\n', ...baseFiles })) {
    const abs = join(repo, rel);
    mkdirSync(join(abs, '..'), { recursive: true });
    writeFileSync(abs, content, 'utf8');
  }
  git(['add', '.']);
  git(['commit', '-q', '-m', 'init']);
  const mainSha = git(['rev-parse', 'HEAD']);
  git(['update-ref', 'refs/remotes/origin/main', mainSha]);
  git(['checkout', '-q', '-b', 'pr-branch']);
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(repo, rel);
    mkdirSync(join(abs, '..'), { recursive: true });
    writeFileSync(abs, content, 'utf8');
  }
  git(['add', '.']);
  git(['commit', '-q', '-m', 'pr']);
  const head = git(['rev-parse', 'HEAD']);
  return { dir, repo, binDir, head };
}

function runGeneratedPregate(repo: string, binDir: string, bunStub: string) {
  const bunPath = join(binDir, 'bun');
  writeFileSync(bunPath, bunStub, 'utf8');
  chmodSync(bunPath, 0o755);
  const script = buildPregateLightScript(null);
  const res = spawnSync(process.execPath, ['-e', script], {
    cwd: repo,
    encoding: 'utf8',
    env: { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}` },
  });
  return { kind: 'done' as const, rc: res.status ?? 1, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

test('finding 1: generated script focused kill on 2 >= 16 GB hosts returns RED with rc 1 (not ERROR/infra)', () => {
  const { dir, repo, binDir, head } = setupPregateGitRepo({
    'src/foo.ts': 'export const x = 1;\n',
    'src/foo.test.ts': 'import { expect, test } from "bun:test"; test("x", () => expect(1).toBe(1));\n',
  });
  try {
    const remote = runGeneratedPregate(repo, binDir, [
      '#!/usr/bin/env node',
      'const a = process.argv.slice(2);',
      'if (a[0] === "test") process.exit(137);',
      'process.exit(0);',
    ].join('\n'));
    const kinds = parseJobKinds(readFileSync(join(import.meta.dir, '../../../graphs/policies/job-kinds.yaml'), 'utf8'));
    const store = fileDeskStore(dir, () => 1_700_000_000_000);
    const base = { nowMs: 1_700_000_000_000, runnerHost: 'ctrl', alive: () => true, kill: () => {}, launch: () => process.pid };
    const sub = submit(store, kinds, { kind: 'pregate-light', by: 'test', params: { pr: '51799', head } }, 1_700_000_000_000);

    dispatchOnce(store, kinds, { ...base, room: () => [{ host: 'big-1', free: 1, memAvailGb: 32 }] });
    const out1 = runPregateLightJob(store.read(sub.job.key)!, {
      stateRoot: dir, seatState: dir, timeoutMs: 5_000, ratchet: null,
      ensureCommit: () => ({ ok: true }), runRemote: () => remote,
    });
    expect('failed' in out1 && out1.failed).toBe(true);
    finish(store, sub.job.key, 1, out1 as Exclude<typeof out1, { busy: string }>, 1_700_000_001_000);

    dispatchOnce(store, kinds, { ...base, nowMs: 1_700_000_002_000, room: () => [{ host: 'big-1', free: 1, memAvailGb: 32 }, { host: 'big-2', free: 1, memAvailGb: 24 }] });
    const out2 = runPregateLightJob(store.read(sub.job.key)!, {
      stateRoot: dir, seatState: dir, timeoutMs: 5_000, ratchet: null,
      ensureCommit: () => ({ ok: true }), runRemote: () => remote,
    });
    expect('failed' in out2).toBe(false);
    expect((out2 as { rc: number }).rc).toBe(1);
    expect((out2 as { outTail?: string }).outTail).toContain(' · RED · ');
    expect((out2 as { outTail?: string }).outTail).toContain('focused killed on two hosts with >= 16 GB free (big-1, big-2)');
    const receipt = JSON.parse(readFileSync(join(dir, 'RES', 'evidence', 'PREGATE-RED', `51799-${head.slice(0, 12)}-big-2`, 'receipt.json'), 'utf8')) as { status: string };
    expect(receipt.status).toBe('RED');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('finding 2: liveRoom / roomWithFacts keeps stale or future memAvailGb unknown', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pregate-room-facts-'));
  try {
    const nowMs = Date.parse('2026-12-23T01:00:00Z');
    const store = fileDeskStore(dir, () => nowMs);
    const settings = resolveGateRemoteSettings(undefined);
    const mkLaneHost = (host: string) => ({ host, ok: true, why: '', load1: 0, ncpu: 8, capacity: null, active: 0 });
    const mkFact = (host: string, loadAt: string, memAvailGb: number) => ({
      host, hq: false, roles: ['hand'] as const, paid: false, paidApproved: false, health: 'healthy' as const, priority: 0, load1: 0, ncpu: 8, loadAt, memAvailGb, note: null, source: 'default' as const, tags: [] as const,
    });
    const rows = liveRoom('pregate', nowMs, dir, store, undefined, {
      laneHosts: [mkLaneHost('stale-host'), mkLaneHost('future-host'), mkLaneHost('fresh-host')],
      facts: [
        mkFact('stale-host', new Date(nowMs - 60 * 60_000).toISOString(), 64),
        mkFact('future-host', new Date(nowMs + 5 * 60_000).toISOString(), 64),
        { ...mkFact('fresh-host', new Date(nowMs - 5_000).toISOString(), 64), guardian: { capacity: { memTotalGb: 128 } } },
      ],
      settings,
    });
    const byHost = new Map(rows.map((r) => [r.host, r]));
    expect(byHost.get('stale-host')?.memAvailGb).toBeUndefined();
    expect(byHost.get('future-host')?.memAvailGb).toBeUndefined();
    expect(byHost.get('fresh-host')?.memAvailGb).toBe(64);
    expect(byHost.get('fresh-host')?.memTotalGb).toBe(128);
    expect(byHost.get('stale-host')?.memTotalGb).toBeUndefined();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('finding 3: requeueBusy clears hostMemGb so an unmeasured next host does not inherit >= 16 GB', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pregate-busy-mem-'));
  try {
    const kinds = parseJobKinds(readFileSync(join(import.meta.dir, '../../../graphs/policies/job-kinds.yaml'), 'utf8'));
    const store = fileDeskStore(dir, () => 1_700_000_000_000);
    const base = { nowMs: 1_700_000_000_000, runnerHost: 'ctrl', alive: () => true, kill: () => {}, launch: () => process.pid };
    const sub = submit(store, kinds, { kind: 'pregate-light', by: 'test', params: { pr: '51799', head: HEAD } }, 1_700_000_000_000);
    dispatchOnce(store, kinds, { ...base, room: () => [{ host: 'big-1', free: 1, memAvailGb: 32 }] });
    expect(store.read(sub.job.key)?.hostMemGb).toBe(32);

    requeueBusy(store, sub.job.key, 1, 'busy', 1_700_000_001_000);
    expect(store.read(sub.job.key)?.hostMemGb).toBeUndefined();

    const d2 = dispatchOnce(store, kinds, { ...base, nowMs: 1_700_000_002_000, room: () => [{ host: 'unmeasured-1', free: 1 }] });
    expect(d2.launched.map((l) => l.host)).toEqual(['unmeasured-1']);
    expect(store.read(sub.job.key)?.hostMemGb).toBeUndefined();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('finding 4: generated script preserves sim failure as a separate step when bun focused is killed', () => {
  const { dir, repo, binDir, head } = setupPregateGitRepo(
    {
      'src/ux-sim/sim-world/supervisors/demo-scene.ts': 'export const ok = false;\n',
    },
    {
      'src/ux-sim/sim-world/supervisors/demo-scene.ts': 'export const ok = true;\n',
      'src/ux-sim/worlds/packs/supervisors/demo-scene.yaml': 'schema: 1\nscenarios:\n  - { id: DEMO, module: src/ux-sim/sim-world/supervisors/demo-scene.ts }\n',
      'src/ux-sim/sim-world/supervisors/demo-scene.test.ts': 'import { expect, test } from "bun:test"; test("x", () => expect(1).toBe(1));\n',
      'scripts/ratchets/path-required-scenes.ts': '// resolver\n',
    },
  );
  try {
    const remote = runGeneratedPregate(repo, binDir, [
      '#!/usr/bin/env node',
      'const a = process.argv.slice(2);',
      'if (a[0]?.endsWith("path-required-scenes.ts")) { console.log("src/ux-sim/sim-world/supervisors/demo-scene.test.ts"); process.exit(0); }',
      'if (a[1] === "sim" && a[2] === "run") { console.log(JSON.stringify({ schema: "simkit-receipt@1", verdict: "red", totals: { pass: 0, failures: 1 } })); process.exit(1); }',
      'if (a[0] === "test") process.exit(137);',
      'process.exit(0);',
    ].join('\n'));
    const job = { schema: 1, key: 'pregate-sim-fail-bun-kill', kind: 'pregate-light', by: 'test', params: { pr: '51799', head }, status: 'running' as const, attempt: 1, submittedAt: '', queuedAt: '', updatedAt: '', host: 'big-1' };
    const out = runPregateLightJob(job, {
      stateRoot: dir, seatState: dir, timeoutMs: 5_000, ratchet: null,
      ensureCommit: () => ({ ok: true }), runRemote: () => remote,
    });
    expect('failed' in out).toBe(false);
    expect((out as { rc: number }).rc).toBe(1);
    const receipt = JSON.parse(readFileSync(join(dir, 'RES', 'evidence', 'PREGATE-RED', `51799-${head.slice(0, 12)}-big-1`, 'receipt.json'), 'utf8')) as { status: string; steps: Array<{ name: string; exit: number }> };
    expect(receipt.status).toBe('RED');
    expect(receipt.steps.some((s) => s.name === 'focused-sim' && s.exit === 1)).toBe(true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
