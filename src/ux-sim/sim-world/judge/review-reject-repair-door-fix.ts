// TRAIN-MANAGER-REVIEW-FAIL-REPAIR-LEVER (0.4.18 P0 · OP 12-17) — the review-reject repair door's three failure shapes of 12-15~17,
// replayed through the fixed path.
// S: 0 of the last 40 repair launches succeeded — «repair: stranded self-impl/… — not on <PR branch> · the run did not end done — not
//    pushed (run: terminal gate-failed)» (rro-46596-dc6d1d74-20261217063917 …) · «wallclock-cap: 90 min» (rro-45910-9bf2c1e9-…) ·
//    «msb1 lease expired: worker connection closed · no reachable census host remains» (rro-46257-e5f4edab-…).
// C: the PR-branch repair contract and the owner nodes already exist — the fix is in their rules, so the scene drives those real doors:
//    the REAL child-harness driver (createChildHarnessFleetDriver · its push-back call site) over a REAL git remote ⊕ the shipped
//    worker-fleet repair_target policy (①) · the owner plan/act graph nodes
//    (repairOwnerHandlers) over a real state root with the shipped owner policy (② ③) · the attempt ledger ⊕ KPI (④). Only the fleet
//    batch spawn and the PR card writer are fakes (they record what they were asked).
// Q: does each shape now end on the PR branch / relaunch under a policy wallclock / relaunch elsewhere — and does the old rule go RED?
// A: S1 stranded → the gate-failed run's commit is on refs/heads/<PR branch> (no new branch · no force) · S2 timeout → relaunch with a
//    goal wallclock from the policy (literal 96 min for 1 must ⊕ 2 files, step 1) · S3 lease lost → relaunch whose goal avoids msb1,
//    and the batch room then holds only the other host · S2cap (r1gx ①) a 180-min goal that timed out relaunches at 270 · S4 the
//    attempt ledger the owner plan WRITES (the stranded PR's row from its real batch result: pushed · its new head = the remote head)
//    reads «자동 수리 성공 1/3» · S5 (#47545 r1 edge) nothing of
//    the old head carries to the RED head (receipt identity · review · waiver). `mutation` restores an old rule (the driver's call site
//    back to «done only» · no timeout relaunch · no lease relaunch) — the scene must then fail.
// 세 얼굴: 관측 = the remote branch head ⊕ goals.json ⊕ attempts.jsonl ⊕ the KPI line / 판단 근거 = literals below (never values read
//          back from the product) / 수복과 인계 = a mutated run names which shape went RED.
import { SCENE_ABSENCE_WINDOW } from '../scene-absence-window.js';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import {
  loadRepairOwnerPolicy, readRepairLedger, repairKpi, repairLedgerPath, repairOwnerHandlers, repairOwnerMutation, type CoreRepair, type OwnerOutcome, type RepairOwnerPolicy, type RepairOwnerPorts,
} from '../../../land-graph/review-reject-owner.js';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createChildHarnessFleetDriver, type ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { createWorkerFleet } from '../../../worker/fleet.js';
import { loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import { batchGoalTimeout } from '../../../worker/fleet-batch-capacity.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { parseGoalsText } from '../../../cli/fleet-cli.js';
import { gitAt } from '../../../git-fs/smart-run.js';
import { compareIdentity, loadReceiptIdentityPolicy, ownIdentity } from '../../../kit/receipt-identity/index.js';
import type { IdentityMatch } from '../../../kit/receipt-identity/index.js';
import { createLiveReviewHold, loadReviewHoldPolicy, repairOwnClearMutation, repairPushMarkOf, reviewAdmission, type ReviewHoldPolicy } from '../../../land-graph/review-hold.js';
import { avoidRoom } from '../../../worker/fleet-batch-remote.js';
import type { SimWorldScenario } from '../types.js';

export type RepairDoorMutation = 'push-done-only' | 'no-timeout-relaunch' | 'no-lease-relaunch' | 'no-repair-push-rule' | 'mark-head-only' | 'repair-carry-allowed' | 'null-carry-outside-window' | 'own-only-early-admit'
  | 'relaunch-clamped-to-max' | 'skip-attempt-record' | 'record-failed-as-pushed';
const TREE = resolve(import.meta.dir, '../../../..');

const git = (cwd: string, args: readonly string[]): string => execFileSync('git', [...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const envelope = (host: string, state: string, summary: string) => `${JSON.stringify({ plan: { kind: 'child-harness', placement: { mode: 'placed', host } },
  envelopes: [{ id: 'LAND-REPAIR', state, summary }], maxConcurrent: 1 }, null, 2)}\n`;

/** S1 — the 12-17 stranded shape through the REAL batch path: the owner act launches the repair goal it wrote (goals.json) and the
 *  launch runs what `eln fleet batch --json` runs — parseGoalsText ⊕ batchGoalTimeout ⊕ runFleetBatch over the REAL fleet door
 *  (createWorkerFleet ⊕ registry) and the REAL child-harness driver — writing that batch result (the CLI's --json shape) to the
 *  launch's batch.log. Real git underneath: a bare remote with main and the PR branch, the capsule worktree the driver adds, and a
 *  self-implement checkout (`self-impl/…`) the fake child commits its repair in before it prints the `gate-failed` terminal. Only the
 *  child process and GitHub (prHead) are fakes. */
function repairRepo(dir: string, mutation: RepairDoorMutation | undefined) {
  const remote = join(dir, 'remote.git'); const repo = join(dir, 'repo');
  const branch = 'fleet/implement-fleet-proposal-close-on-parent-land';
  mkdirSync(dir, { recursive: true });
  git(dir, ['init', '-q', '--bare', remote]);
  git(dir, ['init', '-q', '-b', 'main', repo]);
  for (const [k, v] of [['user.name', 'sim'], ['user.email', 'sim@sim.invalid']]) git(repo, ['config', k!, v!]);
  writeFileSync(join(repo, 'base.txt'), 'export const base = 0;\n');
  git(repo, ['add', 'base.txt']); git(repo, ['commit', '-q', '-m', 'main']);
  git(repo, ['remote', 'add', 'origin', remote]);
  git(repo, ['push', '-q', 'origin', 'HEAD:refs/heads/main']);
  git(repo, ['checkout', '-q', '-b', branch]);
  writeFileSync(join(repo, 'a.txt'), 'export const a = 1;\n');
  git(repo, ['add', 'a.txt']); git(repo, ['commit', '-q', '-m', 'pr head']);
  git(repo, ['push', '-q', 'origin', `HEAD:refs/heads/${branch}`]);
  git(repo, ['checkout', '-q', 'main']);
  git(repo, ['fetch', '-q', 'origin']);
  const head = git(repo, ['rev-parse', `refs/heads/${branch}`]).trim();
  const base = git(repo, ['rev-parse', 'refs/heads/main']).trim();
  const host: ChildHarnessHost = {
    git: (cwd, args) => git(cwd, args),
    start(_argv, cwd) {
      // the self-implement checkout under the capsule worktree's .worktrees/ (capsuleCheckouts) — the repair committed on self-impl/…
      const self = `${cwd}.worktrees/self-impl-repair-r1`;
      git(cwd, ['worktree', 'add', '-q', '-b', 'self-impl/this-capsule-repairs-open-pr-46596-on-it-4e3c7520-r4c7f1a', self, 'HEAD']);
      writeFileSync(join(self, 'a.txt'), 'export const a = 2;\n');
      git(self, ['-c', 'user.name=sim', '-c', 'user.email=sim@sim.invalid', 'commit', '-q', '-am', 'repair']);
      const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean; pid: number };
      child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => true; child.pid = 0;
      setTimeout(() => { child.stdout.emit('data', Buffer.from(`${JSON.stringify({ stage: 'gate-failed', ok: false, runId: 'run-sim' })}\n`)); child.emit('close', 1); }, 2);
      return child as unknown as ChildProcess;
    },
    rssBytes: () => null,
    prExists: () => true,
    prHead: (pr) => (pr === 46596 ? { branch, head, base, state: 'OPEN', crossRepository: false } : null),
  };
  const driver = createChildHarnessFleetDriver(host, { afterDone: null, rulesGatePolicy: null,
    env: { ...process.env, ELANOUS_UNIVERSE_HEAD_SHA: undefined, ELANOUS_CAPSULE_SHIP: undefined },
    // the mutation restores the old call site: a run that did not end done is never pushed
    ...(mutation === 'push-done-only' ? { repairPushDecision: (e: { state: string }) => e.state === 'done' } : {}) });
  /** What `eln fleet batch --json --goals-file <goalsFile>` does with this goal file — its stdout goes to `logFile`. */
  const runBatch = async (goalsFile: string, logFile: string): Promise<void> => {
    const goals = parseGoalsText(readFileSync(goalsFile, 'utf8')).map((g, i) => ({ ...g, id: g.id ?? `g${i + 1}` })) as never[];
    const store = new WorkerRegistryStore(':memory:', () => new Date('2026-12-17T07:00:00.000Z'));
    try {
      const fleet = createWorkerFleet({ store, drivers: [driver] });
      const r = await runFleetBatch({ goals, kind: 'child-harness', params: { repo }, owner: 'sim', fleet, host: BATCH_HOST,
        policy: batchGoalTimeout(loadFleetBatchPolicy(), goals), sleep: () => new Promise<void>((res) => setTimeout(res, 1)),
        cellDoor: { claim: () => ({ ok: true }), bind: () => {}, release: () => {} } });
      writeFileSync(logFile, `${JSON.stringify({ ...r, runId: 'batch-sim' }, null, 2)}\n`);
    } finally { store.close(); }
  };
  const pushed = () => {
    const remoteHead = git(repo, ['ls-remote', 'origin', `refs/heads/${branch}`]).split(/\s+/)[0]!;
    const branches = git(repo, ['ls-remote', '--heads', 'origin']).trim().split('\n').map(l => l.split('refs/heads/')[1]!).filter(b => b !== 'main');
    git(repo, ['fetch', '-q', 'origin']);
    let descends = false;
    try { git(repo, ['merge-base', '--is-ancestor', head, remoteHead]); descends = true; } catch { descends = false; }
    return { remoteIsFix: remoteHead !== head && descends, branches, newHead: remoteHead };
  };
  return { repo, branch, head, runBatch, pushed };
}

const BATCH_HOST = { hostname: 'sim-worker', totalRamMb: 16384, freeRamMb: 16384, cpus: 8, load1: 0 };

/** S5 — right after a RED head was pushed (#47545 r1 edge ⊕ OP 12-17 decision):
 *  (a) nothing of the old head carries to it — the real receipt-identity door over the real repo says the PR-own diff changed
 *      (`carried` false): no pregate receipt, review or waiver of the old head stands for it · outside the absence window the review
 *      door refuses it (`admit` false) and would admit the same facts only through a carrying identity (`admitIfCarried`, the control).
 *  (b) inside the absence window (the live policy): the head the driver pushed carries the auto-repair mark (`marked` · the real
 *      trailer on the real commit) → with an r1 FAIL on file and no review of its own it is refused (`absenceMarked` false) · controls:
 *      an author's push on top of the marked repair carries the mark in its PR range → refused too (`absenceStackedOnMark` false ·
 *      admitted with its own new clear) · an author's push on a PR with no mark in its range is admitted as before (`absenceOrdinary`
 *      true) · the marked head with a new clear review
 *      is admitted (`absenceMarkedNewClear` true) · a head whose commit cannot be read is refused (`absenceUnreadable` false · fail closed). */
function noCarryShape(repo: string, pr: number, oldHead: string, newHead: string, mutation: RepairDoorMutation | undefined) {
  const ip = loadReceiptIdentityPolicy();
  const g = gitAt(repo);
  const match = compareIdentity(ownIdentity(g, oldHead, ip), ownIdentity(g, newHead, ip), ip);
  const shipped: ReviewHoldPolicy = { ...loadReviewHoldPolicy(), absenceDelegation: SCENE_ABSENCE_WINDOW };
  // the mutation drops the policy line «absence does not cover a repair-push head»
  const live = mutation === 'no-repair-push-rule' ? { ...shipped, absenceRepairPush: null } : shipped;
  // outside the delegation = the same policy with its window closed before this decision (every PR needs a clearing review)
  const closed = { ...live, absenceDelegation: live.absenceDelegation ? { ...live.absenceDelegation, expiresAt: '2026-12-17T00:00:00Z' } : live.absenceDelegation };
  const at = '2026-12-17T06:00:00Z';
  const rule = shipped.absenceRepairPush!;
  // an author's own push on the same PR (no mark) — a real commit on the old head
  git(repo, ['checkout', '-q', '--detach', oldHead]);
  writeFileSync(join(repo, 'a.txt'), 'export const a = 3;\n');
  git(repo, ['commit', '-q', '-am', 'author fix']);
  const ordinary = git(repo, ['rev-parse', 'HEAD']).trim();
  // the r3 bypass (#47545 risk ②): an author's unmarked push on top of the marked RED repair
  git(repo, ['checkout', '-q', '--detach', newHead]);
  writeFileSync(join(repo, 'b.ts'), 'export const b = 1;\n');
  git(repo, ['add', 'b.ts']); git(repo, ['commit', '-q', '-m', 'author follow-up']);
  const stacked = git(repo, ['rev-parse', 'HEAD']).trim();
  git(repo, ['checkout', '-q', 'main']);
  // the mutation reads the head commit only (the r3 rule) — the stacked head then rides the absence window
  const mark = (h: string) => repairPushMarkOf(g, h, rule, ip.mainRef, { headOnly: mutation === 'mark-head-only' });
  const facts = (head: string, carries: () => IdentityMatch, reviews: readonly object[], waivers: readonly object[] = []) => ({ pr, head, title: 'fix(sim): repair door', labels: [], files: ['a.txt'], landHold: null,
    pregateSecurity: { status: 'PASS', candidates: 0 } as never, postLand: true, now: Date.parse('2026-12-17T07:00:00Z'),
    reviews: reviews as never, waivers: waivers as never, carries, repairPush: () => mark(head) });
  const oldPass = [{ head: oldHead, verdict: 'PASS', reviewer: 'sim', at, must: 0 }];
  const oldWaiver = [{ pr, head: oldHead, by: 'CROWN', reason: 'sim', at, via: 'telegram' }];
  const oldFail = [{ head: oldHead, verdict: 'FAIL', reviewer: 'sim', at, must: 1, security: 0, proof: { findings: [{ class: 'edge', text: 'edge finding', fixed: false }] } }];
  const differ = (): IdentityMatch => ({ same: false, unmeasured: false, reason: 'PR-own diff changed' });
  return {
    carried: match.same,
    admit: reviewAdmission(facts(newHead, () => match, oldPass, oldWaiver), closed).admit,
    admitIfCarried: reviewAdmission(facts(newHead, () => ({ same: true, via: 'patch-id', patchId: 'x' }), oldPass, oldWaiver), closed).admit,
    marked: mark(newHead),
    absenceMarked: reviewAdmission(facts(newHead, differ, oldFail), live).admit,
    absenceOrdinary: reviewAdmission(facts(ordinary, differ, oldFail), live).admit,
    absenceStackedOnMark: reviewAdmission(facts(stacked, differ, oldFail), live).admit,
    absenceStackedNewClear: reviewAdmission(facts(stacked, differ, [...oldFail, { head: stacked, verdict: 'PASS', reviewer: 'sim', at: '2026-12-17T06:40:00Z', must: 0, security: 0 }]), live).admit,
    absenceMarkedNewClear: reviewAdmission(facts(newHead, differ, [...oldFail, { head: newHead, verdict: 'PASS', reviewer: 'sim', at: '2026-12-17T06:30:00Z', must: 0, security: 0 }]), live).admit,
    absenceUnreadable: reviewAdmission(facts('f'.repeat(40), differ, oldFail), live).admit,
  };
}

/** S6 — #47545 r1c through the REAL admission path (createLiveReviewHold over the real review index · real receipt identity · the
 *  real trailer reader): the repair commit R carried a PASS (an earlier head of the same PR-own diff — the empty mark commit M keeps that
 *  diff), the r1 FAIL is on the PR's old head, the pushed head is M. Before M has a clear of its own it is refused (`beforeOwnClear`
 *  false · the earlier PASS does not carry: `sameDiff` true shows it would) · after a PASS on M it is admitted (`afterOwnClear` true).
 *  r1d: outside the absence window with the mark unreadable the same holds (`unreadableOutside*` false → true) · control: a PR with
 *  no FAIL on file keeps the ordinary carry (`noFailOutsideBefore` true). */
function ownClearShape(dir: string, repo: string, pr: number, oldHead: string, newHead: string, mutation: RepairDoorMutation | undefined) {
  const ip = loadReceiptIdentityPolicy();
  const g = gitAt(repo);
  const shipped: ReviewHoldPolicy = { ...loadReviewHoldPolicy(), absenceDelegation: SCENE_ABSENCE_WINDOW };
  // the mutation lets an earlier head's clear carry to the marked head again (own_clear_only off)
  const policy = mutation === 'repair-carry-allowed' ? { ...shipped, absenceRepairPush: { ...shipped.absenceRepairPush!, ownClearOnly: false } } : shipped;
  const repairCommit = git(repo, ['rev-parse', `${newHead}^`]).trim();
  const identity = (a: string, b: string) => compareIdentity(ownIdentity(g, a, ip), ownIdentity(g, b, ip), ip);
  /** One admission run: its own review store · `fail` = the r1 FAIL on the old head · `mark` = the trailer reader (null = unreadable). */
  const run = (tag: string, o: { nowIso: string; fail: boolean; mark: (head: string) => boolean | null; files?: string[]; policy?: typeof policy }) => {
    const root = join(dir, `admission-${tag}`); mkdirSync(join(root, 'review-results'), { recursive: true });
    const save = (head: string, verdict: string, at: string) => writeFileSync(join(root, 'review-results', `pr-${pr}-${head.slice(0, 12)}.json`), JSON.stringify({
      pr: String(pr), model: 'sim-reviewer', verdict, findings: verdict === 'FAIL' ? ['core: sim'] : [], securityFindings: [], mustFix: verdict === 'FAIL' ? ['core: sim'] : [], shouldFix: [],
      reviewed: true, invalid: false, headCommit: head, at, security: 0 }));
    if (o.fail) save(oldHead, 'FAIL', '2026-12-17T05:00:00Z');
    save(repairCommit, 'PASS', '2026-12-17T06:00:00Z');
    const hold = () => createLiveReviewHold({ stateRoot: root, configRoot: root, accept: () => true, postLand: () => true, policy: () => o.policy ?? policy,
      nowIso: () => o.nowIso, carries: (_k, old, head) => identity(old, head), repairPushMark: (head) => o.mark(head) });
    const info = { number: pr, head: newHead, title: 'fix(sim): repair door', labels: [], files: o.files ?? ['a.txt'] };
    const before = hold().admission(info, null, null).admit;
    save(newHead, 'PASS', '2026-12-17T06:30:00Z');
    return [before, hold().admission(info, null, null).admit] as const;
  };
  const real = (head: string) => repairPushMarkOf(g, head, policy.absenceRepairPush!, ip.mainRef);
  // r1d: outside the absence window (after expires_at) with the mark unreadable — the mutation restores the r1c carry for that case
  const outside = new Date(Date.parse(shipped.absenceDelegation!.expiresAt) + 3_600_000).toISOString();
  repairOwnClearMutation.nullCarriesOutsideWindow = mutation === 'null-carry-outside-window';
  repairOwnClearMutation.earlyAdmit = mutation === 'own-only-early-admit';
  try {
    const marked = run('marked', { nowIso: '2026-12-17T07:00:00Z', fail: true, mark: real });
    const unreadableOutside = run('unreadable-outside', { nowIso: outside, fail: true, mark: () => null });
    const noFailOutside = run('no-fail-outside', { nowIso: outside, fail: false, mark: () => null });
    // r1e: the early «review not required» branches — a docs-only head (in the window · outside it) · a policy with no absence row
    const docsIn = run('docs-in', { nowIso: '2026-12-17T07:00:00Z', fail: true, mark: real, files: ['docs/sim.md'] });
    const docsOut = run('docs-out', { nowIso: outside, fail: true, mark: real, files: ['docs/sim.md'] });
    const noRow = run('no-absence-row', { nowIso: '2026-12-17T07:00:00Z', fail: true, mark: real, policy: { ...policy, absenceDelegation: null } });
    return { sameDiff: identity(repairCommit, newHead).same, beforeOwnClear: marked[0], afterOwnClear: marked[1],
      unreadableOutsideBefore: unreadableOutside[0], unreadableOutsideAfter: unreadableOutside[1], noFailOutsideBefore: noFailOutside[0],
      docsInWindow: docsIn, docsOutsideWindow: docsOut, noAbsenceRow: noRow };
  } finally { repairOwnClearMutation.nullCarriesOutsideWindow = false; repairOwnClearMutation.earlyAdmit = false; }
}

const PR = (number: number, files: string[]): PrInfo => ({ number, head: `${number}`.padEnd(8, '0') + 'c'.repeat(32), base: 'main', draft: false, state: 'OPEN',
  title: `fix(sim): repair door (SIM-${number})`, author: 'sim', files, headRef: `fleet/implement-sim-${number}` });
const repair = (info: PrInfo): CoreRepair => ({ pr: info.number, head: info.head, failAt: '2026-12-17T00:00:00Z', reasons: ['Core defects block the landing', 'core: the refusal path is not wired'], info });

export interface RepairDoorObserved {
  readonly s1: { remoteIsFix: boolean; branches: string[] };
  readonly s2: { kind: string | null; timeoutMin: number | null };
  readonly s2cap: { firstMin: number; kind: string | null; timeoutMin: number | null };
  readonly ledger: { file: boolean; attempts: number; stranded: { result: string; newHeadIsRemote: boolean; wallclockMin: number | null } | null };
  readonly s3: { kind: string | null; avoidHosts: readonly string[] | null; room: string[] };
  readonly kpi: string;
  readonly s5: ReturnType<typeof noCarryShape>;
  readonly s6: ReturnType<typeof ownClearShape>;
}

export async function repairDoorScene(dir: string, mutation?: RepairDoorMutation): Promise<RepairDoorObserved> {
  const base = loadRepairOwnerPolicy(join(TREE, 'graphs/policies/review-reject-repair-owner.yaml'));
  const policy: RepairOwnerPolicy = { ...base, perTickMax: 3, launch: { ...base.launch, gateCell: null },
    // ① the r1gx rule: a relaunch clamped to wallclock.max_min again (relaunch_max_min = max_min)
    timeout: mutation === 'no-timeout-relaunch' ? { ...base.timeout, retries: 0 }
      : mutation === 'relaunch-clamped-to-max' ? { ...base.timeout, relaunchMaxMin: base.wallclock.maxMin } : base.timeout,
    leaseLost: mutation === 'no-lease-relaunch' ? { ...base.leaseLost, maxRelaunches: 0 } : base.leaseLost };
  repairOwnerMutation.skipAttemptRecord = mutation === 'skip-attempt-record';
  repairOwnerMutation.resultAlwaysPushed = mutation === 'record-failed-as-pushed';
  try {
    const rr = repairRepo(join(dir, 'git'), mutation);
    const state = join(dir, 'state');
    const rro = join(state, policy.launch.dir);
    const strandedPr: PrInfo = { number: 46596, head: rr.head, base: 'main', draft: false, state: 'OPEN', author: 'sim', files: ['a.txt', 'a.test.ts'], headRef: rr.branch,
      title: 'fix(land-graph): close fleet proposals when their parent lands (FLEET-PROPOSAL-CLOSE-ON-PARENT-LAND)' };
    const timeoutPr = PR(45910, ['src/sim/a.ts', 'src/sim/a.test.ts']);
    // ① a goal already at the first-wallclock cap (50 + 10 × 1 + 2 × 65 files = 190 → 180) that timed out
    const capPr = PR(45911, Array.from({ length: 65 }, (_, i) => `src/sim/c${i}.ts`));
    const lostPr = PR(46257, ['src/sim/b.ts', 'src/sim/b.test.ts']);
    const put = (name: string, log: string, timeoutMin?: number, endedAt?: string, at = rro) => {
      mkdirSync(join(at, name), { recursive: true });
      writeFileSync(join(at, name, 'goals.json'), JSON.stringify([{ goal: `[r2] Repair (head ${name.split('-')[2]}cccc)`, ...(timeoutMin ? { timeoutMin } : {}) }]));
      writeFileSync(join(at, name, 'batch.log'), log);
      // the launch's end = its log's last write (#47545 r1 ①)
      if (endedAt) utimesSync(join(at, name, 'batch.log'), new Date(endedAt), new Date(endedAt));
    };
    // the 12-15 timeout · the 12-15 lost lease — each its own launch dir, verbatim summaries (the 180-min cap shape: its own state root)
    const capState = join(dir, 'state-cap');
    put(`rro-45910-${timeoutPr.head.slice(0, 8)}-20261215121721`, envelope('minim5', 'timeout', 'minim5: wallclock-cap: 90 min · incomplete blocked · stopped: goal timeout: wallclock-cap: 90 min'), 90, '2026-12-15T13:47:00Z');
    put(`rro-45911-${capPr.head.slice(0, 8)}-20261215121721`, envelope('minim5', 'timeout', 'minim5: wallclock-cap: 180 min · incomplete blocked · stopped: goal timeout: wallclock-cap: 180 min'), 180, '2026-12-15T15:17:00Z', join(capState, policy.launch.dir));
    put(`rro-46257-${lostPr.head.slice(0, 8)}-20261215214605`, envelope('msb1', 'failed', 'msb1 lease expired: worker connection closed · no reachable census host remains'), 90, '2026-12-15T22:30:00Z');
    const launched: string[] = [];
    const batches: Promise<void>[] = [];
    const ports: RepairOwnerPorts = {
      policy: () => policy, cellsOf: () => [], cellStatus: () => 'yellow', liveHolder: () => null,
      // #46596 has no repair on its card yet (its first launch) · the others were launched before
      repairCard: (pr) => (pr === 46596 ? { stage: null, rounds: 0 } : { stage: { s: 'launched', owner: 'FLEET-BATCH#1' }, rounds: 1 }),
      recordCard: () => ({ id: 'card' }),
      // the stranded PR's launch runs the real batch path (its result → batch.log) · the relaunches are only recorded here
      launch: (_argv, goalsFile, logFile) => { launched.push(goalsFile); if (goalsFile.includes('/rro-46596-')) batches.push(rr.runBatch(goalsFile, logFile)); return { ok: true, pid: 1 }; },
      close: async () => false, reviewVerdict: () => null,
    };
    const owners: OwnerOutcome[] = [];
    const h = repairOwnerHandlers({ ports, stateRoot: state, now: () => new Date('2026-12-17T07:00:00Z'), repairs: () => [repair(strandedPr), repair(timeoutPr), repair(lostPr)], owners });
    await h['review-reject-owner-plan']!({} as never);
    await h['review-reject-owner-act']!({} as never);
    const hc = repairOwnerHandlers({ ports, stateRoot: capState, now: () => new Date('2026-12-17T07:00:00Z'), repairs: () => [repair(capPr)], owners });
    await hc['review-reject-owner-plan']!({} as never);
    await hc['review-reject-owner-act']!({} as never);
    await Promise.all(batches);
    // the next waiver run: its plan reads every finished launch into the attempt ledger (the stranded PR's batch result among them)
    const owners2: OwnerOutcome[] = [];
    await repairOwnerHandlers({ ports: { ...ports, launch: () => ({ ok: true, pid: 2 }) }, stateRoot: state, now: () => new Date('2026-12-17T08:00:00Z'), repairs: () => [], owners: owners2 })['review-reject-owner-plan']!({} as never);
    const s1p = rr.pushed();
    const s5 = noCarryShape(rr.repo, 46596, rr.head, s1p.newHead, mutation);
    const s6 = ownClearShape(dir, rr.repo, 46596, rr.head, s1p.newHead, mutation);
    const goalOf = (pr: number): { timeoutMin?: number; avoidHosts?: string[] } | null => {
      const f = launched.find(g => g.includes(`rro-${pr}-`));
      return f ? (JSON.parse(readFileSync(f, 'utf8')) as { timeoutMin?: number; avoidHosts?: string[] }[])[0]! : null;
    };
    const kindOf = (pr: number) => owners.find(o => o.pr === pr)?.status ?? null;
    const g2 = goalOf(45910); const gCap = goalOf(45911); const g3 = goalOf(46257);
    const room = avoidRoom({ slots: { msb1: 15, minim5: 4 }, skipped: [] }, g3?.avoidHosts ?? []);
    const ledgerFile = repairLedgerPath(state, policy);
    const rows = readRepairLedger(ledgerFile);
    const stranded = rows.find((r): r is Extract<typeof r, { kind: 'attempt' }> => r.kind === 'attempt' && r.pr === 46596);
    return {
      s1: { remoteIsFix: s1p.remoteIsFix, branches: s1p.branches },
      s2: { kind: kindOf(45910), timeoutMin: g2?.timeoutMin ?? null },
      s2cap: { firstMin: 180, kind: kindOf(45911), timeoutMin: gCap?.timeoutMin ?? null },
      s3: { kind: kindOf(46257), avoidHosts: g3?.avoidHosts ?? null, room: Object.keys(room.slots) },
      // ④ the KPI is read from the ledger the plan wrote — the stranded PR's row comes from its real batch result
      ledger: { file: existsSync(ledgerFile), attempts: rows.filter(r => r.kind === 'attempt').length,
        stranded: stranded ? { result: stranded.result, newHeadIsRemote: !!stranded.newHead && s1p.newHead.startsWith(stranded.newHead), wallclockMin: stranded.wallclockMin } : null },
      kpi: repairKpi(rows).line,
      s5,
      s6,
    };
  } finally { repairOwnerMutation.skipAttemptRecord = false; repairOwnerMutation.resultAlwaysPushed = false; }
}

/** The literal expectations (independent of the product): 50 + 10 × 1 must + 2 × 2 files = 64 → min 60 … → 64 · step 1 × 150 % = 96. */
export const EXPECTED: RepairDoorObserved = {
  s1: { remoteIsFix: true, branches: ['fleet/implement-fleet-proposal-close-on-parent-land'] },
  s2: { kind: 'relaunched', timeoutMin: 96 },
  // ① 180 (the first cap) × 150 % = 270 (relaunch_max_min) — never 180 again
  s2cap: { firstMin: 180, kind: 'relaunched', timeoutMin: 270 },
  s3: { kind: 'relaunched', avoidHosts: ['msb1'], room: ['minim5'] },
  // the stranded PR's first wallclock: 50 + 10 × 1 must + 2 × 2 files = 64
  ledger: { file: true, attempts: 3, stranded: { result: 'pushed', newHeadIsRemote: true, wallclockMin: 64 } },
  kpi: 'Elan repaired PRs 0 (pushed head with PASS) · repair launches pushed 1/3 · re-review PASS 0 · FAIL 0 · pending 1 · timeout 1 · lease-lost 1',
  s5: { carried: false, admit: false, admitIfCarried: true, marked: true, absenceMarked: false, absenceOrdinary: true, absenceStackedOnMark: false, absenceStackedNewClear: true, absenceMarkedNewClear: true, absenceUnreadable: false },
  s6: { sameDiff: true, beforeOwnClear: false, afterOwnClear: true, unreadableOutsideBefore: false, unreadableOutsideAfter: true, noFailOutsideBefore: true,
    docsInWindow: [false, true], docsOutsideWindow: [false, true], noAbsenceRow: [false, true] },
};

export async function runRepairDoorScene(mutation?: RepairDoorMutation): Promise<{ ok: boolean; observed: RepairDoorObserved; diff: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'sim-repair-door-'));
  try {
    const observed = await repairDoorScene(dir, mutation);
    const bad = (Object.keys(EXPECTED) as (keyof RepairDoorObserved)[]).filter(k => JSON.stringify(observed[k]) !== JSON.stringify(EXPECTED[k]));
    return { ok: bad.length === 0, observed, diff: bad.map(k => `${k}: want ${JSON.stringify(EXPECTED[k])} got ${JSON.stringify(observed[k])}`).join(' · ') };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'REVIEW-REJECT-REPAIR-DOOR-FIX',
    title: 'Review-reject repair door: stranded → pushed to the PR branch · timeout → policy wallclock relaunch · lease lost → relaunch elsewhere · KPI n/m',
    async run(ctx) {
      const r = await runRepairDoorScene();
      ctx.recorder.event('repair-door', { observed: r.observed });
      return r.ok ? { ok: true } : { ok: false, diff: r.diff, reason: r.diff };
    },
  },
];
