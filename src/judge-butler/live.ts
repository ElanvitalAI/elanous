import { reviewWordsFor } from '../kit/requirement-judge/scene-reading.js';
import { judgeEvidenceDemand } from '../kit/stage-slots/judge-evidence.js';
import { scopeFactsForCell } from '../kit/requirement-judge/contract-review.js';
import { judgeCostLastHour } from '../kit/judge-queue/stage-owner.js';
import { mainOverlap } from '../kit/land-overlap/index.js';
import { signOrders, signOrderSql } from '../kit/judge-standards/sign-orders.js';
import { landTrainQueuePath, parseQueue } from '../land-graph/train/queue.js';
import { TickBudgetExpired, tickTimeoutMs } from '../kit/tick-clock/index.js';
import { simSceneIndex } from '../kit/requirement-judge/sim-evidence-scenes.js';
import { classifyBoardRequirements, decomposeDoneCriterion, judgeLlmRoute } from '../kit/requirement-judge/index.js';
import { gitSceneSourceAt, SIM_E4_PREFIX, type MainRedScene, type SimSummaryIn } from '../kit/requirement-judge/sim-evidence.js';
import { roundSimSummaries } from '../kit/requirement-judge/sim-evidence-receipts.js';
// 판정 집사 — live I/O: the view from the real ledgers, the ports onto the real doors, the mail voice inbox, the configured LLM.
// Every reader fails open into «unknown» (never «0»): an unknown PR fact keeps the cell unsigned, it never signs it.
import { spawnElanous, spawnElanousSync } from '../instance/spawn-elanous.js';
import { memoStats } from '../kit/hq-git-offload/index.js';
import { debug } from '../debug/log.js';
import { homedir } from 'node:os';
import { readFileSync, statSync } from 'node:fs';
import { loadRestrictionSnapshot, type RestrictionSnapshot } from '../kit/restriction-policy/restrictions.js';
import { join } from 'node:path';
import { gitAt } from '../git-fs/smart-run.js';
import { runGhCliWithResult } from '../git-fs/gh-cli.js';
import { sceneRunOnMain, sceneRunsMoreThan, type SceneOnMain } from '../kit/requirement-judge/scene-on-main.js'; import { landedIn, prDelta } from '../kit/smart-merge/delta.js'; import { carryProofKept } from '../kit/smart-merge/carry-kept.js';
import { peekOpenPrHeads } from '../kit/gh-governor/open-pr-snapshot.js';
import { handleGoalFloorMissRefusal } from '../kit/gate-desk/index.js';
import { liveRepairConductorFleet } from '../kit/elan-implement/live.js';
import { resolveRepoRefSha } from '../git-fs/read-head.js';
import { prFactsPolicyHash } from '../kit/pr-facts/envelope.js';
import { liveFactsSources } from '../kit/pr-facts/live-sources.js';
import { readReleaseGraphVersion, resolveCurrentVersion } from '../ops-dashboard/current-version.js';
import { liveCutEvidence, liveWorkingVersion } from '../release-loop/working-version.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { addHold, expireDue, isSecurityHold, liftHold, readHolds, signStopNow } from '../hold-ledger/hold-ledger.js';
import { appendOnce, loadFederationLadder, openHands } from '../msg/hand-raise-ladder.js';
import { canonicalMessageAddress, defaultMsgStorePath, openMsgStore, type MsgStore } from '../msg/msg-store.js';
import { tickChecklist } from '../kit/judge-queue/checklist.js';
import { roundBoardIndex, roundConductorReader } from '../kit/judge-queue/round-readers.js';
import { ensureLiveDebt } from '../release-loop/sim-forward-hole.js';
import { registeredCellIds } from '../release-loop/feature-store.js';
import { mainRedCell } from '../kit/cell-proof/main-red-list.js';
import { addItem, appendEvidenceLine, checklistHistory, judgeCellInput, judgeHistoryMarks, listChecklist, setItemIfSnapshot, type ChecklistItem } from '../release-loop/checklist.js';
import { evidencePrRefs, HQ_REPO_DIR, readGreenTriageSources } from '../release-loop/green-triage.js';
import { installedBuildSha, readLiveBlocks } from '../fed-observe/sources-live.js';
import type { ButlerPorts, ButlerView, HandIn } from './body.js';
import { inJudgeDomain } from './body.js';
import { policiesDir } from '../kit/ops-values/reader.js';
import { fleetFacts } from '../kit/pr-facts/fleet.js';
import { liveOrderedFactsRead, memoReceipt, stampedCells } from '../kit/pr-facts/read-order.js';
import { undoStoreRoot } from '../kit/undo-records/store.js';
import { liveUndoReviewContext } from '../kit/requirement-judge/undo-row-review.js';
import { factsQueueRevision, handOffFacts, readFirst, triedFacts } from '../kit/pr-facts/facts-reader.js';
import { handOffRemeasure } from '../kit/undo-records/remeasure-live.js';
import { enqueueUndoMeasurement } from '../kit/undo-records/measurement-goal.js';
import { liveFactsBatch } from '../kit/pr-facts/live-reader.js';
import { livePostLandReviews } from '../kit/review-loop/postland-supply.js';
import { linkedSimEvidence, passedSceneRuns } from '../kit/requirement-judge/sim-link.js';
import { readRoundRoad, roundReadMemo } from '../kit/judge-round/sign-road.js';
import { simNotes } from '../kit/pr-facts/sim-notes.js';
import { BUTLER_SEAT, butlerHome, fileMemory } from './memory.js';
import { fileLeaseStore, indexActiveLeases } from '../nexus/cell-writer-lease.js';
import type { VoiceInbox, VoiceLlm, VoiceMessage } from './voice.js';

const refValue = (refs: readonly string[] | undefined, prefix: string): string | undefined => refs?.find(r => r.startsWith(prefix))?.slice(prefix.length);

export interface LiveContext {
  readonly checklist?: ReturnType<typeof tickChecklist>;
  readonly readCellParts?: Readonly<Record<string, { count: number; seconds: number }>>;
  readonly view: ButlerView; readonly ports: ButlerPorts; readonly inbox: VoiceInbox; readonly store: MsgStore; readonly stateRoot: string; close(): void
}

/** JUDGE-COLLECT-BUDGET: the tick's collect budget (agent.yaml collect_budget_sec · collect_carry_max_min) · absent = unbudgeted. */
export interface LiveContextOpts { readonly eventCell?: string; readonly collect?: { readonly budgetSec: number; readonly hardBudgetSec: number; readonly carryMaxMin: number };
  readonly mark?: (name: string, sub?: unknown) => void;
  readonly admit?: (name: string) => boolean;
  readonly observe?: (name: string, row: unknown) => void;
}

export function liveContext(now: Date, opts: LiveContextOpts, parallel: number): Promise<LiveContext>;
export function liveContext(now?: Date, opts?: LiveContextOpts): LiveContext;
export function liveContext(now: Date = new Date(), opts: LiveContextOpts = {}, parallel?: number): LiveContext | Promise<LiveContext> {
  const startedMs = Date.now();
  const { finish } = prepareFacts(now, opts, startedMs);
  return parallel === undefined ? finish() : Promise.resolve(finish());
}

/** Sources are opened by the facts job executor; constructing them performs no per-PR collection. */
const SIGN_ROAD_MS = 120_000;   // not-policy: reads made before the first question; the rest is read at the turn of its cell
const FACTS_ORDER_MS = 20_000;  // not-policy: which PR is read first is worth no more; it took 487 s of a round on 12-27
function prepareFacts(now: Date, opts: LiveContextOpts, startedMs: number) {
  const enter = (name: string): void => {
    opts.mark?.(name);
    if (opts.admit?.(name) === false) throw new TickBudgetExpired();
  };
  enter('collect.prep');
  const stateRoot = effectiveInstanceRoot();
  // TARGET-VERSION (11-27 · same class as #40339): the release in play is release.graph.version read from config.json on
  // every call — never the plan/package fallback while the graph target is set — and a published release is never acted on.
  const target = butlerTarget({ hqRoot: join(homedir(), 'elanous-hq') });
  const version = target.version;
  const checklist = tickChecklist(version);
  const items = checklist.items;
  const board = roundBoardIndex(version);
  const readCellParts: Record<string, { count: number; seconds: number }> = {};
  const timePart = <T>(name: string, fn: () => T): T => {
    const started = performance.now();
    try { return fn(); }
    finally {
      const row = readCellParts[name] ??= { count: 0, seconds: 0 };
      row.count++;
      row.seconds += Math.max(0, performance.now() - started) / 1000; // not rounded here: thousands of short calls would add up to nothing
    }
  };
  const leasePath = join(stateRoot, 'nexus', 'cell-writer-leases.jsonl');
  const leaseStore = fileLeaseStore(leasePath);
  const leaseNowMs = now.getTime();
  let leaseRevision: string | undefined;
  let activeLeases: ReturnType<typeof indexActiveLeases> | undefined;
  const refreshLeases = () => {
    try {
      // Capture the revision before reading so an append during the read is checked again.
      const stat = statSync(leasePath, { bigint: true, throwIfNoEntry: false });
      const revision = stat && `${stat.dev}:${stat.ino}:${stat.mtimeNs}:${stat.size}`;
      if (revision === leaseRevision) return;
      activeLeases = revision === undefined ? undefined : indexActiveLeases(leaseStore.read(), leaseNowMs);
      leaseRevision = revision;
    } catch {
      activeLeases = undefined;
      leaseRevision = undefined;
    }
  };
  opts.mark?.('collect.prep', { step: 'writer-leases', cells: items.length });
  refreshLeases();
  const leaseSeatFor = (cellId: string): string | undefined => activeLeases?.(version, cellId)?.seat;
  const targetItems = opts.eventCell ? items.filter(i => i.id === opts.eventCell && i.status === 'yellow') : items;
  const historyMarks = (() => { try { return judgeHistoryMarks(targetItems.map(i => i.id), stateRoot); } catch { return null; } })();
  const cellInput = (i: ChecklistItem) => judgeCellInput(i, leaseSeatFor(i.id) ?? i.writer?.seat, historyMarks ? historyMarks.get(i.id) : 'unread');
  const cells = targetItems.map(cellInput);
  const triage = readGreenTriageSources({ binding: () => undefined }); // merged only (the butler builds its own binding below)
  const codeRoot = join(import.meta.dir, '..', '..');
  const build = installedBuildSha(codeRoot);
  const policyHash = (() => { try { return prFactsPolicyHash(codeRoot); } catch { return null; } })();
  const deskLive = require('../kit/gate-desk/live.js') as typeof import('../kit/gate-desk/live.js');
  const deskStore = deskLive.liveDeskStore(stateRoot);
  let kinds: ReturnType<typeof deskLive.loadJobKinds> | undefined;
  const deskKinds = () => kinds ??= deskLive.loadJobKinds();
  const pending = new Set<number>(), due = new Set<number>();
  let factsLaneIdle = true;
  const deskJobs = deskStore.list();
  for (const job of deskJobs) if (job.kind === 'pr-facts' && (job.status === 'queued' || job.status === 'running')) factsLaneIdle = false;
  const simJobs = passedSceneRuns(deskStore, deskJobs, BUTLER_SEAT, version);
  const landingPrs = new Set<number>();
  try { for (const row of parseQueue(readFileSync(landTrainQueuePath(stateRoot), 'utf8'))) landingPrs.add(row.pr); }
  catch { /* the old queue may be absent */ }
  const prs = cells.filter(c => c.status === 'yellow' || (simJobs.has(c.id) && c.evidence?.includes(SIM_E4_PREFIX)))
    .flatMap(c => evidencePrRefs(c.evidence ?? '')).filter(pr => triage.merged.has(pr));
  const queueRevision = factsQueueRevision(butlerHome(stateRoot));
  const { cache, sources: collectorDeps, took } = liveFactsSources(stateRoot, version, items, triage.merged);
  return { finish };
  function finish(): LiveContext {
  enter('collect.prs');
  const main = resolveRepoRefSha(HQ_REPO_DIR, 'refs/remotes/origin/main');
  let sweepCounts = { checked: 0, deadlineLeft: 0 };
  const stamped = stampedCells(undoStoreRoot());
  const priority = new Set(cells.filter(c => c.status === 'yellow' && stamped(c)).flatMap(c => evidencePrRefs(c.evidence ?? '')));
  const reader = (source: Pick<ReturnType<typeof liveFactsSources>, 'cache' | 'sources'>, final = false) => fleetFacts({ ...source, final, store: deskStore, kinds: deskKinds(),
    build, policyHash, main, priority, deadline: opts.collect ? startedMs + opts.collect.hardBudgetSec * 1000 : undefined,
    observeSweep: row => { sweepCounts = row; },
    version, eventCell: opts.eventCell, pending: (pr, served) => (served ? due : pending).add(pr) });
  // Receipt folders are mutable, but a stable folder mark is enough to prove that repeated
  // questions in this round have no new answer. The memo invalidates immediately when the mark moves.
  const roundReceipt = memoReceipt(collectorDeps);
  const turnSources = { ...collectorDeps, receipt: roundReceipt };
  const read = reader({ cache, sources: turnSources });
  const signingSources = { ...collectorDeps, receipt: roundReceipt };
  const signingRead = reader({ cache, sources: signingSources }), lastRead = reader({ cache, sources: signingSources }, true);
  opts.observe?.('asked', took); // counted while the questions are asked, so a round that ends here says how far it came
  let retryRead: ReturnType<typeof fleetFacts> | undefined;
  // Event wakes may return before runTick, so they still submit immediately.
  const prFacts = read(prs, true, opts.eventCell ? 'submit' : 'cache-only');
  const deferred = new Set(prs.filter(pr => !prFacts.has(pr)));
  // Open fleet PR heads come from the shared fresh snapshot, not the merged signing cache.
  const openHeads = peekOpenPrHeads(stateRoot, { slug: null, cwd: HQ_REPO_DIR }, now.getTime(), 15 * 60_000);
  const conductor = roundConductorReader(join(stateRoot, 'loop-agents', 'fleet-conductor'));
  const goals = conductor().goals;
  for (const cell of cells) {
    const row = goals[cell.id];
    if (!row?.goal || !row.pr || !evidencePrRefs(cell.evidence ?? '').includes(row.pr)) continue;
    const head = openHeads?.get(row.pr);
    if (head && !deferred.has(row.pr) && !prFacts.has(row.pr)) prFacts.set(row.pr, { pr: row.pr, merged: false, landedHead: head, receipt: null, files: null, securityFindings: [], binding: null });
  }
  const startReader = (prs: readonly number[], partial = false) => handOffFacts(butlerHome(stateRoot), { version, prs, at: new Date().toISOString() },
    () => { spawnElanous(['loop', 'butler', 'facts'], { stateDir: stateRoot, detached: true, stdio: 'ignore' })
      .on('error', e => debug.log('judge-butler', 'facts-reader-start-failed', { error: String(e) })).unref(); },
    { partial, since: queueRevision });
  // A round that is cut before its last step has started the reader too. One that is refused here is started by that step.
  if (opts.collect && !opts.eventCell && deferred.size) try { startReader(readFirst(cells, deferred, evidencePrRefs, triedFacts(butlerHome(stateRoot)))); }
  catch (e) { debug.log('judge-butler', 'facts-reader-start-failed', { error: String(e) }); }
  opts.observe?.('cacheWalk', cache.walkStats());
  opts.observe?.('collect', { prs: prs.length, cached: prFacts.size, fresh: 0, deferred: deferred.size, ...sweepCounts });
  enter('collect.msg-open');
  const store = openMsgStore(defaultMsgStorePath());
  try {
  enter('collect.hands');
  const ladder = loadFederationLadder();
  const hands: HandIn[] = openHands(store, { now: now.getTime(), ladder, windowMs: 24 * 3_600_000 }).map(h => ({
    id: h.id, rootId: h.rootId, sender: h.sender, receiver: h.receiver, blockedSeat: h.blockedSeat, cell: refValue(h.refs, 'cell:') ?? h.blockId, reason: h.reason,
    refs: h.refs ?? [], createdAtMs: h.createdAtMs, body: h.body,
  })).filter(inJudgeDomain);
  let restrictionSnapshot: RestrictionSnapshot | null = null;
  try { restrictionSnapshot = loadRestrictionSnapshot(join(policiesDir(), 'judging.yaml'), { stateRoot }); } catch { /* unknown is fail-closed for signing */ }
  const cachedFacts = (cell: ButlerView['cells'][number], lookup = signingRead) => {
    const rows = lookup(evidencePrRefs(cell.evidence ?? '').filter(pr => triage.merged.has(pr)), false, 'cache-only');
    for (const pr of rows.keys()) pending.delete(pr);
    return rows;
  };
  // Check the board revision right before each signature. Facts are re-read at the signing door;
  // only derived scope is reused while its board and fact revisions remain unchanged.
  const scopedFacts = new Map<string, { key: string; facts: ReturnType<typeof cachedFacts> }>();
  const factsKey = (cell: ButlerView['cells'][number], facts: ReturnType<typeof cachedFacts>): string => JSON.stringify([
    board.stats().revisions, cell.id,
    [...facts], // the whole facts: a part left out here would be signed from an older reading
  ]);
  const freshFacts: ButlerPorts['freshFacts'] = (cell, previous) => timePart('freshFacts', () => {
    const facts = cachedFacts(cell, previous ? lastRead : signingRead);
    const key = factsKey(cell, facts);
    const prior = scopedFacts.get(cell.id);
    if (prior?.key === key) return prior.facts;
    const review = collectorDeps.contractReview;
    const scoped = timePart('scopeFactsForCell', () => scopeFactsForCell(facts, cell.id, board.all(), review ? ((...args) =>
      timePart('contractReview', () => review(...args))) : undefined));
    scopedFacts.set(cell.id, { key, facts: scoped });
    return scoped;
  });
  const withSimE4 = (cell: (typeof cells)[number], facts: () => ReturnType<typeof freshFacts>): ButlerView['cells'][number] => timePart('withSimE4', () => {
    const jobs = simJobs.get(cell.id);
    if (!jobs || !cell.evidence?.includes(SIM_E4_PREFIX)) return cell;
    const verifiedSimE4 = linkedSimEvidence(cell, version, facts(), jobs).find(l => cell.evidence!.split('\n').includes(l));
    return verifiedSimE4 ? { ...cell, verifiedSimE4 } : cell;
  });
  enter('collect.view');
  // Never judge a subset of a cell's merged evidence while another batch waits.
  const ready: typeof cells = [], factsWaiting: typeof cells = [];
  for (const cell of cells) {
    const waiting = evidencePrRefs(cell.evidence ?? '').some(pr => deferred.has(pr));
    (waiting ? factsWaiting : ready).push(cell);
  }
  const view: ButlerView = { factsWaiting, landingPrs, now, version, actable: target.actable, targetWhy: target.why, build, main, receiptAskJobs: deskJobs.filter(j => j.kind === 'pregate-light'), mainAskJobs: deskJobs.filter(j => j.kind === 'pregate-light' && !!j.params.on_main), cells: ready.map(c => withSimE4(c, () => prFacts)), prFacts, restrictionSnapshot, holds: readHolds(stateRoot, now), blocks: readLiveBlocks(stateRoot, version, now.getTime() - 60 * 60_000, now.getTime()), hands };
  const memory = fileMemory(stateRoot);
  const post = (key: string, to: string, body: string, kind = 'request'): number | null => {
    const w = appendOnce(store, key, () => ({ from: BUTLER_SEAT, to, body, kind, intent: kind === 'status' || kind === 'info' ? 'info' : 'decision', refs: [key] }));
    return w.fresh ? w.mail.id : null;
  };
  const simSummaries = roundSimSummaries();
  type GoalFloorRead = ReturnType<NonNullable<ButlerPorts['goalFloorInput']>>;
  const goalFloorMemo = roundReadMemo<GoalFloorRead>();
  const summaryMemo = roundReadMemo<readonly SimSummaryIn[]>();
  const carryMemo = roundReadMemo<ReturnType<NonNullable<ButlerPorts['simCarries']>>>();
  const mainMemo = roundReadMemo<boolean>();
  const onMainMemo = roundReadMemo<SceneOnMain>();
  const goalFloorRead = (cell: string, fact: import('./done-when.js').PrFacts): GoalFloorRead => goalFloorMemo.read(`${cell}:${fact.pr}:${fact.landedHead ?? ''}`, () => timePart('git', () => {
    const row = conductor().goals[cell];
    if (!row?.goal || row.pr !== fact.pr) return null;
    if (!fact.landedHead) throw new Error(`PR #${fact.pr} head unavailable`);
    const git = gitAt(HQ_REPO_DIR, { timeoutMs: 60_000 });
    const delta = prDelta(git, fact.landedHead);
    if ('error' in delta) throw new Error(delta.error);
    const added = git(['diff', '--name-only', '--diff-filter=A', '-z', delta.mergeBase, delta.head]);
    if (added.status !== 0) throw new Error(`PR #${fact.pr} added files unavailable`);
    return { goal: row.goal, diff: { files: delta.files, addedFiles: added.stdout.split('\0').filter(Boolean), diffText: delta.diff } };
  }));
  // the one gh door (governor)
  const notes = simNotes(butlerHome(stateRoot), now, (args, timeoutMs) => { const r = runGhCliWithResult(args, { cwd: HQ_REPO_DIR, timeoutMs }); return { exitCode: r.exitCode, stdout: r.stdout.toString('utf8') }; }, tickTimeoutMs);
  const summaryRead = (pr: number): readonly SimSummaryIn[] => summaryMemo.read(String(pr), () => timePart('gh', () => notes.read(pr)));
  const carryRead = (oldHead: string, pr: number, head: string): ReturnType<NonNullable<ButlerPorts['simCarries']>> => carryMemo.read(`${oldHead}:${pr}:${head}`, () => timePart('git', () => {
    const g = gitAt(HQ_REPO_DIR, { timeoutMs: 60_000 });
    if (g(['cat-file', '-e', `${head}^{commit}`]).status !== 0) g(['fetch', '-q', 'origin', `pull/${pr}/head`]);
    const c = carryProofKept(butlerHome(stateRoot), HQ_REPO_DIR, oldHead, head);
    if (c.ok && mainOverlap(g, oldHead, 'origin/main')?.verdict !== 'disjoint') return { ok: false, reason: 'Main impact requires a fresh scene' };
    return c.ok ? { ok: true } : { ok: false, reason: c.reason };
  }));
  const mainRead = (main12: string, pr: number, head: string): boolean => mainMemo.read(`${main12}:${pr}:${head}`, () => timePart('git', () => mainIndependentLive(main12, pr, head)));
  const prepareSignRoad = async (next: readonly ButlerView['cells'][number][], facts: ReadonlyMap<number, import('./done-when.js').PrFacts>): Promise<void> => {
    await readRoundRoad(function* () {
      for (const ask of notes.ahead(next.flatMap(cell => evidencePrRefs(cell.evidence ?? '')).filter(pr => facts.has(pr)))) yield () => timePart('gh', ask);
      for (const cell of next) for (const pr of evidencePrRefs(cell.evidence ?? '')) {
        const fact = facts.get(pr); if (!fact) continue;
        yield () => goalFloorRead(cell.id, fact);
        yield () => summaryRead(pr);
        if (fact.receipt?.head && fact.landedHead && fact.receipt.head !== fact.landedHead) yield () => carryRead(fact.receipt!.head!, pr, fact.landedHead!);
      }
    }(), SIGN_ROAD_MS);
  };
  const ports: ButlerPorts = {
    stageInputs: () => {
      const { liveJudgeFleet } = require('../kit/gate-desk/judge-fleet.js') as typeof import('../kit/gate-desk/judge-fleet.js');
      const fleet = liveJudgeFleet(stateRoot, now.getTime(), true);
      const demand = judgeEvidenceDemand(stateRoot, now.getTime(), { jobs: deskStore.list(),
        factsWaiting: factsWaiting.map(c => ({ id: c.id, waitsOn: evidencePrRefs(c.evidence ?? '').filter(pr => deferred.has(pr)) })) });
      return { waitingCells: demand?.waitingCells ?? 0, evidenceBacklog: demand?.queuedJobs ?? 0, cacheHitRatio: cache.hitRatio(),
        availableBodies: fleet.bodies.reduce((n, h) => n + Math.min(h.free, h.slotCap ?? h.free), 0),
        busyBodies: demand?.busyJobs ?? 0, costLastHour: judgeCostLastHour(stateRoot, now.getTime()) };
    },
    signOrders: signOrders(store, BUTLER_SEAT),
    memory, merged: new Set(triage.merged.keys()),
    cellReviewContext: liveUndoReviewContext(stateRoot, HQ_REPO_DIR, main),
    sign: checklist.sign,
    signStop: cell => signStopNow(stateRoot, join(policiesDir(), 'judging.yaml'), cell, BUTLER_SEAT),
    // An earlier release may already hold it: the boards refuse the same number twice.
    ensureFollowUp(input) { if (!registeredCellIds([input.id])?.has(input.id)) checklist.refresh(input.id, ensureLiveDebt(version, input)); },
    ensureLiveDebt(input) { checklist.refresh(input.id, ensureLiveDebt(version, input)); },
    appendGrade(cell, line) {
      checklist.refresh(cell.id, setItemIfSnapshot(version, cell.id,
        { evidence: `${cell.evidence ? `${cell.evidence}\n` : ''}${line}` }, BUTLER_SEAT,
        { title: cell.title ?? '', status: cell.status as ChecklistItem['status'], evidence: cell.evidence,
          doneCriterion: cell.doneCriterion, contract: cell.contract, doneProof: cell.doneProof }));
    },
    setBack: checklist.setBack, statusOn: checklist.statusOn,
    recoverCell(id) {
      const item = listChecklist(version).items.find(row => row.id === id);
      if (!item) return null;
      const mark = (() => { try { return judgeHistoryMarks([id], stateRoot).get(id); } catch { return 'unread' as const; } })();
      return judgeCellInput(item, undefined, mark);
    },
    // fresh receipt / focused / security read right before signing (head ⊕ files come from the merged-PR cache — immutable)
    freshFacts,
    goalFloorInput: goalFloorRead,
    prepareSignRoad,
    signRoadTimings: () => Object.fromEntries(['git', 'gh'].map(name => [name, readCellParts[name] ?? { count: 0, seconds: 0 }])) as Partial<Record<'git' | 'gh', { count: number; seconds: number }>>,
    undoMeasurementRefusal: input => enqueueUndoMeasurement(stateRoot, input),
    goalFloorRefusal(input) {
      handleGoalFloorMissRefusal(deskStore, input, now.getTime(), req => {
        const result = liveRepairConductorFleet(stateRoot).enqueue({ target: 'conductor', owner: 'judge-butler', cellId: req.cellId, goal: req.goalWithFloor, params: { elan: `goal-floor-${req.cellId}-${req.pr}` } });
        return result.ok ? { ok: true, runId: result.workerId } : { ok: false, error: result.refused };
      });
    },
    pendingFacts: pr => pending.has(pr),
    // The initial signing cache is a process snapshot. Open the latest publication once
    // on an idle desk, after signing, without running a local metadata collector.
    retryIdleFacts: factsLaneIdle ? cell => cachedFacts(cell,
      retryRead ??= reader(liveFactsSources(stateRoot, version, items, triage.merged))) : undefined,
    enqueueFacts: liveOrderedFactsRead({ cells, pending, due, stateRoot, sources: turnSources, timed: timePart, orderMs: FACTS_ORDER_MS,
      batch: () => liveFactsBatch(stateRoot, version, items, triage.merged),
      handOff: prs => {
        const factsReader = startReader(prs, !!opts.eventCell);
        if (!main) return factsReader;
        const selected = cells.filter(cell => cell.status === 'yellow').flatMap(cell => {
          const refs = evidencePrRefs(cell.evidence ?? '');
          const facts = refs.map(pr => prFacts.get(pr));
          return refs.length && facts.every(f => f?.merged) ? [{ cell, facts: facts as NonNullable<typeof facts[number]>[] }] : [];
        });
        return { ...factsReader, undoRemeasure: handOffRemeasure(stateRoot, { main, version, cells: selected }) };
      } }),
    rowsChangedAt: id => checklistHistory(id).reduce<number | null>((at, h) => h.field === 'contract' ? Math.max(at ?? 0, Date.parse(h.at)) : at, null),
    readCell: id => {
      // The planning snapshot is not a signing snapshot. A writer may have changed this row
      // after planning, so project it from the revision-checked indexed board immediately before use.
      const item = timePart('boardRows', () => board.row(id));
      if (!item) return null;
      timePart('refreshLeases', refreshLeases);
      const c = timePart('cellInput', () => cellInput(item));
      return withSimE4(c, () => freshFacts(c));
    },
    simLinks: {
      cells: () => [...simJobs.keys()],
      // every required scene's receipt is linked (one per tick) — null once all desk-backed lines are on the cell
      line: (cell, facts) => { const have = new Set((cell.evidence ?? '').split(/\r?\n/u)); return linkedSimEvidence(cell, version, facts, simJobs.get(cell.id) ?? []).find(l => !have.has(l)) ?? null; },
      lines: (cell, facts) => linkedSimEvidence(cell, version, facts, simJobs.get(cell.id) ?? []),
      append: checklist.append,
    },
    leaseOf: (cell) => leaseSeatFor(cell),
    judgeCriterion: input => classifyBoardRequirements(input),
    decomposeCriterion: (cellId, criterion) => decomposeDoneCriterion(cellId, criterion),
    judgeModel: (() => { try { const r = judgeLlmRoute(); return r.ok ? `${r.provider}/${r.model}` : `unavailable: ${r.why}`; } catch (e) { return `unavailable: ${String(e).slice(0, 80)}`; } })(),
    expireHolds: (by, unlockFacts) => {
      const rows = expireDue(stateRoot, { by, unlockFacts });
      // DR-RAIL-FREEZE-TTL: a freeze HOLD that expired (its drill died before the end node) revives exactly the triggers it paused.
      // state-based: a failed revive is retried by the next sweep (no extra record) · the sweep itself never fails on it
      try { (require('../kit/hold-revive/live.js') as typeof import('../kit/hold-revive/live.js')).liveReviveExpiredHoldTriggers(stateRoot); } catch { /* retried next sweep */ }
      return rows;
    },
    // JUD-KINGDOM-LOOP-TAKEOVER: the veto = a «보안 HOLD» in the ONE hold ledger under the policy row (judge-standards.yaml veto) —
    // added and, once the real defect is gone, lifted by the butler itself (hold-ledger mayChange: a propose-only agent's policy row).
    // Release by a person = the OP card (`eln hold lift <H> --by OP`).
    holdVeto: input => addHold(stateRoot, { ...input, by: BUTLER_SEAT }).id,
    // COORDINATOR-RIGHTS-PROFILE: the shared rights profile (graphs/policies/agent-rights/coordinator.yaml) — argv exec · backup · ledger
    profile: (require('../kit/agent-rights/live.js') as typeof import('../kit/agent-rights/live.js')).liveProfilePorts(stateRoot),
    // JUDGE-BUTLER-RIGHTS (대표 12-01 10:3x): the declared rights' four ports (graphs/policies/judge-standards.yaml#rights · kit/agent-rights)
    rights: {
      record: (kind, subject, why, refs) => {
        const at = new Date().toISOString();
        memory.appendCase({ at, kind: 'rights', subject, why, refs: [...refs], decidedBy: BUTLER_SEAT, supervisedBy: 'OP', extra: { action: kind } });
        return `case:rights:${at}`;
      },
      receipt: (msgId, state) => { try { store.recordReceipt({ messageId: msgId, recipient: BUTLER_SEAT, state, source: 'loop-agent' }); return true; } catch { return false; } },
      mail: (to, body, kind) => post(`rights:${to}:${Bun.hash(body).toString(36)}`, to, body, kind),
      eln: argv => {
        const timeout = tickTimeoutMs(60_000);
        if (!timeout) return { ok: false, out: 'tick budget exhausted' };
        const r = spawnElanousSync([...argv], { encoding: 'utf8', timeout, killSignal: 'SIGKILL', env: { ...process.env, ELANOUS_TRACK: BUTLER_SEAT } });
        return { ok: r.status === 0, out: `${String(r.stdout ?? '')}${String(r.stderr ?? '')}` };
      },
      evidence: cell => checklist.byId.get(cell)?.evidence ?? '',
      guard: (name, value) => {
        if (name !== 'security-hold') return true; // an unknown guard denies (fail-closed)
        const h = readHolds(stateRoot, new Date()).find(x => x.id === value.toUpperCase());
        return !!h && isSecurityHold(h); // no such HOLD → not denied here (eln hold lift refuses it with «no HOLD»)
      },
    },
    liftPolicyHold: (id, reason) => { liftHold(stateRoot, id, { by: BUTLER_SEAT, reason }); },
    // JUD-KINGDOM-LOOP-TAKEOVER: an unreviewed security-4 cell → a security-only judgment request in the ONE review ledger (via judge ·
    // landed head) — the review loop (REVIEW-LOOP) reviews it with a reviewer of another model family than the author's.
    requestSecurityReview: ({ pr, head, cell, scope }) => {
      const { liveReviewIo } = require('../kit/stage-ledger/review-live.js') as typeof import('../kit/stage-ledger/review-live.js');
      const { requestReview } = require('../kit/stage-ledger/review.js') as typeof import('../kit/stage-ledger/review.js');
      const io = liveReviewIo(stateRoot);
      if (!io) return null;
      const r = requestReview(io, { pr, head, actor: BUTLER_SEAT, via: 'judge', reason: `judge-butler ${scope} ${cell}`, scope, cell });
      return r.ok ? r.id : null;
    },
    postLandReviews: livePostLandReviews(stateRoot),
    // JUDGE-SIM-RECEIPT: the sim world summaries under judging.yaml sim_evidence.roots (runIds bound «<pr>-<head12>…»)
    simSummaries,
    // SIM-RECEIPT-CARRY: a receipt of an older head of the same PR stands for the landed head when the carry rule says so
    // (src/kit/smart-merge/delta.ts carryProofAt on the HQ repo · the land graph's own door for pregate receipts)
    simCarries: carryRead,
    // JUDGE-RULE-NO-INJECTED-RESULT r1: the scene module as committed at the receipt's PR head (HQ repo · the PR head is fetched once
    // when absent, as simCarries does · bounded memo) · unreadable = the gate refuses (fail closed)
    simSourceAt: gitSceneSourceAt(HQ_REPO_DIR),
    reviewWords: words => reviewWordsFor(stateRoot, words),
    // JUDGE-MAIN-RED-NOT-BLOCKING: a main baseline run counts only on a commit of origin/main that does not carry the PR
    simMainIndependent: mainRead,
    sceneRunsMoreThan: (main, module, max) => timePart('git', () => sceneRunsMoreThan(gitAt(HQ_REPO_DIR, { timeoutMs: 60_000 }), main, module, max)),
    sceneRunOnMain: run => onMainMemo.read(JSON.stringify(run), () => timePart('git', () => sceneRunOnMain(gitAt(HQ_REPO_DIR, { timeoutMs: 60_000 }), run))),
    // JUDGE-MAIN-RED-NOT-BLOCKING ③: the PR's comments ⊕ body (sim world summary JSON blocks) — one gh call per PR per 30 min
    prSimSummaries: summaryRead,
    adoptionObserved: graphId => { try { const { loadGraphAdoptionPolicy, latestAdoption } = require('../kit/ops-work/adoption.js') as typeof import('../kit/ops-work/adoption.js'); return latestAdoption(loadGraphAdoptionPolicy().detect.ledger.replaceAll('{stateRoot}', stateRoot), graphId); } catch { return null; } },
    // JUDGE-MAIN-RED-NOT-BLOCKING ②: one «main 빨강» cell per scene on this release (merged when it exists)
    machineRequirements(cell, facts) {
      const { collectMachines } = require('../land-graph/machine-bundles.js') as typeof import('../land-graph/machine-bundles.js');
      const requirement = [cell.doneCriterion, ...cell.contract?.core.map(r => r.claim) ?? [], ...cell.contract?.edges.map(r => r.case) ?? []].join(' ');
      const waits = facts.length ? facts.flatMap(f => f.landedHead ? collectMachines(stateRoot, { number: f.pr, head: f.landedHead,
        files: f.files ?? [], title: cell.id }, false, requirement) : [])
        : collectMachines(stateRoot, { number: 0, head: cell.id, title: cell.title ?? cell.id, files: [] }, false, requirement);
      return [...new Set(waits)];
    },
    openMainRed: (red, fromCell) => openMainRedLive(version, red, fromCell, checklist),
    // GATE-DESK (LOOP-AGENT-V4-FANOUT 2a · 대표 12-01 19:5x «의뢰만 하고 fire & forget»): the butler runs NO evidence in its tick —
    // E4 and named scenes are submitted to the gate desk (kit/gate-desk · kinds graphs/policies/job-kinds.yaml), dispatched to a
    // remote host inside the guardian's room, and collected on a later tick (the E4 line / the scene summary land where the
    // signing reads them). The old in-tick ports (runEvidence · runSimScene) are gone from the live wiring.
    redTestJobs: () => deskStore.list('cheap-check-'),
    desk: (() => {
      const gd = require('../kit/gate-desk/index.js') as typeof import('../kit/gate-desk/index.js');
      let available: string[] | undefined;
      return {
        transportScenes: () => deskStore.list().filter(j => j.by === BUTLER_SEAT && j.kind === 'sim-scene' && gd.sceneTransportPending(j, deskKinds())),
        sceneBodies: () => {
          try {
            const { liveJudgeFleet } = require('../kit/gate-desk/judge-fleet.js') as typeof import('../kit/gate-desk/judge-fleet.js');
            return available ??= liveJudgeFleet(stateRoot, now.getTime()).bodies.map(h => h.host);
          } catch { return undefined; }
        },
        submit: (kind: 'e4-evidence' | 'sim-scene' | 'pregate-light', params: Readonly<Record<string, string>>) => {
          const r = gd.submit(deskStore, deskKinds(), { kind, by: BUTLER_SEAT, params }, Date.now());
          return { key: r.job.key, status: r.job.status, reused: r.reused, requeued: r.requeued, attempt: r.job.attempt, ...(r.reason ? { reason: r.reason } : {}) };
        },
        redWaits: () => (require('../kit/gate-desk/red-wait.js') as typeof import('../kit/gate-desk/red-wait.js')).redWaits(deskStore.list('sim-scene-'), deskKinds(), Date.now()),
        noteCell: (cell: string, line: string) => appendEvidenceLine(version, cell, line, BUTLER_SEAT),
        collect: () => gd.collect(deskStore, BUTLER_SEAT).filter(job => job.kind !== 'pr-facts'),
      };
    })(),
    post,
    answerHand: (hand, text, owner, deadline, refs) => {
      const w = appendOnce(store, `butler-answer:${hand.id}`, () => ({ from: BUTLER_SEAT, to: hand.blockedSeat, kind: 'reply', intent: 'decision', replyTo: hand.rootId,
        refs: ['hand-outcome:resolve', `hand-of:${hand.rootId}`, `hand-msg:${hand.id}`, `hand-owner:${owner}`, `hand-deadline:${deadline}`, ...refs],
        body: `[✋ RESOLVED · ${BUTLER_SEAT}] owner ${owner} · by ${deadline} · ${text}` }));
      return w.fresh ? w.mail.id : null;
    },
    escalateHand: (hand, to, text) => {
      // the ladder's own key — never two escalations of one ✋ hop
      const w = appendOnce(store, `hand-escalate:${hand.id}`, () => ({ from: BUTLER_SEAT, to, kind: 'request', intent: 'alert',
        refs: [`hand-escalated-from:${hand.id}`, `hand-of:${hand.rootId}`, `block:${hand.cell}`, `reason:${hand.reason || 'judge'}`, `seat:${hand.blockedSeat}`],
        body: `[✋ NEED HUMAN · 판정 집사 → ${to}] ${hand.blockedSeat} #${hand.id} (${hand.cell}): ${text}` }));
      return w.fresh ? w.mail.id : null;
    },
  };
  return { view, ports, checklist, readCellParts, inbox: mailVoiceInbox(store), store, stateRoot, close: () => {
    // JUDGE-GIT-FALLS-THROUGH-THE-STORE: once a tick, how many git questions the store answered (hit), asked git and kept (miss), or let through unkept (pass)
    debug.log('judge-butler', 'git.store', { ...memoStats });
    store.close();
  } };
  } catch (e) { store.close(); throw e; }
  }
}

/** JUDGE-MAIN-RED-NOT-BLOCKING: `main12` is a commit of origin/main (HQ repo) and does not carry PR `pr`@`head` (landedIn) —
 *  any unknown (unreadable commit · not on main · head unfetchable) is «not independent» (the baseline does not count). */
function mainIndependentLive(main12: string, pr: number, head: string): boolean {
  const g = gitAt(HQ_REPO_DIR, { timeoutMs: 60_000 });
  if (g(['cat-file', '-e', `${main12}^{commit}`]).status !== 0) return false;
  if (g(['merge-base', '--is-ancestor', main12, 'origin/main']).status !== 0) return false;
  if (g(['cat-file', '-e', `${head}^{commit}`]).status !== 0) g(['fetch', '-q', 'origin', `pull/${pr}/head`]);
  if (g(['cat-file', '-e', `${head}^{commit}`]).status !== 0) return false;
  const c = landedIn(g, pr, head, main12);
  return !c.ok && !/unreadable/u.test(c.reason);
}

/** JUDGE-MAIN-RED-NOT-BLOCKING ②: «MAIN-RED-<scene>» on the release — merged (one evidence line) when it exists, else added with
 *  owner = the seat owning the cell of the PR that last changed the scene (git log -G <scene> on origin/main · src/ux-sim) · OP when none. */
function openMainRedLive(version: string, red: MainRedScene, fromCell: string, checklist: ReturnType<typeof tickChecklist>): string | null {
  const id = `MAIN-RED-${red.scene}`.toUpperCase().replace(/[^A-Z0-9-]+/gu, '-');
  const line = `main 기존 빨강 ${new Date().toISOString().slice(0, 16)}Z — 장면 ${red.world ?? '?'}/${red.scene} ${red.verdicts.join('·')}${red.reasons.length ? ` (${red.reasons.slice(0, 2).join(' · ')})` : ''} · 기준 ${red.basis.join('·')} · ${fromCell} 의 PR ${red.pr}@${red.head.slice(0, 12)} 새 실패 0 (판정 집사)`;
  const items = checklist.items;
  const append = () => {
    const item = checklist.byId.get(id);
    if (!item) return null;
    if (!(item.evidence ?? '').split('\n').includes(line)) {
      checklist.refresh(id, setItemIfSnapshot(version, id, { evidence: item.evidence ? `${item.evidence}\n${line}` : line }, BUTLER_SEAT,
        { title: item.title, status: item.status, evidence: item.evidence }));
    }
    return id;
  };
  if (checklist.byId.has(id)) { try { return append(); } catch { return null; } }
  const g = gitAt(HQ_REPO_DIR, { timeoutMs: 60_000 });
  const subject = g(['log', '-1', '--format=%s', 'origin/main', '-G', red.scene, '--', 'src/ux-sim']).stdout.trim();
  const lastPr = Number(/\(#(\d+)\)\s*$/u.exec(subject)?.[1] ?? 0);
  const owner = (lastPr ? items.find(i => evidencePrRefs(i.evidence ?? '').includes(lastPr))?.owner : undefined) ?? 'OP';
  const from = `판정 집사가 ${fromCell} 를 서명하며 분리한 main 기존 빨강 — 최근 수정 ${lastPr ? `PR ${lastPr}` : '(찾지 못함)'}${subject ? ` «${subject.slice(0, 100)}»` : ''}`; // not-policy: length of a quoted subject
  checklist.refresh(id, addItem(version, mainRedCell(id, red, owner, from, fromCell)));
  return append();
}

/** Voice input adapter — mail. Messages to JUDGE-BUTLER (alias loop:judge-butler) that are not ✋ and not yet answered. */
export function mailVoiceInbox(store: MsgStore, lookbackMs = 24 * 3_600_000): VoiceInbox {
  const recipient = canonicalMessageAddress(BUTLER_SEAT);
  return {
    pending(nowMs) {
      const rows = store.db.query(`SELECT id, sender, body, created_at, refs_json FROM msg_messages m WHERE recipient = ? AND sender != ? AND created_at >= ?
        AND (recipient = ? OR EXISTS (SELECT 1 FROM json_each(m.refs_json) WHERE value = 'voice:judge-butler'))
        AND NOT COALESCE((${signOrderSql}), 0)
        AND NOT EXISTS (SELECT 1 FROM msg_messages r WHERE r.sender = ? AND r.reply_to = m.id) ORDER BY id ASC LIMIT 20`)
        .all(recipient, recipient, new Date(nowMs - lookbackMs).toISOString(), BUTLER_SEAT, recipient) as Array<{ id: number; sender: string; body: string; created_at: string; refs_json: string | null }>;
      return rows.filter(r => !/"block:/u.test(r.refs_json ?? '')).map(r => ({ id: r.id, from: r.sender, body: r.body, at: r.created_at, channel: 'mail' }) satisfies VoiceMessage);
    },
    reply(msg, text, refs) {
      return store.post({ from: BUTLER_SEAT, to: msg.from, body: text, kind: 'reply', replyTo: Number(msg.id), refs: [...refs].slice(0, 12) }).id;
    },
  };
}

/** The federation's configured coordinator LLM (resolveRoleLlm('coordinator') → provider) — one non-tool call. */
/** The federation's configured coordinator LLM — the one loop-agent role LLM (kit/loop-shell role-llm · through streamLLM). */
export function configuredVoiceLlm(maxTokens = 900, site = 'loop-agent:judge-butler'): VoiceLlm | null {
  return (require('../loop-agent/role-llm.js') as typeof import('../loop-agent/role-llm.js')).roleLlm('coordinator', { maxTokens, site });
}

/** The release the butler may act on: `release.graph.version` (config.json, fresh) first; actable only when it is the graph
 *  target and not yet published. `readRaw`/`ledgerRoot` are test seams. */
export function butlerTarget(input: { hqRoot: string; ledgerRoot?: string; readRaw?: () => unknown }): { version: string; source: string; actable: boolean; why: string } {
  const graph = readReleaseGraphVersion(input.readRaw);
  const cur = resolveCurrentVersion({ hqRoot: input.hqRoot, graphVersion: graph, ...(input.ledgerRoot ? { ledgerRoot: input.ledgerRoot } : {}) });
  if (cur.published) return { version: cur.version, source: cur.source, actable: false, why: `${cur.version} is already published` };
  // CURRENT-RELEASE-ONE-SOURCE: the current-board record (flipped by the release graph at publish) is the target; the
  // legacy release.graph.version answers only when no record exists. Plan/schedule/package never make it actable.
  if (cur.source !== 'board' && cur.source !== 'graph') return { version: cur.version, source: cur.source, actable: false, why: `no current board and release.graph.version unset — ${cur.version} comes from the ${cur.source}, not the release graph` };
  // JUDGE-SEES-LANDED-YELLOW: the cut hands the unfinished cells to the next scheduled board, but the board record flips only at
  // publish. In between, the judge read the board they had left and could sign none of them (12-23 04:00: 960 landed cells). Follow
  // the working board the hands already use; the flip at publish then changes nothing here.
  const working = liveWorkingVersion({ board: cur.version, ...(input.ledgerRoot ? { ledgerRoot: input.ledgerRoot, cutEvidence: (v: string) => liveCutEvidence(v, { roots: [input.ledgerRoot!], repo: null }) } : {}) });
  if (working.reason === 'cut-done') return { version: working.version, source: cur.source, actable: true, why: working.line };
  return { version: cur.version, source: cur.source, actable: true, why: cur.source === 'board' ? 'current board (release/current-board.json)' : 'release.graph.version' };
}
