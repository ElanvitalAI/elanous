// PREGATE-INFRA-ERROR-NOT-RED — a pregate that measured nothing (slot ledger lock busy 601 s on one host) is re-queued by the desk on
// another host and lands a GREEN there; no RED lane dir is sealed for the head on the broken host (12-16 minim5 orphan lock · #46892).
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import { deskRoot, loadPregateRatchet, runJobOnce, runPregateLightJob, type PregateLightRemoteResult } from '../../../kit/gate-desk/live.js';
import type { SimWorldScenario } from '../types.js';

const HEAD = 'd'.repeat(40);
const wrap = (payload: unknown): PregateLightRemoteResult => ({ kind: 'done', rc: 1, stderr: '', stdout: `__GATE_DESK_PREGATE_BEGIN__\n${JSON.stringify(payload)}\n__GATE_DESK_PREGATE_END__` });
const refusal = 'TSC_SLOT refused kind=affected owner=pregate:621e14d49e95 reason=no-free-slot why="ledger lock busy" waited=601s\n';
const focused = { name: 'focused', exit: 0 };
const tsc = { name: 'changed-tsc', exit: 1 };
const ratchet = { name: 'ratchet', exit: 1 };
const beforeRatchet = [focused, { name: 'changed-tsc', exit: 0 }];
const policy = loadPregateRatchet()!;
const cap = policy.timeoutSec;
const compilerKilled = '[tsc-gate] ⛔ 실행 판정 실패 — tsc 실행 실패 (signal=SIGKILL code=undefined status=null)';
const cases = [
  { pr: 5, steps: [focused, tsc], raw: compilerKilled, failure: 'changed-tsc', infra: true },
  { pr: 6, steps: [...beforeRatchet, { ...ratchet, sec: cap, timedOut: true }], raw: '', failure: 'ratchet', infra: true },
  { pr: 7, steps: [...beforeRatchet, { ...ratchet, sec: cap }], raw: '', failure: 'ratchet', infra: false },
  { pr: 8, steps: [focused, tsc], raw: compilerKilled + '\nsrc/a.ts(1,1): error TS2322: incompatible types', failure: 'changed-tsc', infra: false },
  // Orphan lock incidents
  ...[46892, 46929, 46933].map(pr => ({ pr, steps: [focused, tsc], raw: refusal, failure: 'changed-tsc', infra: true })),
  { pr: 1, steps: [focused, { ...tsc, signal: 'SIGKILL' }], raw: '', failure: 'changed-tsc', infra: true },
  { pr: 46913, steps: [...beforeRatchet, { ...ratchet, sec: cap, signal: 'SIGKILL' }], raw: '', failure: 'ratchet', infra: true },
  { pr: 2, steps: [focused, tsc], raw: refusal + 'src/a.ts(1,1): error TS2322: incompatible types', failure: 'changed-tsc', infra: false },
  { pr: 3, steps: [{ name: 'focused', exit: 1 }, tsc], raw: refusal, failure: 'focused', infra: false },
  { pr: 4, steps: [...beforeRatchet, { ...ratchet, sec: cap - 1 }], raw: '', failure: 'ratchet', infra: false },
];
const greenOnHealthy: PregateLightRemoteResult = { ...wrap({
  head: HEAD, grade: 'L2', focused: ['src/x.test.ts'], focusedRaw: ' 3 pass\n 0 fail\n', failure: null,
  steps: [{ name: 'diff-check', exit: 0 }, { name: 'focused', exit: 0 }, { name: 'changed-tsc', exit: 0 }],
}), rc: 0 } as PregateLightRemoteResult;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PREGATE-INFRA-ERROR-NOT-RED',
  title: 'a slot refusal, compiler kill or interrupted ratchet is an infra outcome — re-queued on another host, GREEN there, no RED sealed on the broken host',
  async run(ctx) {
    const kinds = parseJobKinds(readFileSync(join(import.meta.dir, '../../../../graphs/policies/job-kinds.yaml'), 'utf8'));
    const root = mkdtempSync(join(ctx.universeRoot, 'pregate-infra'));
    try {
      const stateRoot = join(root, 'state');
      const seatState = join(root, 'seat-state');
      let nowMs = Date.parse('2026-12-16T02:00:00Z');
      const store = fileDeskStore(deskRoot(stateRoot), () => nowMs);
      const deps = (remote: PregateLightRemoteResult) => ({ execPregateLight: (j: Parameters<typeof runPregateLightJob>[0]) => runPregateLightJob(j, {
        stateRoot, seatState, timeoutMs: 60_000, now: () => nowMs, ratchet: policy, ensureCommit: () => ({ ok: true }), runRemote: () => remote,
      }) });
      const base = { runnerHost: 'controller', alive: () => true, kill: () => {}, launch: () => 4242 };
      const checks: { reason: string; got: unknown; want: unknown }[] = [];
      for (const { pr, steps, raw, failure, infra } of cases) {
        const job = submit(store, kinds, { kind: 'pregate-light', by: 'land-graph-rehome', params: { pr: String(pr), head: HEAD } }, nowMs).job;
        const first = dispatchOnce(store, kinds, { ...base, nowMs, room: () => [{ host: 'host-broken', free: 1 }] });
        const run = runJobOnce(stateRoot, job.key, () => nowMs, deps(wrap({
          head: HEAD, grade: 'L2', focused: ['src/x.test.ts'], steps, failure, changedTscRaw: raw,
          focusedRaw: failure === 'focused' ? '1 fail' : '3 pass',
          failureTail: infra ? raw : 'AssertionError: expected true',
        })));
        const evidence = join(seatState, 'RES', 'evidence');
        const red = join(evidence, 'PREGATE-RED', `${pr}-dddddddddddd-host-broken`);
        const check = (reason: string, got: unknown, want: unknown) => checks.push({ reason: `#${pr} ${failure}: ${reason}`, got, want });
        check('initial host', first.launched.map(l => l.host), ['host-broken']);
        check('runner outcome', [run?.status, run?.result?.rc, run?.result?.why?.startsWith('infra pregate-unmeasured') ?? false],
          infra ? ['failed', null, true] : ['done', 1, false]);
        check('RED evidence', infra ? existsSync(red) : existsSync(join(red, 'receipt.json')), !infra);
        nowMs += 30_000;
        const retry = dispatchOnce(store, kinds, { ...base, nowMs, room: () => [{ host: 'host-broken', free: 1 }, { host: 'host-ok', free: 1 }] });
        check('requeue and host', [retry.infraRequeued?.map(r => r.avoid) ?? [], retry.launched.map(l => l.host)],
          infra ? [['host-broken'], ['host-ok']] : [[], []]);
        if (!infra) continue;
        const green = runJobOnce(stateRoot, job.key, () => nowMs, deps(greenOnHealthy));
        check('one chargeable attempt', [green?.attempt, green?.infraAttempts], [2, 1]);
        check('healthy retry', [green?.status, green?.result?.rc, existsSync(join(evidence, 'PREGATE-GREEN', `${pr}-dddddddddddd-host-ok`, 'receipt.json'))], ['done', 0, true]);
      }
      // r1 #46939 should ②: a head that is unmeasured on every host (OOM · a hang its code makes) is not re-queued forever — after
      // desk.infra_requeue_max it stays failed «infra pregate-unmeasured …» (the requester sees why) and never becomes a RED verdict.
      const HEAD2 = 'e'.repeat(40);
      const job2 = submit(store, kinds, { kind: 'pregate-light', by: 'land-graph-rehome', params: { pr: '46913', head: HEAD2 } }, nowMs).job;
      const cut = wrap({ head: HEAD2, grade: 'L2', focused: ['src/y.test.ts'], focusedRaw: ' 1 pass\n', failure: 'ratchet',
        steps: [{ name: 'focused', exit: 0 }, { name: 'changed-tsc', exit: 0 }, { name: 'ratchet', exit: 1, sec: cap, signal: 'SIGKILL' }] });
      const hosts = ['h1', 'h2', 'h3', 'h4'];
      let runs = 0;
      for (let i = 0; i < hosts.length; i++) {
        nowMs += 30_000;
        const d = dispatchOnce(store, kinds, { ...base, nowMs, room: () => hosts.map((host) => ({ host, free: 1 })) });
        if (!d.launched.some((l) => l.key === job2.key)) break;
        runJobOnce(stateRoot, job2.key, () => nowMs, deps(cut));
        runs++;
      }
      const final2 = store.read(job2.key);
      const red2 = hosts.some((h) => existsSync(join(seatState, 'RES', 'evidence', 'PREGATE-RED', `46913-${HEAD2.slice(0, 12)}-${h}`)));
      checks.push(
        { reason: 'an always-unmeasured head was re-queued past desk.infra_requeue_max', got: [runs, final2?.infraAttempts, final2?.status], want: [3, 2, 'failed'] },
        { reason: 'the exhausted job does not say why (infra pregate-unmeasured)', got: (final2?.result?.why ?? '').startsWith('infra pregate-unmeasured'), want: true },
        { reason: 'an always-unmeasured head became a RED verdict', got: red2, want: false },
      );
      // Reach maxAttempts through the real desk and runner: one unmeasured slot refusal, then a checkout failure.
      // The checkout is outside the product; no desk state or expected counter is injected.
      const limitInput = { kind: 'pregate-light', by: 'land-graph-rehome', params: { pr: '573', head: HEAD } };
      const limitJob = submit(store, kinds, limitInput, nowMs).job;
      const limitFirst = dispatchOnce(store, kinds, { ...base, nowMs, room: () => [{ host: 'limit-broken', free: 1 }] });
      const unmeasured = runJobOnce(stateRoot, limitJob.key, () => nowMs, deps(wrap({
        head: HEAD, grade: 'L2', focused: ['src/x.test.ts'], focusedRaw: '3 pass', steps: [focused, tsc], failure: 'changed-tsc', changedTscRaw: refusal,
      })));
      nowMs += 30_000;
      const limitRetry = dispatchOnce(store, kinds, { ...base, nowMs, room: () => [{ host: 'limit-broken', free: 1 }, { host: 'limit-ok', free: 1 }] });
      const checkoutFailure = runJobOnce(stateRoot, limitJob.key, () => nowMs, { execPregateLight: (j) => runPregateLightJob(j, {
        stateRoot, seatState, timeoutMs: 60_000, now: () => nowMs, ratchet: policy,
        ensureCommit: () => ({ ok: false, why: 'checkout unavailable' }), runRemote: () => greenOnHealthy,
      }) });
      const maxAttempts = kinds.kinds.get('pregate-light')!.maxAttempts;
      checks.push({ reason: 'attempt-limit setup must run the unmeasured job on another host and reach the limit with a non-infra failure',
        got: [limitFirst.launched.map(l => l.host), unmeasured?.status, unmeasured?.result?.why?.startsWith('infra pregate-unmeasured'), limitRetry.launched.map(l => l.host), checkoutFailure?.status, checkoutFailure?.result?.why, checkoutFailure?.attempt, checkoutFailure?.infraAttempts],
        want: [['limit-broken'], 'failed', true, ['limit-ok'], 'failed', 'checkout unavailable', maxAttempts, 1] });
      const resubmitted = submit(store, kinds, limitInput, nowMs);
      checks.push({ reason: 'resubmission at the attempt limit must exclude infra attempts and requeue the same job',
        got: [resubmitted.job.key, resubmitted.requeued, resubmitted.job.status], want: [limitJob.key, true, 'queued'] });
      const limitDispatched = dispatchOnce(store, kinds, { ...base, nowMs, room: () => [{ host: 'limit-ok', free: 1 }] });
      const limitGreen = runJobOnce(stateRoot, limitJob.key, () => nowMs, deps(greenOnHealthy));
      checks.push({ reason: 'resubmission at the attempt limit must dispatch the same job and finish GREEN',
        got: [limitDispatched.launched.map(l => [l.key, l.host]), limitGreen?.status, limitGreen?.result?.rc,
          existsSync(join(seatState, 'RES', 'evidence', 'PREGATE-GREEN', `573-${HEAD.slice(0, 12)}-limit-ok`, 'receipt.json'))],
        want: [[[limitJob.key, 'limit-ok']], 'done', 0, true] });
      for (const c of checks) ctx.recorder.event('done-when', { ...c, pass: JSON.stringify(c.got) === JSON.stringify(c.want) });
      const failed = checks.find((c) => JSON.stringify(c.got) !== JSON.stringify(c.want));
      const message = failed ? `${failed.reason}: expected ${JSON.stringify(failed.want)}, observed ${JSON.stringify(failed.got)}.` : '';
      return failed ? { ok: false, reason: message, diff: message } : { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
