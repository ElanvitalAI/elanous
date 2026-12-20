import { signOrders, signOrderSql } from '../kit/judge-standards/sign-orders.js';
import { landTrainQueuePath, parseQueue } from '../land-graph/train/queue.js';
import { TickBudgetExpired, tickTimeoutMs } from '../kit/tick-clock/index.js';
import { contractReviewAtLanded, reviewCarryDoor } from '../kit/requirement-judge/contract-review.js';
import { simSceneIndex } from '../kit/requirement-judge/sim-evidence-scenes.js';
import { classifyBoardRequirements, decomposeDoneCriterion, judgeLlmRoute } from '../kit/requirement-judge/index.js';
import { gitSceneSourceAt, readSimSummaries, SIM_E4_PREFIX, simSummariesInText, type MainRedScene, type SimSummaryIn } from '../kit/requirement-judge/sim-evidence.js';
import type { Job } from '../kit/gate-desk/index.js';
// 판정 집사 — live I/O: the view from the real ledgers, the ports onto the real doors, the mail voice inbox, the configured LLM.
// Every reader fails open into «unknown» (never «0»): an unknown PR fact keeps the cell unsigned, it never signs it.
import { spawnSync } from 'node:child_process';
import { spawnElanousSync } from '../instance/spawn-elanous.js';
import { homedir } from 'node:os';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { loadRestrictionSnapshot, type RestrictionSnapshot } from '../kit/restriction-policy/restrictions.js';
import { join } from 'node:path';
import { gitAt } from '../git-fs/smart-run.js';
import { runGhCliWithResult } from '../git-fs/gh-cli.js';
import { carryProofAt, landedIn, ownChangeLines, prDelta, receiptDeltaFacts } from '../kit/smart-merge/delta.js';
import { resolveRepoRefSha } from '../git-fs/read-head.js';
import { prFactsPolicyHash } from '../kit/pr-facts/envelope.js';
import { createFreshFacts, createPrFactsPort } from '../kit/pr-facts/port.js';
import { receiptDeltaVerdict } from '../kit/pr-facts/worker.js';
import { readReleaseGraphVersion, resolveCurrentVersion } from '../ops-dashboard/current-version.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { addHold, expireDue, isSecurityHold, liftHold, readHolds } from '../hold-ledger/hold-ledger.js';
import { appendOnce, loadFederationLadder, openHands } from '../msg/hand-raise-ladder.js';
import { defaultMsgStorePath, openMsgStore, type MsgStore } from '../msg/msg-store.js';
import { tickChecklist } from '../kit/judge-queue/checklist.js';
import { addItem, judgeCellInput, listChecklist, setItemIfSnapshot, type ChecklistItem } from '../release-loop/checklist.js';
import { evidencePrRefs, HQ_REPO_DIR, readGreenTriageSources } from '../release-loop/green-triage.js';
import { installedBuildSha, readLiveBlocks } from '../fed-observe/sources-live.js';
import type { ButlerPorts, ButlerView, HandIn } from './body.js';
import { inJudgeDomain } from './body.js';
import { collectPrFacts, type CollectorDeps } from './collector.js';
import { linkedSimEvidence } from '../kit/requirement-judge/sim-link.js';
import { GREEN_RULES } from './done-when.js';
import { liveSecurityReviewState } from '../land-graph/security-review-policy.js';
import { BUTLER_SEAT, butlerHome, fileMemory } from './memory.js';
import { fileLeaseStore, indexActiveLeases } from '../nexus/cell-writer-lease.js';
import type { VoiceInbox, VoiceLlm, VoiceMessage } from './voice.js';

const refValue = (refs: readonly string[] | undefined, prefix: string): string | undefined => refs?.find(r => r.startsWith(prefix))?.slice(prefix.length);

export interface LiveContext { readonly checklist?: ReturnType<typeof tickChecklist>; readonly view: ButlerView; readonly ports: ButlerPorts; readonly inbox: VoiceInbox; readonly store: MsgStore; readonly stateRoot: string; close(): void }

/** JUDGE-COLLECT-BUDGET: the tick's collect budget (agent.yaml collect_budget_sec · collect_carry_max_min) · absent = unbudgeted. */
export interface LiveContextOpts { readonly collect?: { readonly budgetSec: number; readonly hardBudgetSec: number; readonly carryMaxMin: number };
  readonly mark?: (name: string, sub?: unknown) => void;
  readonly admit?: (name: string) => boolean;
  readonly observe?: (name: string, row: unknown) => void;
}

export function liveContext(now: Date = new Date(), opts: LiveContextOpts = {}): LiveContext {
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
  const cellInput = (i: ChecklistItem) => judgeCellInput(i, leaseSeatFor(i.id) ?? i.writer?.seat);
  const cells = items.map(cellInput);
  const triage = readGreenTriageSources({ binding: () => undefined }); // merged only (the butler builds its own binding below)
  const lg = require('../land-graph/land-graph.js') as typeof import('../land-graph/land-graph.js');
  const landed = lg.readLedgerIndex(stateRoot).landedHeads();
  const landDeps = (require('../cli/land-graph-cli.js') as typeof import('../cli/land-graph-cli.js')).defaultLandDeps();
  let reviewCarry: ReturnType<typeof reviewCarryDoor> | undefined;
  // JUDGE-GREEN-PR-BINDING: the cells each merged PR's own post-merge sweep bound it to (cell-link.jsonl) ⊕ the cells' evidence
  // trail (features.sqlite) — the same live context green-triage builds (src/land-graph/pr-binding.ts · read once per wake)
  const binding = (require('../land-graph/pr-binding.js') as typeof import('../land-graph/pr-binding.js')).liveBindingContext(stateRoot, items);
  const codeRoot = join(import.meta.dir, '..', '..');
  const build = installedBuildSha(codeRoot);
  const policyHash = (() => { try { return prFactsPolicyHash(codeRoot); } catch { return null; } })();
  const deskLive = require('../kit/gate-desk/live.js') as typeof import('../kit/gate-desk/live.js');
  const deskStore = deskLive.liveDeskStore(stateRoot);
  let kinds: ReturnType<typeof deskLive.loadJobKinds> | undefined;
  const deskKinds = () => kinds ??= deskLive.loadJobKinds();
  // SMART-RECEIPT-ONE stale-overlap: main's changes since the facts' main ∩ the PR's own files (diff merge-base(main, head)..head).
  // File sets are memoised per wake (a merged head's own files and a main range never change); unreadable = null (re-measure).
  const ownFiles = new Map<string, Set<string> | null>();
  const mainFiles = new Map<string, Set<string> | null>();
  const names = (args: string[]): Set<string> | null => {
    const r = gitAt(HQ_REPO_DIR)(['diff', '--name-only', '--no-renames', ...args]);
    return r.status === 0 ? new Set(r.stdout.split('\n').map(l => l.trim()).filter(Boolean)) : null;
  };
  const prFactsOverlap = (_pr: number, head: string, fromMain: string, toMain: string): boolean | null => {
    if (!ownFiles.has(head)) ownFiles.set(head, names([`${toMain}...${head}`]));
    const k = `${fromMain}..${toMain}`;
    if (!mainFiles.has(k)) mainFiles.set(k, names([fromMain, toMain]));
    const own = ownFiles.get(head); const moved = mainFiles.get(k);
    if (!own || !moved) return null;
    for (const f of own) if (moved.has(f)) return true;
    return false;
  };
  let collecting = false;
  const pending = new Set<number>();
  const envelope = createPrFactsPort({
    pending: pr => pending.add(pr),
    home: butlerHome(stateRoot),
    inputs: () => {
      const main = resolveRepoRefSha(HQ_REPO_DIR, 'refs/remotes/origin/main');
      return build && policyHash && main ? { build, policyHash, main } : null;
    },
    desk: () => ({ store: deskStore, kinds: deskKinds() }),
    by: BUTLER_SEAT,
    prefetchMax: GREEN_RULES.prMetaFetchPerTick,
    overlap: prFactsOverlap,
    log: (outcome, row) => {
      if (outcome === 'hit') pending.delete(row.pr);
      if (collecting) opts.observe?.('pr-facts', { outcome, row });
      try { (require('../debug/log.js') as typeof import('../debug/log.js')).debug.log('judge-butler.pr-facts', outcome, row); }
      catch { /* observation only */ }
    },
  });
  const simJobs = new Map<string, Job[]>();
  for (const job of deskStore.list()) {
    const cell = job.params.cell;
    if (job.kind !== 'sim-scene' || job.by !== BUTLER_SEAT || job.params.version !== version || !cell || !job.result?.simHead || job.result.rc !== 0 || job.status !== 'done') continue;
    const jobs = simJobs.get(cell) ?? [];
    jobs.push(job);
    simJobs.set(cell, jobs);
  }
  const landingPrs = new Set<number>();
  try { for (const row of parseQueue(readFileSync(landTrainQueuePath(stateRoot), 'utf8'))) landingPrs.add(row.pr); }
  catch { /* the old queue may be absent */ }
  const prs = cells.filter(c => c.status === 'yellow' || (simJobs.has(c.id) && c.evidence?.includes(SIM_E4_PREFIX)))
    .flatMap(c => evidencePrRefs(c.evidence ?? '')).filter(pr => triage.merged.has(pr));
  const contractPrs = new Set(cells.filter(c => c.contract).flatMap(c => evidencePrRefs(c.evidence ?? '')));
  const collectGit = gitAt(HQ_REPO_DIR, { timeoutMs: 60_000 });
  const collectorDeps: CollectorDeps = {
    envelope, merged: triage.merged, landedHead: pr => landed.get(pr) ?? null, cacheDir: butlerHome(stateRoot),
    cells: items, pipelineCells: binding.pipeline!, ...(binding.trail ? { trail: binding.trail } : {}), metaFetchPerTick: GREEN_RULES.prMetaFetchPerTick,
    prMeta: pr => {
      const timeout = tickTimeoutMs(30_000);
      if (!timeout) return null;
      const r = spawnSync('gh', ['pr', 'view', String(pr), '--json', 'headRefOid,files,title,body,headRefName'], { cwd: HQ_REPO_DIR, encoding: 'utf8', timeout, killSignal: 'SIGKILL' });
      if (r.status !== 0) return null;
      const j = JSON.parse(r.stdout) as { headRefOid?: string; files?: Array<{ path?: string }>; title?: string; body?: string | null; headRefName?: string };
      return { head: j.headRefOid ?? null, files: Array.isArray(j.files) ? j.files.map(f => String(f.path ?? '')).filter(Boolean) : null,
        title: j.title ?? '', body: typeof j.body === 'string' ? j.body : null, headRef: j.headRefName ?? null };
    },
    // SIM-SCENES-OWN-DIFF: the PR-own change lines of the landed head (the one delta definition · HQ repo)
    ownChange: (pr, head) => {
      if (pending.has(pr)) return null;
      const g = collectGit;
      if (g(['cat-file', '-e', `${head}^{commit}`]).status !== 0) g(['fetch', '-q', 'origin', `pull/${pr}/head`]);
      const d = prDelta(g, head);
      return 'error' in d ? null : ownChangeLines(d.diff);
    },
    receipt: (pr, head) => {
      const r = landDeps.receipt(pr, head);
      if (!r) return null;
      const f = landDeps.focused(r);
      const focused = f === 'unreadable' ? (typeof r.focusedExit === 'number' ? { exit: r.focusedExit } : null) : 'swept' in f ? { exit: f.exit } : { pass: f.pass, fail: f.fail };
      // BUTLER-SIGN-MERGED-PATCHID: the land graph's receipt facts go through whole (grade · focused step · baseline · reuse)
      return { head: r.head, dir: r.dir, focusedFiles: r.focused.length, focused, focusedList: r.focused,
        ...(r.grade ? { grade: r.grade } : {}), focusedExit: r.focusedExit ?? null,
        ...(r.focusedBaseline ? { focusedBaseline: r.focusedBaseline } : {}), ...(r.reusedFrom ? { reusedFrom: r.reusedFrom } : {}) };
    },
    olderReceiptHead: (pr, head) => landDeps.olderReceiptHead(pr, head),
    // RECEIPT-VALIDITY (judge-standards.yaml receipt_validity · 대표 12-01): «head 가 달라도 델타로 유효» — the refusal names the delta
    // gate (own files' focused only) instead of a full re-gate. A valid delta here is already a reused receipt (land graph reuseByPatchId).
    receiptDelta: (pr, oldHead, head) => {
      if (pending.has(pr)) return null;
      const g = collectGit;
      if (g(['cat-file', '-e', `${head}^{commit}`]).status !== 0) g(['fetch', '-q', 'origin', `pull/${pr}/head`]);
      return receiptDeltaVerdict({ receiptHead: oldHead, head, ...receiptDeltaFacts(g, oldHead, head) });
    },
    security: (pr, head) => landDeps.security(pr, head),
    // JUDGE-LANDED-HEAD-REVIEW-CARRY: no review at the landed head → the newest review of an identity-equal older head stands for
    // it (the land train's own receipt identity door · fail closed when unmeasured) · fixed core with no registered scene is named
    contractReview: (pr, head) => contractPrs.has(pr)
      ? contractReviewAtLanded(stateRoot, pr, head, {
        receipt: h => landDeps.receipt(pr, h), repo: HQ_REPO_DIR,
        carries: (oldHead, newHead) => (reviewCarry ??= reviewCarryDoor(HQ_REPO_DIR, stateRoot))(pr, oldHead, newHead),
        sceneRegistered: scene => simSceneIndex().has(scene),
      }) : { reviewCoreClear: false, securityClear: false },
    ...(landDeps.terra ? { terra: (pr: number, head: string) => landDeps.terra!(pr, head) } : {}),
    // SECURITY-REVIEW-POST-LAND-ALIGN (대표 12-09 14:5x): post-land = an unreviewed security-4 path does not hold the green sign.
    securityPostLand: () => liveSecurityReviewState(new Date()).advisory,
  };
  // JUDGE-COLLECT-BUDGET: the tick's view pass is budgeted (stalest first · past the budget the last facts carry); the fresh read
  // before a sign (freshFacts below) is not — a carried fact never signs on its own
  enter('collect.prs');
  collecting = true;
  const prFacts = collectPrFacts(prs, opts.collect ? { ...collectorDeps, budget: {
    budgetMs: opts.collect.budgetSec * 1000, hardBudgetMs: opts.collect.hardBudgetSec * 1000, carryMaxMs: opts.collect.carryMaxMin * 60_000,
    onPr: (sub) => opts.mark?.('collect.prs', sub),
    onPass: (row) => { opts.observe?.('collect', row); try { (require('../debug/log.js') as typeof import('../debug/log.js')).debug.log('judge-butler.collect', 'pass', row, { level: row.ms > opts.collect!.budgetSec * 1000 * 2 ? 'warn' : 'info' }); } catch { /* observation only */ } },
  } } : collectorDeps);
  collecting = false;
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
  try { restrictionSnapshot = loadRestrictionSnapshot(join(import.meta.dir, '../../graphs/policies/judging.yaml')); } catch { /* unknown is fail-closed for signing */ }
  const freshFacts = createFreshFacts(collectorDeps, cell => evidencePrRefs(cell.evidence ?? ''));
  const withSimE4 = (cell: (typeof cells)[number], facts: () => ReturnType<typeof freshFacts>): ButlerView['cells'][number] => {
    const jobs = simJobs.get(cell.id);
    if (!jobs || !cell.evidence?.includes(SIM_E4_PREFIX)) return cell;
    const verifiedSimE4 = linkedSimEvidence(cell, version, facts(), jobs).find(l => cell.evidence!.split('\n').includes(l));
    return verifiedSimE4 ? { ...cell, verifiedSimE4 } : cell;
  };
  enter('collect.view');
  const view: ButlerView = { landingPrs, now, version, actable: target.actable, targetWhy: target.why, build, cells: cells.map(c => withSimE4(c, () => prFacts)), prFacts, restrictionSnapshot, holds: readHolds(stateRoot, now), blocks: readLiveBlocks(stateRoot, version, now.getTime() - 60 * 60_000, now.getTime()), hands };
  const memory = fileMemory(stateRoot);
  const post = (key: string, to: string, body: string, kind = 'request'): number | null => {
    const w = appendOnce(store, key, () => ({ from: BUTLER_SEAT, to, body, kind, intent: kind === 'status' || kind === 'info' ? 'info' : 'decision', refs: [key] }));
    return w.fresh ? w.mail.id : null;
  };
  const ports: ButlerPorts = {
    signOrders: signOrders(store, BUTLER_SEAT),
    memory, merged: new Set(triage.merged.keys()),
    sign: checklist.sign,
    recoverCell(id) {
      const item = listChecklist(version).items.find(row => row.id === id);
      return item ? judgeCellInput(item) : null;
    },
    // fresh receipt / focused / security read right before signing (head ⊕ files come from the merged-PR cache — immutable)
    freshFacts,
    pendingFacts: pr => pending.has(pr),
    readCell: checklist.reader(i => {
      refreshLeases();
      const c = cellInput(i);
      return withSimE4(c, () => freshFacts(c));
    }),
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
    // JUDGE-SIM-RECEIPT: the sim world summaries under judging.yaml sim_evidence.roots (runIds bound «<pr>-<head12>…»)
    simSummaries: () => readSimSummaries(),
    // SIM-RECEIPT-CARRY: a receipt of an older head of the same PR stands for the landed head when the carry rule says so
    // (src/kit/smart-merge/delta.ts carryProofAt on the HQ repo · the land graph's own door for pregate receipts)
    simCarries: (oldHead, pr, head) => {
      const g = gitAt(HQ_REPO_DIR, { timeoutMs: 60_000 });
      if (g(['cat-file', '-e', `${head}^{commit}`]).status !== 0) g(['fetch', '-q', 'origin', `pull/${pr}/head`]);
      const c = carryProofAt(HQ_REPO_DIR, oldHead, head);
      return c.ok ? { ok: true } : { ok: false, reason: c.reason };
    },
    // JUDGE-RULE-NO-INJECTED-RESULT r1: the scene module as committed at the receipt's PR head (HQ repo · the PR head is fetched once
    // when absent, as simCarries does · bounded memo) · unreadable = the gate refuses (fail closed)
    simSourceAt: gitSceneSourceAt(HQ_REPO_DIR),
    // JUDGE-MAIN-RED-NOT-BLOCKING: a main baseline run counts only on a commit of origin/main that does not carry the PR
    simMainIndependent: (main12, pr, head) => mainIndependentLive(main12, pr, head),
    // JUDGE-MAIN-RED-NOT-BLOCKING ③: the PR's comments ⊕ body (sim world summary JSON blocks) — one gh call per PR per 30 min
    prSimSummaries: pr => prSimSummariesLive(pr, butlerHome(stateRoot), now),
    adoptionObserved: graphId => { try { const { loadGraphAdoptionPolicy, latestAdoption } = require('../kit/ops-work/adoption.js') as typeof import('../kit/ops-work/adoption.js'); return latestAdoption(loadGraphAdoptionPolicy().detect.ledger.replaceAll('{stateRoot}', stateRoot), graphId); } catch { return null; } },
    // JUDGE-MAIN-RED-NOT-BLOCKING ②: one «main 빨강» cell per scene on this release (merged when it exists)
    openMainRed: (red, fromCell) => openMainRedLive(version, red, fromCell, checklist),
    // GATE-DESK (LOOP-AGENT-V4-FANOUT 2a · 대표 12-01 19:5x «의뢰만 하고 fire & forget»): the butler runs NO evidence in its tick —
    // E4 and named scenes are submitted to the gate desk (kit/gate-desk · kinds graphs/policies/job-kinds.yaml), dispatched to a
    // remote host inside the guardian's room, and collected on a later tick (the E4 line / the scene summary land where the
    // signing reads them). The old in-tick ports (runEvidence · runSimScene) are gone from the live wiring.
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
          return { key: r.job.key, status: r.job.status, reused: r.reused, requeued: r.requeued, attempt: r.job.attempt };
        },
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
  return { view, ports, checklist, inbox: mailVoiceInbox(store), store, stateRoot, close: () => store.close() };
  } catch (e) { store.close(); throw e; }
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

/** JUDGE-MAIN-RED-NOT-BLOCKING ③: sim world summaries in the PR's body ⊕ comments (gh pr view · cached 30 min per PR). */
function prSimSummariesLive(pr: number, home: string, now: Date): SimSummaryIn[] {
  const path = join(home, 'pr-sim-comments.json');
  let cache: Record<string, { at: string; summaries: SimSummaryIn[] }> = {};
  try { cache = JSON.parse(readFileSync(path, 'utf8')) as typeof cache; } catch { cache = {}; }
  const row = cache[String(pr)];
  if (row && now.getTime() - Date.parse(row.at) < 30 * 60_000) return row.summaries;
  const timeoutMs = tickTimeoutMs(30_000);
  if (!timeoutMs) return row?.summaries ?? [];
  const r = runGhCliWithResult(['pr', 'view', String(pr), '--json', 'body,comments'], { cwd: HQ_REPO_DIR, timeoutMs }); // the one gh door (governor)
  if (r.exitCode !== 0) return row?.summaries ?? [];
  let summaries: SimSummaryIn[] = [];
  try {
    const j = JSON.parse(r.stdout.toString('utf8')) as { body?: string | null; comments?: Array<{ body?: string | null }> };
    summaries = [j.body ?? '', ...(j.comments ?? []).map(c => c.body ?? '')].flatMap(t => simSummariesInText(t));
  } catch { summaries = []; }
  cache[String(pr)] = { at: now.toISOString(), summaries };
  try { mkdirSync(home, { recursive: true }); writeFileSync(path, JSON.stringify(cache)); } catch { /* cache only */ }
  return summaries;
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
  try {
    checklist.refresh(id, addItem(version, { id, title: `main 빨강: 장면 ${red.scene} ${red.verdicts.join('·')} — main 에서도 같은 꼴`, owner, dispatchKind: 'code', priority: 'P1',
      body: `판정 집사가 ${fromCell} 를 서명하며 분리한 main 기존 빨강 — 최근 수정 ${lastPr ? `PR ${lastPr}` : '(찾지 못함)'}${subject ? ` «${subject.slice(0, 100)}»` : ''}`,
      doneCriterion: `origin/main 에서 장면 ${red.scene} 이 seed 1~5 × legacy/graph 초록(또는 expect red 등록 + redReason 일치 = xfail)`,
      doneProof: { universe: 'sim', command: `eln --test sim world run ${red.world ?? '<world>'} --seed 1 --engine both --only ${red.scene}` },
      source: `judge-butler JUDGE-MAIN-RED-NOT-BLOCKING · ${fromCell}`, origin: { by: 'generator', generator: 'judge-butler', purpose: 'work' } }));
    return append();
  } catch { return null; }
}

/** Voice input adapter — mail. Messages to JUDGE-BUTLER (alias loop:judge-butler) that are not ✋ and not yet answered. */
export function mailVoiceInbox(store: MsgStore, lookbackMs = 24 * 3_600_000): VoiceInbox {
  return {
    pending(nowMs) {
      const rows = store.db.query(`SELECT id, sender, body, created_at, refs_json FROM msg_messages m WHERE recipient = ? AND sender != ? AND created_at >= ?
        AND NOT COALESCE((${signOrderSql}), 0)
        AND NOT EXISTS (SELECT 1 FROM msg_messages r WHERE r.sender = ? AND r.reply_to = m.id) ORDER BY id ASC LIMIT 20`)
        .all(BUTLER_SEAT, BUTLER_SEAT, new Date(nowMs - lookbackMs).toISOString(), BUTLER_SEAT) as Array<{ id: number; sender: string; body: string; created_at: string; refs_json: string | null }>;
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
  return { version: cur.version, source: cur.source, actable: true, why: cur.source === 'board' ? 'current board (release/current-board.json)' : 'release.graph.version' };
}
