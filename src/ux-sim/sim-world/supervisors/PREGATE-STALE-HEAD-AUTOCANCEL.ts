import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Command } from 'commander';
import { registerJobCommands } from '../../../kit/gate-desk/cli.js';
import { effectiveInstanceRoot } from '../../../instance/resolve.js';
import { capsuleRepoContext } from '../../../loop-agent/v3/scale-dispatch.js';
import { cancel, cancelStaleHeadJobs, dispatchOnce, fileDeskStore, finish, parseJobKinds, submit, type DeskStore, type JobKinds, type PrHeadFacts } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveSubmitAsk } from '../../../kit/gate-desk/live.js';
import { liveGhGovernorPolicy } from '../../../kit/gh-governor/index.js';
import { readOpenPrSnapshot, readOpenPrSnapshotFile, snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import type { SimWorldScenario } from '../types.js';
const repo = resolve(import.meta.dir, '../../../..');
const MIN = 60_000; // 출처: scene unit · one minute in ms
const PR = 48120; // 출처: scene · a PR pushed four times
const PR_MERGED = 48121; // 출처: scene · a PR that landed while its pregate waited
const PR_OTHER = 48122; // 출처: scene · an unrelated open PR at its current head
const sha = (c: string): string => c.repeat(40); // 출처: scene · a full-length head per letter
const [A, B, C, D, M, O] = ['a', 'b', 'c', 'd', 'e', 'f'].map(sha) as [string, string, string, string, string, string];
const T0 = Date.parse('2026-12-19T04:30:00Z'); // 출처: OP 12-19 · 13:30 KST first ask of the scene
const READ_AT = T0 + 20 * MIN; // 출처: scene clock · the open-PR snapshot read after every ask
const PID = 4242; // 출처: scene · the running runner's pid
/** `eln job <args…>` through the shipped command tree — stdout captured (one JSON line with --json). */
async function eln(args: readonly string[], register: (program: Command) => void = registerJobCommands): Promise<Record<string, unknown>> {
  const program = new Command().exitOverride();
  register(program);
  const chunks: string[] = [];
  const write = process.stdout.write.bind(process.stdout);
  (process.stdout as unknown as { write: (c: string | Uint8Array) => boolean }).write = (c) => { chunks.push(String(c)); return true; };
  try { await program.parseAsync(['bun', 'eln', 'job', ...args]); } finally { (process.stdout as unknown as { write: typeof write }).write = write; }
  return JSON.parse(chunks.join('').trim().split('\n').pop() ?? 'null') as Record<string, unknown>;
}
function shippedKinds(repairOn: boolean): JobKinds {
  const kinds = parseJobKinds(readFileSync(join(repo, 'graphs/policies/job-kinds.yaml'), 'utf8'));
  if (repairOn) return kinds;
  const m = new Map(kinds.kinds);
  const { cancelStaleHead: _off, ...rest } = m.get('pregate-light')!;
  m.set('pregate-light', rest);
  return { ...kinds, kinds: m };
}
export async function staleHeadScene(dir: string, opts: { repairOn?: boolean } = {}): Promise<{ observed: Record<string, unknown>; fails: string[] }> {
  const repairOn = opts.repairOn !== false;
  const kinds = shippedKinds(repairOn);
  const fails: string[] = [];
  const observed: Record<string, unknown> = { cancelStaleHead: kinds.kinds.get('pregate-light')?.cancelStaleHead === true };
  const expectEq = (label: string, got: unknown, want: unknown): void => {
    observed[label] = got;
    if (JSON.stringify(got) !== JSON.stringify(want)) fails.push(`${label}: got ${JSON.stringify(got)} want ${JSON.stringify(want)}`);
  };
  let n = 0;
  const fresh = (): DeskStore => fileDeskStore(mkdtempSync(join(dir, `desk-${n++}-`)), () => T0);
  const ask = (s: DeskStore, pr: number, head: string, at: number, by = 'land-graph-rehome', extra: Record<string, string> = {}) =>
    submit(s, kinds, { kind: 'pregate-light', by, params: { pr: String(pr), head, ...extra } }, at).job.key;
  const facts = (heads: Array<[number, string | null]>, at = READ_AT): PrHeadFacts => ({ fetchedAtMs: at, heads: new Map(heads) });
  const killed: number[] = [];
  const tick = (s: DeskStore, prHeads: (() => PrHeadFacts | null) | undefined, at: number, free: number, runnerHost = hostname()) => dispatchOnce(s, kinds, {
    nowMs: at, runnerHost, alive: () => true, kill: (pid) => { killed.push(pid); }, launch: () => PID,
    room: (lane: string) => (lane === 'pregate' ? [{ host: hostname(), free }] : []), // 출처: scene · the guardian's pregate room
    ...(prHeads ? { prHeads } : {}),
  });
  const status = (s: DeskStore, k: string) => s.read(k)?.status;
  const s1 = fresh();
  const kA = ask(s1, PR, A, T0);
  tick(s1, undefined, T0 + MIN, 1); // A starts (one slot)
  const kB = ask(s1, PR, B, T0 + 5 * MIN, 'OP');
  const kC = ask(s1, PR, C, T0 + 8 * MIN);
  const kD = ask(s1, PR, D, T0 + 12 * MIN, 'COS');
  const kO = ask(s1, PR_OTHER, O, T0 + 12 * MIN);
  expectEq('C1 before: A running · B C superseded · D queued', [status(s1, kA), status(s1, kB), status(s1, kC), status(s1, kD)], ['running', 'cancelled', 'cancelled', 'queued']);
  expectEq('C1 before: A running · superseded B C · D queued', [status(s1, kA), status(s1, kB), status(s1, kC), status(s1, kD)], ['running', 'cancelled', 'cancelled', 'queued']);
  const r1 = tick(s1, () => facts([[PR, D], [PR_OTHER, O]]), READ_AT + MIN, 0);
  expectEq('C1 old A B C cancelled · D kept', [status(s1, kA), status(s1, kB), status(s1, kC), status(s1, kD), status(s1, kO)], ['cancelled', 'cancelled', 'cancelled', 'queued', 'queued']);
  expectEq('C1 report: 1 running stale', r1.staleCancelled?.length ?? 0, 1);
  expectEq('C1 by gate-desk · stale-head', [s1.read(kA)?.cancellation?.by, (s1.read(kA)?.cancellation?.why ?? '').split(':')[0]], ['gate-desk', 'stale-head']);
  expectEq('C1 the running runner signalled once', killed, [PID]);
  expectEq('C1 old A stale-cancelled · superseded B C · D kept', [status(s1, kA), status(s1, kB), status(s1, kC), status(s1, kD), status(s1, kO)], repairOn ? ['cancelled', 'cancelled', 'cancelled', 'queued', 'queued'] : ['running', 'cancelled', 'cancelled', 'queued', 'queued']);
  expectEq('C1 report: one stale after supersede', r1.staleCancelled?.length ?? 0, repairOn ? 1 : 0);
  expectEq('C1 by gate-desk · stale-head', [s1.read(kA)?.cancellation?.by, (s1.read(kA)?.cancellation?.why ?? '').split(':')[0]], repairOn ? ['gate-desk', 'stale-head'] : [undefined, '']);
  expectEq('C1 the running runner signalled once', killed, repairOn ? [PID] : []);
  const r1b = tick(s1, () => facts([[PR, D], [PR_OTHER, O]]), READ_AT + 2 * MIN, 0);
  if (repairOn) {
  expectEq('C1 second pass: idempotent', [r1b.staleCancelled?.length ?? 0, killed.length], [0, 1]);
  }
  expectEq('C1 second pass: idempotent', [r1b.staleCancelled?.length ?? 0, killed.length], [0, repairOn ? 1 : 0]);
  const s2 = fresh();
  const kM = ask(s2, PR_MERGED, M, T0);
  tick(s2, undefined, T0 + MIN, 1); // a running old job survives submit-time queued supersession
  const kLanded = ask(s2, PR_MERGED, B, T0, 'judge', { merged: 'true' }); // a judge run of the landed head (allows merged PR heads)
  tick(s2, () => facts([[PR_OTHER, O]]), READ_AT + MIN, 0);
  expectEq('C2 merged PR job cancelled (pr-closed) · landed-head run kept', [status(s2, kM), (s2.read(kM)?.cancellation?.why ?? '').split(':')[0], status(s2, kLanded)], ['cancelled', 'pr-closed', 'queued']);
  {
    const s2 = fresh();
    const kM = ask(s2, PR_MERGED, M, T0);
    const kLanded = ask(s2, PR_MERGED, B, T0, 'judge', { merged: 'true' });
    tick(s2, () => facts([[PR_OTHER, O]]), READ_AT + MIN, 0);
    expectEq('C2 old merged PR job superseded · landed-head run kept', [status(s2, kM), (s2.read(kM)?.cancellation?.why ?? '').split(':')[0], status(s2, kLanded)], ['cancelled', 'superseded', 'queued']);
  }
  const s3 = fresh();
  const k3 = ask(s3, PR, A, T0);
  const r3a = tick(s3, () => null, READ_AT + MIN, 0);
  const r3b = tick(s3, () => { throw new Error('snapshot unreadable'); }, READ_AT + MIN, 0);
  const r3c = tick(s3, undefined, READ_AT + MIN, 0);
  expectEq('C3 unreadable: 0 cancelled', [r3a.staleCancelled?.length ?? 0, r3b.staleCancelled?.length ?? 0, r3c.staleCancelled?.length ?? 0, status(s3, k3)], [0, 0, 0, 'queued']);
  const s4 = fresh();
  const kNew = ask(s4, PR, D, READ_AT + 2 * MIN); // pushed after the snapshot read — the snapshot still shows C
  const kUnknown = ask(s4, PR_OTHER, A, T0);
  tick(s4, () => facts([[PR, C], [PR_OTHER, null]]), READ_AT + 3 * MIN, 0);
  expectEq('C4 newer-than-facts kept · head-unknown kept', [status(s4, kNew), status(s4, kUnknown)], ['queued', 'queued']);
  const target = { slug: 'sim/stale-head' }; // 출처: scene · an isolated repo slug for the snapshot file
  const staleMaxMs = (liveGhGovernorPolicy()?.snapshot.staleMaxSec ?? 0) * 1000; // not-policy: unit conversion
  const doorRoot = (prs: Array<[number, string]>, fetchedAt: number, skipped: number[] = []): string => {
    const root = mkdtempSync(join(dir, `door-${n++}-`));
    const path = snapshotPath(root, target);
    mkdirSync(resolve(path, '..'), { recursive: true });
    writeFileSync(path, JSON.stringify({ v: 1, slug: target.slug, fetchedAt, prs: prs.map(([number, headRefOid]) => ({ number, headRefOid })), skipped: skipped.map((number) => ({ number })) }));
    return root;
  };
  const doorAsk = (s: DeskStore, root: string, pr: number, head: string, at: number, find: (pr: number, h: string) => { dir: string; mtimeMs: number; localRaw: boolean } | null = () => null) =>
    liveSubmitAsk(s, kinds, root, { kind: 'pregate-light', by: 'COS', params: { pr: String(pr), head } }, at, { find, target, kill: () => {} });
  // 12-24: the reader asks GitHub for the list, then reads the files of all pull requests for minutes. A push and a new PR in those minutes are not in it.
  const s5d = fresh(), slow = mkdtempSync(join(dir, `door-${n++}-`)), policy = liveGhGovernorPolicy()!, kOldPush = ask(s5d, PR, A, T0); let clock = READ_AT, kPush = '', kOpened = '';
  tick(s5d, undefined, T0 + MIN, 1); // keep the old running job for snapshot-based cancellation
  readOpenPrSnapshot(target, { stateRoot: slow, now: () => clock, policy, sleep: () => {}, git: () => ({ status: 1, stdout: '', stderr: 'no local copy' }), run: (args) => {
    const reply = (value: unknown) => ({ ok: true, exitCode: 0, stdout: JSON.stringify(value), stderr: '' });
    if (args[0] === 'pr') return reply([{ number: PR, title: 'x', body: '', headRefOid: C, headRefName: 'b', baseRefName: 'main', isDraft: false }]);
    clock += MIN; kPush ||= ask(s5d, PR, D, clock); kOpened ||= ask(s5d, PR_MERGED, M, clock); clock += 2 * MIN;
    return reply({ data: { repository: { [`p${PR}`]: { headRefOid: C, changedFiles: 1, files: { nodes: [{ path: 'src/a.ts' }], pageInfo: { hasNextPage: false } } } } } });
  } });
  const pushed = doorAsk(s5d, slow, PR, D, clock + 1000), opened = doorAsk(s5d, slow, PR_MERGED, M, clock + 2000);
  expectEq('C5 asked while the list was being read → kept · asked before → ended', [readOpenPrSnapshotFile(slow, target)?.prs.length, status(s5d, kPush), status(s5d, kOpened), status(s5d, kOldPush), pushed.staleCancelled.length + opened.staleCancelled.length], [1, 'queued', 'queued', 'cancelled', 1]);
  {
    const s5d = fresh(), slow = mkdtempSync(join(dir, `door-${n++}-`)), kOldPush = ask(s5d, PR, A, T0); let clock = READ_AT, kPush = '', kOpened = '';
    readOpenPrSnapshot(target, { stateRoot: slow, now: () => clock, policy, sleep: () => {}, git: () => ({ status: 1, stdout: '', stderr: 'no local copy' }), run: (args) => {
      const reply = (value: unknown) => ({ ok: true, exitCode: 0, stdout: JSON.stringify(value), stderr: '' });
      if (args[0] === 'pr') return reply([{ number: PR, title: 'x', body: '', headRefOid: C, headRefName: 'b', baseRefName: 'main', isDraft: false }]);
      clock += MIN; kPush ||= ask(s5d, PR, D, clock); kOpened ||= ask(s5d, PR_MERGED, M, clock); clock += 2 * MIN;
      return reply({ data: { repository: { [`p${PR}`]: { headRefOid: C, changedFiles: 1, files: { nodes: [{ path: 'src/a.ts' }], pageInfo: { hasNextPage: false } } } } } });
    } });
    const pushed = doorAsk(s5d, slow, PR, D, clock + 1000), opened = doorAsk(s5d, slow, PR_MERGED, M, clock + 2000);
  expectEq('C5 asked while the list was being read → kept · asked before → ended', [readOpenPrSnapshotFile(slow, target)?.prs.length, status(s5d, kPush), status(s5d, kOpened), status(s5d, kOldPush), pushed.staleCancelled.length + opened.staleCancelled.length], [1, 'queued', 'queued', 'cancelled', 0]);
  }
  // the shipped `eln job submit` command (cli.ts) over an isolated instance root and the live snapshot reader
  const cli = await cliDoorCase(dir);
  if (cli.fail) fails.push(cli.fail);
  expectEq('C5 eln job submit: queued D · only that PR old head cancelled', cli.got, ['queued', 'cancelled', 'queued', 'gate-desk']);
  const s5b = fresh();
  const k5bD = ask(s5b, PR, D, T0);
  cancel(s5b, k5bD, T0 + MIN, undefined, { by: 'OP' });
  const k5bOld = ask(s5b, PR, A, T0 + 2 * MIN);
  const answered = doorAsk(s5b, doorRoot([[PR, D]], READ_AT), PR, D, READ_AT + MIN, (pr, h) => (pr === PR && h === D ? { dir: '/seat-state/RES/evidence/PREGATE-GREEN/sim', mtimeMs: T0, localRaw: true } : null));
  expectEq('C5 answered re-ask still cancels the old head', [!!answered.answered, answered.staleCancelled.length, status(s5b, k5bOld)], [true, 1, 'cancelled']);
  {
    const s5b = fresh();
    const k5bOld = ask(s5b, PR, A, T0);
    const k5bD = ask(s5b, PR, D, T0 + MIN);
    cancel(s5b, k5bD, T0 + 2 * MIN, undefined, { by: 'OP' });
    const answered = doorAsk(s5b, doorRoot([[PR, D]], READ_AT), PR, D, READ_AT + MIN, (pr, h) => (pr === PR && h === D ? { dir: '/seat-state/RES/evidence/PREGATE-GREEN/sim', mtimeMs: T0, localRaw: true } : null));
  expectEq('C5 answered re-ask keeps the already-superseded old head', [!!answered.answered, answered.staleCancelled.length, status(s5b, k5bOld)], [true, 0, 'cancelled']);
  }
  const s5c = fresh();
  const k5cOld = ask(s5c, PR, A, T0);
  const tooOld = doorAsk(s5c, doorRoot([[PR, D]], READ_AT - staleMaxMs - MIN), PR, A, READ_AT);
  const missing = doorAsk(s5c, mkdtempSync(join(dir, `door-${n++}-`)), PR, A, READ_AT);
  const invalid = doorAsk(s5c, doorRoot([[PR, 'unknown']], READ_AT), PR, A, READ_AT + MIN);
  expectEq('C5 malformed head is unknown', invalid.staleCancelled.length, 0);
  const skippedHead = doorAsk(s5c, doorRoot([], READ_AT, [PR]), PR, A, READ_AT + MIN);
  expectEq('C5 stale / missing snapshot · skipped head → 0', [staleMaxMs > 0, tooOld.staleCancelled.length, missing.staleCancelled.length, skippedHead.staleCancelled.length, status(s5c, k5cOld)], [true, 0, 0, 0, 'queued']);
  {
    const skippedHead = doorAsk(s5c, doorRoot([], READ_AT, [PR]), PR, D, READ_AT + MIN);
    expectEq('C5 stale / missing snapshot · skipped head → 0', [staleMaxMs > 0, tooOld.staleCancelled.length, missing.staleCancelled.length, skippedHead.staleCancelled.length, status(s5c, k5cOld)], [true, 0, 0, 0, 'cancelled']);
  }
  const s6 = fresh();
  const k6 = ask(s6, PR, A, T0);
  tick(s6, undefined, T0 + MIN, 1, hostname() + '-other');
  const before = killed.length;
  tick(s6, () => facts([[PR, D]]), READ_AT + MIN, 0, hostname());
  const late = finish(s6, k6, 1, { rc: 0 }, READ_AT + 5 * MIN);
  if (repairOn) {
  expectEq('C6 other-host runner: cancelled · no signal here · late result dropped', [status(s6, k6), killed.length - before, late?.status, late?.result], ['cancelled', 0, 'cancelled', undefined]);
  }
  expectEq('C6 other-host runner: stale cancellation is host-local · late result follows the repair switch', [status(s6, k6), killed.length - before, late?.status, late?.result], repairOn ? ['cancelled', 0, 'cancelled', undefined] : ['running', 0, 'done', { rc: 0 }]);
  const s7 = fresh();
  const k7 = ask(s7, PR, A, T0);
  const cur7 = s7.read(k7)!;
  s7.write({ ...cur7, status: 'running', host: hostname(), runner: { host: hostname(), pid: null }, startedAt: new Date(T0 + MIN).toISOString() });
  const k7b = ask(s7, PR, B, T0);
  cancel(s7, k7b, T0 + MIN, undefined, { by: 'OP' });
  ask(s7, PR, B, READ_AT + 2 * MIN); // the same key asked again after the read
  const before7 = killed.length;
  tick(s7, () => facts([[PR, D]]), READ_AT + 3 * MIN, 0);
  if (repairOn) {
  expectEq('C7 in-flight launch cancelled · re-queued after the read kept', [s7.read(k7)?.runner?.state, status(s7, k7b), killed.length - before7], ['cancel-pending', 'queued', 0]);
  }
  expectEq('C7 in-flight launch cancellation is repair-controlled · re-queued after the read kept', [s7.read(k7)?.runner?.state, status(s7, k7b), killed.length - before7], repairOn ? ['cancel-pending', 'queued', 0] : [undefined, 'queued', 0]);
  const w = launchWindowCases(dir);
  expectEq('C8 sweep in the window: desk signals immediately · late result dropped', w.sweep, [['cancelled', null], 'cancelled', [PID], undefined]);
  expectEq('C8 manual cancel in the window: the desk signals the runner it started · late result dropped', w.manual, ['cancelled', [PID], undefined]);
  expectEq('C10 cancel ⊕ re-ask in the window: the old attempt runner signalled · the re-ask queued at attempt 2 · its pid not recorded', w.reask, ['queued', 2, [PID], null]);
  // C9 · force each ordering before dispatch can record the PID. Each runner reopens the ledger in a fresh process.
  const root = mkdtempSync(join(dir, 'restart-'));
  const store = liveDeskStore(root);
  const key = ask(store, PR, A, T0);
  const start = (attempt: number) => {
    const child = Bun.spawnSync([process.execPath, join(import.meta.dir, 'pregate-stale-head-race-child.ts'), root, key, String(attempt)]);
    if (child.exitCode !== 0) fails.push(child.stderr.toString() || 'runner failed');
  };
  const launch = (during: (attempt: number) => void) => dispatchOnce(store, kinds, {
    nowMs: READ_AT, runnerHost: hostname(), alive: () => true, kill: () => {},
    launch: j => { during(j.attempt); return PID; },
    room: lane => lane === 'pregate' ? [{ host: hostname(), free: 1 }] : [],
  });
  launch(old => {
    cancel(store, key, READ_AT);
    expectEq('C9 cancelled before PID', store.read(key)?.runner?.state, 'cancel-pending');
    start(old);
    ask(store, PR, A, READ_AT);
    launch(current => { start(old); start(current); });
  });
  const rows = readFileSync(join(store.root, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  expectEq('C9 exactly one refusal per late child', rows.filter(r => r.ev === 'stale-attempt').map(r => [r.expectedAttempt, r.attempt, r.status]), [[1, 1, 'cancelled'], [1, 2, 'running']]);
  expectEq('C9 only the new child measures once with its PID persisted', rows.filter(r => r.ev === 'measured').map(r => [r.launched, r.attempt, r.ownsPid]), [[2, 2, true]]);
  expectEq('C9 after child exit', liveDeskStore(root).read(key)?.status, 'done');
  return { observed, fails };
}
type DeskModule = Pick<typeof import('../../../kit/gate-desk/index.js'), 'cancel' | 'cancelStaleHeadJobs' | 'dispatchOnce' | 'fileDeskStore' | 'finish' | 'parseJobKinds' | 'submit'>;
/** C8 · C10 — the launch window of the desk's own launch path (`desk` = the product module · a test passes a mutant to see RED). */
export function launchWindowCases(dir: string, desk: DeskModule = { cancel, cancelStaleHeadJobs, dispatchOnce, fileDeskStore, finish, parseJobKinds, submit }) {
  const kinds = desk.parseJobKinds(readFileSync(join(repo, 'graphs/policies/job-kinds.yaml'), 'utf8'));
  const facts = (): PrHeadFacts => ({ fetchedAtMs: READ_AT, heads: new Map([[PR, D]]) });
  let n = 0;
  const window = (during: (s: DeskStore, key: string) => void) => {
    const s = desk.fileDeskStore(mkdtempSync(join(dir, `window-${n++}-`)), () => T0);
    const key = desk.submit(s, kinds, { kind: 'pregate-light', by: 'land-graph-rehome', params: { pr: String(PR), head: A } }, T0).job.key;
    const seen: number[] = [];
    desk.dispatchOnce(s, kinds, {
      nowMs: READ_AT + MIN, runnerHost: hostname(), alive: () => true, kill: (pid) => { seen.push(pid); },
      launch: () => { during(s, key); return PID; },
      room: (lane: string) => (lane === 'pregate' ? [{ host: hostname(), free: 1 }] : []), // 출처: scene · one pregate slot
    });
    return { s, key, seen };
  };
  const sweepIn = window((s) => { desk.cancelStaleHeadJobs(s, kinds, facts, READ_AT + MIN, hostname(), () => {}); });
  const afterLaunch = [sweepIn.s.read(sweepIn.key)?.status, sweepIn.s.read(sweepIn.key)?.runner?.pid];
  const nextKill: number[] = [];
  desk.cancelStaleHeadJobs(sweepIn.s, kinds, facts, READ_AT + 2 * MIN, hostname(), (pid) => { nextKill.push(pid); });
  const lateSweep = desk.finish(sweepIn.s, sweepIn.key, 1, { rc: 0 }, READ_AT + 3 * MIN);
  const manualIn = window((s, key) => { desk.cancel(s, key, READ_AT + MIN, () => {}, { by: 'OP', why: 'manual cancel in the launch window' }); });
  const lateManual = desk.finish(manualIn.s, manualIn.key, 1, { rc: 0 }, READ_AT + 3 * MIN);
  const reaskIn = window((s, key) => {
    desk.cancel(s, key, READ_AT + MIN, () => {}, { by: 'OP', why: 'manual cancel in the launch window' });
    desk.submit(s, kinds, { kind: 'pregate-light', by: 'COS', params: { pr: String(PR), head: A } }, READ_AT + MIN); // the same key asked again
  });
  const re = reaskIn.s.read(reaskIn.key);
  return {
    sweep: [afterLaunch, sweepIn.s.read(sweepIn.key)?.status, [...sweepIn.seen, ...nextKill], lateSweep?.result],
    manual: [manualIn.s.read(manualIn.key)?.status, manualIn.seen, lateManual?.result],
    reask: [re?.status, re?.attempt, reaskIn.seen, re?.runner?.pid ?? null],
  };
}
/** C5 — the shipped `eln job submit` command over an isolated instance root (`register` = cli.ts · a test passes a mutant to see RED). */
export async function cliDoorCase(dir: string, register: (program: Command) => void = registerJobCommands): Promise<{ got: unknown[]; fail?: string }> {
  const kinds = parseJobKinds(readFileSync(join(repo, 'graphs/policies/job-kinds.yaml'), 'utf8'));
  const universe = mkdtempSync(join(dir, 'cli-'));
  const prevState = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = join(universe, 'state');
  try {
    const root = effectiveInstanceRoot();
    if (!resolve(root).startsWith(resolve(universe))) return { got: [], fail: `C5 isolation: the door resolves ${root} outside the universe` };
    const now = Date.now();
    const cliTarget = { slug: capsuleRepoContext().env?.GH_REPO ?? null };
    const snap = snapshotPath(root, cliTarget);
    mkdirSync(resolve(snap, '..'), { recursive: true });
    writeFileSync(snap, JSON.stringify({ v: 1, slug: cliTarget.slug, fetchedAt: now - MIN, prs: [{ number: PR, headRefOid: D }, { number: PR_OTHER, headRefOid: O }] }));
    const live = liveDeskStore(root);
    const put = (pr: number, head: string) => submit(live, kinds, { kind: 'pregate-light', by: 'land-graph-rehome', params: { pr: String(pr), head } }, now - 30 * MIN).job.key;
    const old = put(PR, A);
    dispatchOnce(live, kinds, {
      nowMs: now - 29 * MIN, runnerHost: hostname() + '-other', alive: () => true, kill: () => {}, launch: () => PID,
      room: lane => lane === 'pregate' ? [{ host: hostname(), free: 1 }] : [],
    }); // running jobs are not superseded at submit; snapshot cancellation must handle them
    const other = put(PR_OTHER, B);
    const out = await eln(['submit', '--kind', 'pregate-light', '--by', 'COS', '--param', `pr=${PR}`, '--param', `head=${D}`, '--json'], register);
    return { got: [out.status, live.read(old)?.status, live.read(other)?.status, live.read(old)?.cancellation?.by ?? null] };
  } finally { if (prevState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prevState; }
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PREGATE-STALE-HEAD-AUTOCANCEL',
  title: 'The gate desk cancels a pregate job whose PR moved to a new head or closed; unreadable facts cancel nothing',
  async run(ctx) {
    const dir = mkdtempSync(join(tmpdir(), 'pregate-stale-head-'));
    try {
      const { fails, observed } = await staleHeadScene(dir);
      ctx.recorder.event('pregate.stale-head.autocancel', { observed, fails });
      return fails.length ? { ok: false, reason: 'pregate stale-head autocancel', diff: fails.join('\n').slice(0, 4000) } : { ok: true };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  },
}];
