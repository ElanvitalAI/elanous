// GOAL-LAND-REVIEW-FAIL-BLOCKS-AT-MERGE-PROOF (0.4.16 P0 · 12-15 #45922 · contract seat-state OP contracts-1215).
// 12-15 07:42 KST terra saved FAIL (core must 1 · security 0) on #45922 @7309ed18 · 07:43 an OP hand took the line off hq-lane ·
// 07:44:55 the review-waiver tick wrote DELEGATION:CROWN-1205-1143-OVER-STRICT for that head (triage recheck: the unclassified
// must → edge) · 07:50:56 the green intake re-added «45922|p1 green-intake» from a fresh msb1 receipt · 07:57 the train landed it.
// The train DID re-read the admission at the merge step (live.ts verifyReceipt → boardingEnvelope → reviewHoldOf); the admission
// answered «waived» (the delegation). What let the OP-removed head back on the lane was the intake: the removal had no record.
//
// Only the outer boundaries are fakes: GitHub (prNow), the merge / build / bundle-check ports and the review store's location. The
// git repo is a real sim repo (refs/pull/N/head · origin/main · the shared local-git snapshot), the intake is the real resolveCars,
// the land verify is the real live port (livePorts(...).verifyReceipt → boardingEnvelope → reviewHoldOf), the admission is the real
// reviewAdmission (shipped land-review-hold.yaml) over the real readers (review-results files → createReviewIndex · the waiver
// ledger → readReviewWaivers), the train is the real serve loop ⊕ train graph (shipped land-train.yaml).
//   C1 / U1  a docs-only car boards with no review, a code car boards on a PASS; a FAIL (must 1 · security 0) is saved for each head
//            while the bundle check runs → neither merges · one `train.review-fail-at-merge` row each · parked «hold: review FAIL
//            after boarding: …» · their lines stay queued · the clean train-mate lands. A FAIL saved after the pre-land
//            revalidation, right before its own merge (the per-car re-read), parks too.
//            Mutation: a merge step that keeps the boarding-time verdict merges both FAIL cars (the hole this pins shut).
//   E1       a FAIL with must 0 · security 0 (classified edge only) saved while waiting stays non-blocking → lands · the incident
//            shape (FAIL must 1, then a delegated over-strict waiver on the same head) is admitted by the policy door → lands.
//   C2 / U1  the real green intake ⊕ the real drop door (dropQueueLine · queueDropReader · the serve's port): the dropped PR@head
//            is not re-added from a fresh GREEN of the same head (two sweeps ⊕ a restart) · one «dropped» skip names who and why ·
//            a new head boards again — also when its GREEN arrives before the facts move off the dropped head · an undropped PR is
//            admitted · a drop of an old head keeps a queued line of a newer head · an unreadable drop file admits nothing.
//            Mutation: no drop port = re-added (the 07:50 shape).
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { localGitLatestPath, type LocalGitLatestState } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { OpsValueStore } from '../../../kit/ops-values/store.js';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import type { LandDeps, PrInfo } from '../../../land-graph/land-graph.js';
import { createReviewIndex, loadReviewHoldPolicy, readReviewWaivers, reviewAdmission } from '../../../land-graph/review-hold.js';
import { REVIEW_FAIL_AFTER_BOARDING, runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { createGreenIntake, type GreenPr } from '../../../land-graph/train/green-intake.js';
import { livePorts, loadLandTrainPolicyFile, resolveCars, type LivePaths } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { dropQueueLine, queueDropFile, queueDropReader } from '../../../land-graph/train/queue-drop.js';
import { fileQueueStore, parseQueue, serveQueue, type QueueLine, type ServeDeps } from '../../../land-graph/train/queue.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const FAIL_AT = '2026-12-14T22:42:42.135Z';     // the 12-15 FAIL instant (07:42 KST)
const WAIVER_AT = '2026-12-14T22:44:55.280Z';   // the delegated waiver (07:44:55 KST)
const DECIDE_AT = Date.parse('2026-12-14T22:57:00Z');
const OVER_STRICT = 'DELEGATION:CROWN-1205-1143-OVER-STRICT';
const REVIEWER = 'sim-reviewer';

const DOCS = 45922;   // boards with no review (docs only · not required) — FAIL saved while it waits
const CODE = 45923;   // boards on a PASS — FAIL saved while it waits
const MATE = 45924;   // clean train-mate (PASS) — lands
const LATE = 45925;   // FAIL saved after the pre-land revalidation, right before its own merge
const FILES: Record<number, string> = { [DOCS]: 'docs/notes/slot-ledger.md', [CODE]: 'src/sim/code.ts', [MATE]: 'src/sim/mate.ts', [LATE]: 'src/sim/late.ts' };

type Saved = { verdict: 'pass' | 'fail'; must: string[]; findings: { text: string; class: 'core' | 'edge' }[]; at: string };
const PASS: Saved = { verdict: 'pass', must: [], findings: [], at: '2026-12-14T22:40:00.000Z' };
const CORE = 'The declared refusal path is not exercised: a ledger that reads but cannot be written is never synthesised.';
const CORE_FAIL: Saved = { verdict: 'fail', at: FAIL_AT, must: [CORE],
  findings: [{ text: CORE, class: 'core' }, { text: 'Re-run the typecheck on an isolated checkout with dependencies installed.', class: 'edge' }] };
const EDGE_FAIL: Saved = { verdict: 'fail', at: FAIL_AT, must: [],
  findings: [{ text: 'Re-run the slot simulation on a head merged with the overlapping open PR.', class: 'edge' }] };

/** One world: a real sim git repo (one commit per PR on refs/pull/N/head) ⊕ the shared local-git snapshot ⊕ the review store. */
function world(root: string) {
  const stateRoot = join(root, 'state');
  const configRoot = join(root, 'config');
  const repo = join(root, 'repo');
  mkdirSync(repo, { recursive: true });
  mkdirSync(join(configRoot, 'review-results'), { recursive: true });
  mkdirSync(join(stateRoot, 'land-graph'), { recursive: true });
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', ...args], { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '-q');
  git('commit', '-qm', 'main', '--allow-empty');
  const mainSha = git('rev-parse', 'HEAD');
  git('update-ref', 'refs/remotes/origin/main', mainSha);
  git('remote', 'add', 'origin', repo);   // verifyReceipt fetches refs/pull/N/head from origin
  const heads = new Map<number, string>();
  for (const [n, file] of Object.entries(FILES)) {
    git('checkout', '-q', '--detach', mainSha);
    mkdirSync(join(repo, dirname(file)), { recursive: true });
    writeFileSync(join(repo, file), `PR ${n}\n`);
    git('add', file);
    git('commit', '-qm', `PR ${n}`);
    const h = git('rev-parse', 'HEAD');
    git('update-ref', `refs/pull/${n}/head`, h);
    heads.set(Number(n), h);
  }
  // the shared snapshot the train reads heads from (keyed by the origin slug, as live.ts snapshotTarget derives it)
  const slug = /[:/]([^/:]+\/[^/]+?)(?:\.git)?$/.exec(repo)?.[1] ?? null;
  const now = Date.now();
  const snapshot: LocalGitLatestState = { v: 1, slug, repo, mainRef: 'refs/remotes/origin/main', mainSha, prRefPrefix: 'refs/remotes/origin/pr',
    prHeads: Object.fromEntries([...heads].map(([n, h]) => [n, h])), lastOkAt: now, lastTryAt: now, lastError: null, lastFailure: null,
    lastRecovery: null, refreshes: 1, failures: 0 };
  const snapshotPath = localGitLatestPath(stateRoot, { slug, cwd: repo });
  mkdirSync(dirname(snapshotPath), { recursive: true });
  writeFileSync(snapshotPath, JSON.stringify(snapshot));
  const paths: LivePaths = { seatState: stateRoot, stateRoot, repo, tools: repo, ledgerFile: join(stateRoot, 'train.jsonl'),
    landLock: join(stateRoot, 'land.lock'), predictorFile: join(stateRoot, 'predictor.json'), knowhowFile: join(stateRoot, 'knowhow.md') };
  const policy = loadReviewHoldPolicy();
  const save = (pr: number, r: Saved) => writeFileSync(join(configRoot, 'review-results', `pr-${pr}-${heads.get(pr)!.slice(0, 12)}.json`), JSON.stringify({
    pr: String(pr), model: REVIEWER, verdict: r.verdict, findings: r.findings, securityFindings: [], mustFix: r.must, shouldFix: [],
    reviewed: true, invalid: false, headCommit: heads.get(pr), at: r.at }));
  const waive = (pr: number, by: string, at: string) => appendFileSync(join(stateRoot, policy.waiverLedger),
    `${JSON.stringify({ pr, head: heads.get(pr), by, reason: 'Summary: [review-over-strict] [review-triage:auto] sim', via: 'policy', at })}\n`);
  const pr = (n: number): PrInfo => ({ number: n, head: heads.get(n)!, base: 'main', draft: false, state: 'OPEN', title: `Sim #${n}`, author: 'sim', files: [FILES[n]!] });
  // GitHub is the fake boundary (prNow) · the review store is read by the real readers on every call (no cache across a save)
  const deps = {
    stateRoot, now: () => new Date(DECIDE_AT),
    async prNow(n: number) { return pr(n); },
    receipt: (n: number, h: string) => ({ dir: join(stateRoot, 'green', `${n}-${h.slice(0, 12)}-sim`), head: h, host: 'sim', focused: [], rawDir: stateRoot }),
    reviewHold: (p: PrInfo) => reviewAdmission({
      pr: p.number, head: p.head, title: p.title, labels: [], files: p.files, landHold: null, pregateSecurity: { status: 'PASS', candidates: 0 },
      postLand: true, now: DECIDE_AT, reviews: createReviewIndex(configRoot, () => true)(p.number), waivers: readReviewWaivers(stateRoot, policy, p.number),
      carries: () => ({ same: false, unmeasured: false, reason: 'sim: one head per PR' }),
    }, policy),
  } as unknown as LandDeps;
  for (const n of [CODE, MATE, LATE]) save(n, PASS);
  return { paths, deps, heads, save, waive };
}
type World = ReturnType<typeof world>;

/** One serve run over `prs` · `during` saves reviews while the bundle check runs (or, for `late`, before its own merge-step re-read)
 *  · `frozen` = the mutation: the merge step answers the verdict the car boarded with. */
async function serveOnce(w: World, prs: readonly number[], during: (pr: number) => void, opts: { frozen?: boolean; late?: number } = {}) {
  const policy = parseLandTrainPolicy(loadLandTrainPolicyFile());
  const live = livePorts(policy, w.paths, () => {}, w.deps);
  let lines: QueueLine[] = prs.map(pr => ({ pr, note: `p1 head=${w.heads.get(pr)!.slice(0, 12)} receipt=${pr}-sim` }));
  const events: Record<string, unknown>[] = []; const merged: number[] = [];
  const first = new Map<number, Awaited<ReturnType<NonNullable<TrainPorts['verifyReceipt']>>>>();
  const reads = new Map<number, number>();
  let saved = false; let t = 0; let ticks = 0;
  const ports: TrainPorts = {
    main: async () => 'c'.repeat(40),
    build: async (_main, cars) => ({ commit: 'd'.repeat(40), merged: [...cars], conflicts: [] }),
    check: async (_commit, _main, cars) => {
      if (!saved) { saved = true; for (const c of cars) if (c.pr !== opts.late) during(c.pr); }
      return { verdict: 'green', detail: 'sim shards green' };
    },
    async verifyReceipt(car) {
      const n = (reads.get(car.pr) ?? 0) + 1; reads.set(car.pr, n);
      // reads: 1 = verify-receipts (boarding) · 2 = land pre-revalidation · 3 = the per-car re-read right before its merge
      if (car.pr === opts.late && n === 3) during(car.pr);
      const got = await live.verifyReceipt!.call({ ...live, ledger: (e: Record<string, unknown>) => { events.push(e); } }, car);
      if (!first.has(car.pr)) first.set(car.pr, got);
      return opts.frozen ? first.get(car.pr)! : got;
    },
    land: async (car) => { merged.push(car.pr); return { landed: true, detail: 'sim merge', mergeSha: 'e'.repeat(40) }; },
    now: () => t,
    ledger: (e) => { events.push(e); },
  };
  const deps: ServeDeps = {
    queue: { read: () => lines, take: (taken) => { lines = lines.filter(l => !taken.includes(l.pr)); },
      requeue: (back) => { lines = [...back, ...lines.filter(l => !back.some(b => b.pr === l.pr))]; } } as ServeDeps['queue'],
    resolve: (numbers) => resolveCars(numbers, w.paths, w.deps, undefined, () => null),
    runTrain: (cars, hooks) => runLandTrain(cars, ports, policy, hooks?.onCarLeft ? { onCarLeft: hooks.onCarLeft } : {}),
    ledger: (e) => { events.push(e); },
    wait: async (ms) => { ticks++; t += ms; },
    now: () => t,
    stop: () => ticks > 40,
  };
  await serveQueue(deps, policy);
  return { merged, events, lines: () => lines.map(l => l.pr) };
}

/** The live merge door itself: a FAIL that arrives after every re-read, while the car waits for the merge lock (12-19 #48337: 12 seconds
 *  before its merge). Only the land command is a stand-in; it leaves a file when it runs. */
async function underLock(w: World, fail: boolean) {
  const ran = join(w.paths.tools, 'land-command-ran');
  writeFileSync(join(w.paths.tools, 'op-direct-land-v2.sh'), `touch '${ran}'\necho 'OK batch-preflight'\n`);
  mkdirSync(join(w.paths.stateRoot, 'land-graph', 'train-receipts'), { recursive: true });
  const events: Record<string, unknown>[] = [];
  const store = OpsValueStore.open(w.paths.stateRoot)!;
  try {
    for (const [key, value] of [['system_share_pct', 100], ['system_lands.named', 'source'], ['system_lands.left', 9]] as const)
      store.set(`land-train.yaml#${key}`, value, 'OP', 'sim', null, new Date().toISOString());
  } finally { store.close(); }
  let asked = 0;
  const live = livePorts(parseLandTrainPolicy(loadLandTrainPolicyFile()), w.paths, () => {}, w.deps);
  const head = w.heads.get(CODE)!;
  const r = await live.land.call({ ...live, ledger: (e: Record<string, unknown>) => { events.push(e); } },
    { pr: CODE, head, files: [FILES[CODE]!], changedLines: 1, priorRefusals: 0, receipt: `${CODE}-sim` },
    { main: execFileSync('git', ['rev-parse', 'origin/main'], { cwd: w.paths.repo, encoding: 'utf8' }).trim(), commit: head, prs: { [CODE]: head }, checks: 'sim' }, undefined, () => { if (fail && ++asked === 2) w.save(CODE, CORE_FAIL); return true; }); // the second call holds the merge lock
  return { landed: r.landed, ran: existsSync(ran), row: events.some(e => e.event === 'train.review-fail-at-merge' && e.pr === CODE) };
}

async function mergeStep(ctx: SimWorldScenarioContext) {
  const base = join(ctx.universeRoot, `merge-step-${ctx.engine}-s${ctx.seed}`);
  const coreFail = (w: World) => (pr: number) => { if (pr === DOCS || pr === CODE || pr === LATE) w.save(pr, CORE_FAIL); };
  const w1 = world(join(base, 'c1'));
  const boardedDocs = await resolveCars([DOCS], w1.paths, w1.deps, undefined, () => null);
  const c1 = await serveOnce(w1, [DOCS, CODE, MATE], coreFail(w1));
  const w2 = world(join(base, 'late'));
  const late = await serveOnce(w2, [LATE], coreFail(w2), { late: LATE });
  const w3 = world(join(base, 'frozen'));
  const frozen = await serveOnce(w3, [DOCS, CODE, MATE], coreFail(w3), { frozen: true });
  const w4 = world(join(base, 'edge'));
  const edge = await serveOnce(w4, [CODE], (pr) => w4.save(pr, EDGE_FAIL));
  const w5 = world(join(base, 'waived'));
  const waived = await serveOnce(w5, [CODE], (pr) => { w5.save(pr, CORE_FAIL); w5.waive(pr, OVER_STRICT, WAIVER_AT); });
  const waivedVia = (() => { const a = w5.deps.reviewHold!({ number: CODE, head: w5.heads.get(CODE)!, title: 'x', files: [FILES[CODE]!] } as PrInfo, null); return a?.admit ? a.via : a?.cls; })();
  const lockFail = await underLock(world(join(base, 'lock-fail')), true);
  const lockPass = await underLock(world(join(base, 'lock-pass')), false);
  const rf = (r: { events: Record<string, unknown>[] }) => r.events.filter(e => e.event === 'train.review-fail-at-merge').map(e => e.pr as number).sort();
  const parked = (r: { events: Record<string, unknown>[] }, pr: number) => r.events.some(e => e.event === 'train.parked' && e.pr === pr
    && String(e.why).startsWith(`hold: ${REVIEW_FAIL_AFTER_BOARDING}: review fail by ${REVIEWER} on this head`));
  return {
    observed: {
      docsBoardedWithoutReview: boardedDocs.cars[0]?.boarding?.lane === 'board' && !boardedDocs.cars[0]?.reviewRequired,
      c1Merged: [...c1.merged].sort(), c1ReviewFailAtMerge: rf(c1), c1ParkedDocs: parked(c1, DOCS), c1ParkedCode: parked(c1, CODE),
      c1LinesKept: [DOCS, CODE].every(pr => c1.lines().includes(pr)),
      lateMerged: late.merged, lateReviewFailAtMerge: rf(late), lateParked: parked(late, LATE),
      frozenMerged: [...frozen.merged].sort(),
      edgeOnlyMerged: edge.merged, edgeOnlyReviewFailAtMerge: rf(edge),
      waivedMerged: waived.merged, waivedVia, lockFail, lockPass,
    },
    expected: {
      docsBoardedWithoutReview: true,
      c1Merged: [MATE], c1ReviewFailAtMerge: [DOCS, CODE], c1ParkedDocs: true, c1ParkedCode: true, c1LinesKept: true,
      lateMerged: [], lateReviewFailAtMerge: [LATE], lateParked: true,
      frozenMerged: [DOCS, CODE, MATE],
      edgeOnlyMerged: [CODE], edgeOnlyReviewFailAtMerge: [],
      waivedMerged: [CODE], waivedVia: 'waiver',
      lockFail: { landed: false, ran: false, row: true }, lockPass: { landed: true, ran: true, row: false },
    },
  };
}

const hexHead = (salt: string, n: number) => `${salt}${n.toString(16)}`.padEnd(40, salt).slice(0, 40);

async function intake(ctx: SimWorldScenarioContext) {
  const root = join(ctx.universeRoot, `intake-${ctx.engine}-s${ctx.seed}`);
  const policy = parseLandTrainPolicy(loadLandTrainPolicyFile());
  const limits = { cap: policy.intake.greenReadmitCap!, tickMs: policy.intake.idleSec * 1000, windowMs: policy.train.receiptMaxAgeMin * 60_000 };
  const H1 = hexHead('a', DOCS); const H2 = hexHead('f', DOCS); const HM = hexHead('b', MATE);
  const setup = (name: string, dropFile?: string) => {
    const dir = join(root, name, 'GREEN');
    const queueFile = join(root, name, 'hq-lane.queue');
    mkdirSync(dir, { recursive: true });
    writeFileSync(queueFile, `${MATE + 100}|p1 head=${'9'.repeat(12)} receipt=other\n${DOCS}|p1 head=${H1.slice(0, 12)} receipt=${DOCS}-${H1.slice(0, 12)}-minim5\n`);
    const queue = fileQueueStore(queueFile);
    const prHead = new Map<number, string>([[DOCS, H1], [MATE, HM]]);
    const rows: Record<string, unknown>[] = [];
    const ledgerFile = join(root, name, 'train.jsonl');
    const facts = (pr: number): GreenPr => ({ head: prHead.get(pr)!, state: 'OPEN', draft: false, roundCap: false });
    const drops = dropFile ?? queueDropFile(queueFile);
    const deps = (withDrops: boolean) => ({ dir, queue, ledgerFile, ledger: (r: Record<string, unknown>) => { rows.push(r); appendFileSync(ledgerFile, `${JSON.stringify(r)}\n`); },
      facts: async (prs: readonly number[]) => new Map(prs.filter(pr => prHead.has(pr)).map(pr => [pr, facts(pr)])),
      readCurrent: (pr: number) => prHead.has(pr) ? facts(pr) : undefined,
      // the identity door answers a measured mismatch for another head (each sim head is its own PR-own diff)
      carries: (_pr: number, receiptHead: string, h: string) => receiptHead === h ? { same: true as const, via: 'same-head' as const, patchId: '' }
        : { same: false as const, unmeasured: false, reason: 'sim: PR-own diff changed' },
      ...(withDrops ? { dropped: queueDropReader(drops) } : {}) });
    const green = (pr: number, h: string) => writePregateReceipt(join(dir, `${pr}-${h.slice(0, 12)}-msb1`), { pr, head: h, status: 'LIGHT_PASS_NOT_FULL_GATE' });
    const queued = () => parseQueue(queue.snapshot());
    return { queue, queueFile, prHead, rows, deps, green, queued };
  };
  const run = async (name: string, withDrops: boolean) => {
    const s = setup(name);
    // 07:43 the OP hand takes the line off with its reason (the one door) · 07:48 a fresh msb1 GREEN of the SAME head
    const dropped = dropQueueLine(s.queue, queueDropFile(s.queueFile), { pr: DOCS, head: H1, by: 'OP', why: 'r1 core FAIL (must 1) — repair before landing' });
    s.green(DOCS, H1); s.green(MATE, HM);
    const first = createGreenIntake(s.deps(withDrops), limits);
    await first.sweep(); await first.sweep();
    await createGreenIntake(s.deps(withDrops), limits).sweep();   // a serve restart
    const afterSameHead = s.queued().map(l => l.pr);
    // the new head's GREEN arrives BEFORE the facts move off the dropped head · then the facts catch up
    s.green(DOCS, H2);
    await first.sweep();
    const beforeFactsMove = s.queued().some(l => l.pr === DOCS);
    s.prHead.set(DOCS, H2);
    await first.sweep();
    const afterNewHead = s.queued().find(l => l.pr === DOCS)?.note ?? null;
    const skips = s.rows.filter(r => r.event === 'train.green-intake-skip' && r.why === 'dropped' && r.pr === DOCS);
    return { dropped, afterSameHead, beforeFactsMove, afterNewHead, skips };
  };
  const on = await run('drops', true);
  const off = await run('no-drop-port', false);
  // a drop of the old head while a newer head's line is queued keeps that line
  const keep = setup('keep-new-head');
  keep.queue.transact(before => before.replace(`head=${H1.slice(0, 12)}`, `head=${H2.slice(0, 12)}`));
  const keepRes = dropQueueLine(keep.queue, queueDropFile(keep.queueFile), { pr: DOCS, head: H1, by: 'OP', why: 'old head core FAIL' });
  // an unreadable drop file (a directory) admits nothing this sweep
  const badDrops = join(root, 'unreadable', 'drops-as-dir');
  mkdirSync(badDrops, { recursive: true });
  const bad = setup('unreadable', badDrops);
  bad.green(MATE, HM);
  await createGreenIntake(bad.deps(true), limits).sweep();
  return {
    observed: {
      dropRemovedLine: on.dropped?.removed.length === 1 && on.dropped.kept.length === 0, dropKeptOtherPr: on.afterSameHead.includes(MATE + 100),
      sameHeadReAdded: on.afterSameHead.includes(DOCS), undroppedAdmitted: on.afterSameHead.includes(MATE),
      droppedSkipRows: on.skips.length, droppedSkipNamesWho: on.skips.every(r => (r.drop as { by?: string } | undefined)?.by === 'OP' && /r1 core FAIL/.test(String((r.drop as { why?: string }).why))),
      newHeadQueuedBeforeFactsMove: on.beforeFactsMove,
      newHeadBoards: on.afterNewHead?.startsWith(`p1 green-intake head=${H2.slice(0, 12)}`) ?? false,
      mutationSameHeadReAdded: off.afterSameHead.includes(DOCS),
      oldHeadDropKeepsNewHeadLine: keepRes?.removed.length === 0 && keepRes.kept.length === 1 && keep.queued().some(l => l.pr === DOCS && l.note.includes(H2.slice(0, 12))),
      unreadableDropsAdmitted: bad.queued().some(l => l.pr === MATE),
      unreadableDropsRow: bad.rows.some(r => r.event === 'train.green-intake-drops-unreadable'),
    },
    expected: {
      dropRemovedLine: true, dropKeptOtherPr: true,
      sameHeadReAdded: false, undroppedAdmitted: true,
      droppedSkipRows: 2, droppedSkipNamesWho: true,   // one per PR@head per process: the serve process ⊕ the restarted one
      newHeadQueuedBeforeFactsMove: false,
      newHeadBoards: true,
      mutationSameHeadReAdded: true,
      oldHeadDropKeepsNewHeadLine: true,
      unreadableDropsAdmitted: false, unreadableDropsRow: true,
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REVIEW-FAIL-BLOCKS-AT-MERGE-PROOF',
  title: 'A review FAIL saved after boarding parks the car at the merge step · a dropped PR@head is not re-added by the green intake',
  async run(ctx) {
    const a = await mergeStep(ctx);
    const b = await intake(ctx);
    const observed = { ...a.observed, ...b.observed };
    const expected = { ...a.expected, ...b.expected };
    const wrong = Object.keys(expected).filter(k => JSON.stringify((observed as Record<string, unknown>)[k]) !== JSON.stringify((expected as Record<string, unknown>)[k]));
    ctx.recorder.event('land.review-fail-at-merge', { observed });
    ctx.recorder.event('simkit.metric', { name: 'review-fail-merged', shipped: a.observed.c1Merged.filter(pr => pr !== MATE).length, mutation: a.observed.frozenMerged.filter(pr => pr !== MATE).length });
    if (wrong.length) return { ok: false, reason: 'observed ≠ expected', diff: wrong.map(k => `${k}=${JSON.stringify((observed as Record<string, unknown>)[k])} (want ${JSON.stringify((expected as Record<string, unknown>)[k])})`).join(' · ').slice(0, 900) };
    return { ok: true };
  },
}];
