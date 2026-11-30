import { classifyBoardRequirements, decomposeDoneCriterion, judgeLlmRoute } from '../kit/requirement-judge/index.js';
import { loadSimEvidencePolicy, readSimSummaries, simEvidenceRunRoot, simSummariesInText, type MainRedScene, type SimSummaryIn } from '../kit/requirement-judge/sim-evidence.js';
// 판정 집사 — live I/O: the view from the real ledgers, the ports onto the real doors, the mail voice inbox, the configured LLM.
// Every reader fails open into «unknown» (never «0»): an unknown PR fact keeps the cell unsigned, it never signs it.
import { spawnSync } from 'node:child_process';
import { spawnElanousSync } from '../instance/spawn-elanous.js';
import { homedir } from 'node:os';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { loadRestrictionSnapshot, type RestrictionSnapshot } from '../kit/restriction-policy/restrictions.js';
import { dirname, join } from 'node:path';
import { gitAt } from '../git-fs/smart-run.js';
import { runGhCliWithResult } from '../git-fs/gh-cli.js';
import { carryProofAt, landedIn, ownChangeLines, prDelta } from '../kit/smart-merge/delta.js';
import { runNamedScene } from '../kit/requirement-judge/sim-run.js';
import { readReleaseGraphVersion, resolveCurrentVersion } from '../ops-dashboard/current-version.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { expireDue, readHolds } from '../hold-ledger/hold-ledger.js';
import { appendOnce, loadFederationLadder, openHands } from '../msg/hand-raise-ladder.js';
import { defaultMsgStorePath, openMsgStore, type MsgStore } from '../msg/msg-store.js';
import { addItem, appendEvidenceLine, listChecklist, setItemIfSnapshot, type ChecklistItem } from '../release-loop/checklist.js';
import { evidencePrRefs, HQ_REPO_DIR, readGreenTriageSources } from '../release-loop/green-triage.js';
import { installedBuildSha, readLiveBlocks } from '../fed-observe/sources-live.js';
import type { ButlerPorts, ButlerView, HandIn } from './body.js';
import { inJudgeDomain } from './body.js';
import { collectPrFacts, type CollectorDeps } from './collector.js';
import { GREEN_RULES } from './done-when.js';
import type { CellIn } from './done-when.js';
import { BUTLER_SEAT, butlerHome, fileMemory } from './memory.js';
import type { VoiceInbox, VoiceLlm, VoiceMessage } from './voice.js';

const refValue = (refs: readonly string[] | undefined, prefix: string): string | undefined => refs?.find(r => r.startsWith(prefix))?.slice(prefix.length);

export interface LiveContext { readonly view: ButlerView; readonly ports: ButlerPorts; readonly inbox: VoiceInbox; readonly store: MsgStore; readonly stateRoot: string; close(): void }

export function liveContext(now: Date = new Date()): LiveContext {
  const stateRoot = effectiveInstanceRoot();
  // TARGET-VERSION (11-27 · same class as #40339): the release in play is release.graph.version read from config.json on
  // every call — never the plan/package fallback while the graph target is set — and a published release is never acted on.
  const target = butlerTarget({ hqRoot: join(homedir(), 'elanous-hq') });
  const version = target.version;
  const items = listChecklist(version).items;
  const cells: CellIn[] = items.map(i => ({ id: i.id, title: i.title, status: i.status, ...(i.owner ? { owner: i.owner } : {}), evidence: i.evidence ?? '', ...(i.doneCriterion ? { doneCriterion: i.doneCriterion } : {}), updatedAt: i.updatedAt, updatedBy: i.updatedBy }));
  const triage = readGreenTriageSources({ binding: () => undefined }); // merged only (the butler builds its own binding below)
  const lg = require('../land-graph/land-graph.js') as typeof import('../land-graph/land-graph.js');
  const landed = new Map<number, string>();
  for (const r of lg.readLedger(stateRoot)) if (r.event === 'landed' && !r.synthetic) landed.set(r.pr, r.head);
  const landDeps = (require('../cli/land-graph-cli.js') as typeof import('../cli/land-graph-cli.js')).defaultLandDeps();
  // JUDGE-GREEN-PR-BINDING: the cells each merged PR's own post-merge sweep bound it to (cell-link.jsonl) ⊕ the cells' evidence
  // trail (features.sqlite) — the same live context green-triage builds (src/land-graph/pr-binding.ts · read once per wake)
  const binding = (require('../land-graph/pr-binding.js') as typeof import('../land-graph/pr-binding.js')).liveBindingContext(stateRoot, items);
  const prs = cells.filter(c => c.status === 'yellow').flatMap(c => evidencePrRefs(c.evidence ?? '')).filter(pr => triage.merged.has(pr));
  const collectorDeps: CollectorDeps = {
    merged: triage.merged, landedHead: pr => landed.get(pr) ?? null, cacheDir: butlerHome(stateRoot),
    cells: items, pipelineCells: binding.pipeline!, ...(binding.trail ? { trail: binding.trail } : {}), metaFetchPerTick: GREEN_RULES.prMetaFetchPerTick,
    prMeta: pr => {
      const r = spawnSync('gh', ['pr', 'view', String(pr), '--json', 'headRefOid,files,title,body,headRefName'], { cwd: HQ_REPO_DIR, encoding: 'utf8', timeout: 30_000 });
      if (r.status !== 0) return null;
      const j = JSON.parse(r.stdout) as { headRefOid?: string; files?: Array<{ path?: string }>; title?: string; body?: string | null; headRefName?: string };
      return { head: j.headRefOid ?? null, files: Array.isArray(j.files) ? j.files.map(f => String(f.path ?? '')).filter(Boolean) : null,
        title: j.title ?? '', body: typeof j.body === 'string' ? j.body : null, headRef: j.headRefName ?? null };
    },
    // SIM-SCENES-OWN-DIFF: the PR-own change lines of the landed head (the one delta definition · HQ repo)
    ownChange: (pr, head) => {
      const g = gitAt(HQ_REPO_DIR, { timeoutMs: 60_000 });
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
    security: (pr, head) => landDeps.security(pr, head),
    ...(landDeps.terra ? { terra: (pr: number, head: string) => landDeps.terra!(pr, head) } : {}),
  };
  const prFacts = collectPrFacts(prs, collectorDeps);
  const store = openMsgStore(defaultMsgStorePath());
  const ladder = loadFederationLadder();
  const hands: HandIn[] = openHands(store, { now: now.getTime(), ladder, windowMs: 24 * 3_600_000 }).map(h => ({
    id: h.id, rootId: h.rootId, sender: h.sender, receiver: h.receiver, blockedSeat: h.blockedSeat, cell: refValue(h.refs, 'cell:') ?? h.blockId, reason: h.reason,
    refs: h.refs ?? [], createdAtMs: h.createdAtMs, body: h.body,
  })).filter(inJudgeDomain);
  let restrictionSnapshot: RestrictionSnapshot | null = null;
  try { restrictionSnapshot = loadRestrictionSnapshot(join(import.meta.dir, '../../graphs/policies/judging.yaml')); } catch { /* unknown is fail-closed for signing */ }
  const view: ButlerView = { now, version, actable: target.actable, targetWhy: target.why, build: installedBuildSha(join(import.meta.dir, '..', '..')), cells, prFacts, restrictionSnapshot, holds: readHolds(stateRoot, now), blocks: readLiveBlocks(stateRoot, version, now.getTime() - 60 * 60_000, now.getTime()), hands };
  const memory = fileMemory(stateRoot);
  const post = (key: string, to: string, body: string, kind = 'request'): number | null => {
    const w = appendOnce(store, key, () => ({ from: BUTLER_SEAT, to, body, kind, intent: kind === 'status' || kind === 'info' ? 'info' : 'decision', refs: [key] }));
    return w.fresh ? w.mail.id : null;
  };
  const ports: ButlerPorts = {
    memory, merged: new Set(triage.merged.keys()),
    sign: (cell, evidence, expected, attribution) => { setItemIfSnapshot(version, cell, { status: 'green', evidence }, BUTLER_SEAT, expected as Pick<ChecklistItem, 'title' | 'status' | 'evidence' | 'doneCriterion'>, attribution); },
    // fresh receipt / focused / security read right before signing (head ⊕ files come from the merged-PR cache — immutable)
    freshFacts: (cell) => collectPrFacts(evidencePrRefs(cell.evidence ?? ''), collectorDeps),
    readCell: (cell) => { const i = listChecklist(version).items.find(x => x.id === cell); return i ? { id: i.id, title: i.title, status: i.status, evidence: i.evidence ?? '', ...(i.doneCriterion ? { doneCriterion: i.doneCriterion } : {}), updatedAt: i.updatedAt, updatedBy: i.updatedBy, ...(i.owner ? { owner: i.owner } : {}) } : null; },
    judgeCriterion: input => classifyBoardRequirements(input),
    decomposeCriterion: (cellId, criterion) => decomposeDoneCriterion(cellId, criterion),
    judgeModel: (() => { try { const r = judgeLlmRoute(); return r.ok ? `${r.provider}/${r.model}` : `unavailable: ${r.why}`; } catch (e) { return `unavailable: ${String(e).slice(0, 80)}`; } })(),
    expireHolds: (by, unlockFacts) => expireDue(stateRoot, { by, unlockFacts }),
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
    // JUDGE-MAIN-RED-NOT-BLOCKING: a main baseline run counts only on a commit of origin/main that does not carry the PR
    simMainIndependent: (main12, pr, head) => mainIndependentLive(main12, pr, head),
    // JUDGE-MAIN-RED-NOT-BLOCKING ③: the PR's comments ⊕ body (sim world summary JSON blocks) — one gh call per PR per 30 min
    prSimSummaries: pr => prSimSummariesLive(pr, butlerHome(stateRoot), now),
    // JUDGE-MAIN-RED-NOT-BLOCKING ②: one «main 빨강» cell per scene on this release (merged when it exists)
    openMainRed: (red, fromCell) => openMainRedLive(version, red, fromCell),
    // SUPERVISORS-EXECUTE-NOT-PROPOSE · SIM-RECEIPT-CARRY: the named scene, as judging.yaml sim_evidence.request.scene spells it
    // (every seed · both engines · runIds <pr>-<head12>-s<seed>-<scene>) — only on a build that carries the landed PR
    // (src/kit/requirement-judge/sim-run.ts · squash landings included · a sim of other code is no receipt).
    runSimScene: (world, scene, pr, head) => {
      const policy = loadSimEvidencePolicy();
      const runRoot = simEvidenceRunRoot(policy);
      const git = gitAt(HQ_REPO_DIR, { timeoutMs: 60_000 });
      return runNamedScene({
        policy, git, runRoot, buildSha: installedBuildSha(join(import.meta.dir, '..', '..')), exists: existsSync,
        fetchHead: n => { git(['fetch', '-q', 'origin', `pull/${n}/head`]); },
        // JUDGE-SCENE-RERUN-ON-BUILD: a seed that failed on an older build is set aside (never deleted) and run again on this one
        read: path => { try { return readFileSync(path, 'utf8'); } catch { return null; } },
        moveAside: (from, to) => { mkdirSync(dirname(to), { recursive: true }); renameSync(from, existsSync(to) ? `${to}.${Date.now()}` : to); },
        write: (path, text) => { writeFileSync(path, text); },
        // the child CLI with --test=<runRoot> writes <runRoot>/sim-world/<runId> — the first judging.yaml sim_evidence root (the
        // explicit root: cwd = dirname(runRoot) is ~ on the installed box, no git tree above it · JUDGE-BUTLER-SELF-RUN-FIX)
        run: argv => {
          const r = spawnElanousSync([...argv], { bin: process.argv[1]!, cwd: dirname(runRoot), stateDir: runRoot, encoding: 'utf8', timeout: 600_000, env: { ...process.env, ELANOUS_TRACK: BUTLER_SEAT } });
          return { rc: r.status ?? 1, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
        },
      }, world, scene, pr, head);
    },
    // BUTLER-E4-AUTORUN — the same CLI a person runs (isolated test universe inside), this process's own entry, 10 min cap.
    runEvidence: (cell, v) => {
      const r = spawnSync(process.execPath, [process.argv[1]!, 'release', 'checklist', 'evidence', 'run', cell, '--version', v], { encoding: 'utf8', timeout: 600_000, env: { ...process.env, ELANOUS_TRACK: BUTLER_SEAT } });
      return { rc: r.status ?? 1, out: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() };
    },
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
  return { view, ports, inbox: mailVoiceInbox(store), store, stateRoot, close: () => store.close() };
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
  const r = runGhCliWithResult(['pr', 'view', String(pr), '--json', 'body,comments'], { cwd: HQ_REPO_DIR, timeoutMs: 30_000 }); // the one gh door (governor)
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
function openMainRedLive(version: string, red: MainRedScene, fromCell: string): string | null {
  const id = `MAIN-RED-${red.scene}`.toUpperCase().replace(/[^A-Z0-9-]+/gu, '-');
  const line = `main 기존 빨강 ${new Date().toISOString().slice(0, 16)}Z — 장면 ${red.world ?? '?'}/${red.scene} ${red.verdicts.join('·')}${red.reasons.length ? ` (${red.reasons.slice(0, 2).join(' · ')})` : ''} · 기준 ${red.basis.join('·')} · ${fromCell} 의 PR ${red.pr}@${red.head.slice(0, 12)} 새 실패 0 (판정 집사)`;
  const items = listChecklist(version).items;
  if (items.some(i => i.id === id)) return appendEvidenceLine(version, id, line, BUTLER_SEAT) ? id : null;
  const g = gitAt(HQ_REPO_DIR, { timeoutMs: 60_000 });
  const subject = g(['log', '-1', '--format=%s', 'origin/main', '-G', red.scene, '--', 'src/ux-sim']).stdout.trim();
  const lastPr = Number(/\(#(\d+)\)\s*$/u.exec(subject)?.[1] ?? 0);
  const owner = (lastPr ? items.find(i => evidencePrRefs(i.evidence ?? '').includes(lastPr))?.owner : undefined) ?? 'OP';
  try {
    addItem(version, { id, title: `main 빨강: 장면 ${red.scene} ${red.verdicts.join('·')} — main 에서도 같은 꼴`, owner, dispatchKind: 'code', priority: 'P1',
      body: `판정 집사가 ${fromCell} 를 서명하며 분리한 main 기존 빨강 — 최근 수정 ${lastPr ? `PR ${lastPr}` : '(찾지 못함)'}${subject ? ` «${subject.slice(0, 100)}»` : ''}`,
      doneCriterion: `origin/main 에서 장면 ${red.scene} 이 seed 1~5 × legacy/graph 초록(또는 expect red 등록 + redReason 일치 = xfail)`,
      doneProof: { universe: 'sim', command: `eln --test sim world run ${red.world ?? '<world>'} --seed 1 --engine both --only ${red.scene}` },
      source: `judge-butler JUDGE-MAIN-RED-NOT-BLOCKING · ${fromCell}`, origin: { by: 'generator', generator: 'judge-butler', purpose: 'work' } });
    appendEvidenceLine(version, id, line, BUTLER_SEAT);
    return id;
  } catch { return null; }
}

/** Voice input adapter — mail. Messages to JUDGE-BUTLER (alias loop:judge-butler) that are not ✋ and not yet answered. */
export function mailVoiceInbox(store: MsgStore, lookbackMs = 24 * 3_600_000): VoiceInbox {
  return {
    pending(nowMs) {
      const rows = store.db.query(`SELECT id, sender, body, created_at, refs_json FROM msg_messages m WHERE recipient = ? AND sender != ? AND created_at >= ?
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
