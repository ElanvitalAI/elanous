// kit/hand-stall/live — RUN-DOCTOR-HAND-STALL-OWNER live wiring. Every read fails soft: an unreadable ledger adds no signal,
// an unreadable pane keeps only its status code (never counted as fine or as stalled from nothing).
//   sources: els federation rows (status code · activity · last output) ⊕ screens (local or remote · for the policy's literal
//   fragments only) ⊕ open ✋ (msg ledger · hand-raise-ladder) ⊕ open work blocks (steward cell-blocks) ⊕ the seat TUIs'
//   «[승인 요청 · <SEAT>]» request mails to OP without an OP decision receipt.
//   door: approve = OP's accepted receipt on that request mail (the seat TUI reads it by mail id · callId-bound) — no keys.
// WORKER-UNIFY: hands = the census. Which hands exist (seat · pane address · host) and which hosts did not answer come from
//   ONE liveWorkerCensus() call (src/worker/census.ts) — the same set DSP and GUARDIAN read, VM hands bound only as seat-registry
//   rows included. Each hand's status/activity facts come from the census' own pane listing (census.panes), looked up by address.
import { parseAddress } from '../../els/address.js';
import { paneSeatOf } from '../../seat/hand-pool-live.js';
import { zombieSince } from '../stall-elan/zombie.js';
import { zombieObservations } from '../stall-elan/zombie-live.js';
import { handsUnknown, type WorkerCensus } from '../../worker/census.js';
import { extractAwaitedCell, extractAwaitedPr, readHandStallPolicy, type ApprovalRequest, type HandLedgerFacts, type HandView, type LedgerCellWhoFact, type LedgerReceiptFact } from './index.js';
import { answersByBlock, answerOf, blockAnswersPath, readBlockAnswers, type BlockAnswerRow } from '../work-pull/block-answers.js';

const up = (s: unknown): string => (typeof s === 'string' ? s.trim().toUpperCase() : '');
const APPROVAL_HEAD = '[승인 요청 · ';

/** Parse one seat-TUI approval request body (src/tui/seat-approval-policy.ts createSeatApprovalHandler · postRequest). */
export function parseApprovalRequest(mailId: number, from: string, body: string, atMs: number): ApprovalRequest | null {
  if (!body.startsWith(APPROVAL_HEAD)) return null;
  const head = body.split('\n')[0] ?? '';
  if (!head.includes('Bash · ')) return null; // graph approvals are explicit human decision points — never auto
  const reason = head.includes(' · 이유 ') ? head.slice(head.indexOf(' · 이유 ') + ' · 이유 '.length).trim() : '';
  const line = body.split('\n').find(l => l.startsWith('명령(비밀 가림): '));
  if (!line) return null;
  const cmdStart = body.indexOf('명령(비밀 가림): ') + '명령(비밀 가림): '.length;
  const cmdEnd = body.indexOf('\n명령 이름: ', cmdStart);
  const command = (cmdEnd > 0 ? body.slice(cmdStart, cmdEnd) : body.slice(cmdStart)).trim();
  return { mailId, seat: up(from), command, reason, atMs };
}

export interface HandStallLive {
  /** null = the hands could not be read this tick (census pane source failed · pane listing unanswered) — «모름», never zero hands. */
  readonly views: readonly HandView[] | null;
  /** The newest pending approval request per seat. */
  readonly approvals: ReadonlyMap<string, ApprovalRequest>;
  /** Hand seats bound to a host whose pane listing did not answer (census.unobserved) · null = unknown this tick. */
  readonly unobserved: readonly { readonly seat: string; readonly host: string; readonly heldCells?: readonly string[] }[] | null;
}

/** A hand the run doctor reads: a census hand with a live pane ⊕ that pane's row from the listing (status · activity facts). */
export interface HandStallCandidate {
  readonly heartbeat?: number;
  readonly duplicateTabs: number;
  readonly seat: string;
  readonly address: string;
  readonly host?: string;
  readonly row: Readonly<Record<string, unknown>>;
}

/** Census sources that carry the pane listing — a fault in one means the hands are unknown this call, not absent. */

/**
 * WORKER-UNIFY: hands = the census. Pure: every census profile with body 'hand' and a live pane `address` whose row the pane
 * listing holds (looked up by address — a VM hand's row names no seat/cwd) is a candidate; the census' unobserved rows pass
 * through. A pane-source fault in the census or an unanswered listing (rows null) = unknown (both null) — never zero hands.
 */
export function handStallCandidates(
  census: Pick<WorkerCensus, 'profiles' | 'unobserved' | 'sourceErrors'>,
  rows: readonly Readonly<Record<string, unknown>>[] | null,
  conflicts = new Map<string, readonly string[]>(),
): { candidates: HandStallCandidate[] | null; unobserved: { seat: string; host: string }[] | null } {
  if (rows === null || handsUnknown(census)) return { candidates: null, unobserved: null };
  const byAddress = new Map<string, Readonly<Record<string, unknown>>>();
  for (const r of rows) if (typeof r.address === 'string' && r.address) byAddress.set(r.address, r);
  const candidates: HandStallCandidate[] = [];
  for (const p of census.profiles) {
    if (p.body !== 'hand') continue;
    const tabs = [...byAddress.values()].filter(r => r.state !== 'exited' && (r.address === p.address || paneSeatOf(r) === up(p.id)));
    const owners = tabs.filter(r => r.driveHolder === true);
    const seat = up(p.id);
    if (owners.length > 1) conflicts.set(seat, owners.map(r => String(r.address)));
    if (owners.length === 1) conflicts.delete(seat);
    if (conflicts.has(seat)) continue; // No fallback to the registry until a single holder is observed.
    const row = owners.length === 1 ? owners[0] : tabs.find(r => r.address === p.address) ?? tabs[0];
    if (!row) continue; // not in this listing — no facts to classify from (the next tick reads it)
    const host = typeof row.host === 'string' && row.host ? row.host : p.host;
    candidates.push({ seat: up(p.id), ...(p.heartbeatAt != null ? { heartbeat: p.heartbeatAt } : {}), duplicateTabs: Math.max(0, tabs.length - 1), address: String(row.address), ...(host ? { host } : {}),
      row });
  }
  return { candidates: candidates.sort((a, b) => a.seat.localeCompare(b.seat)), unobserved: census.unobserved.filter(u => !conflicts.has(up(u.seat))).map(u => ({ seat: up(u.seat), host: u.host })) };
}

async function mapLimit<T>(items: readonly T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => { while (next < items.length) { const i = next++; await fn(items[i]!); } }));
}

/** Pending approval requests (no accepted/rejected receipt by OP) newer than lookbackMin — newest per seat. */
export async function pendingApprovals(nowMs: number, lookbackMin: number): Promise<Map<string, ApprovalRequest>> {
  const out = new Map<string, ApprovalRequest>();
  try {
    const { defaultMsgStorePath, openMsgStoreReadOnly } = await import('../../msg/msg-store.js');
    const store = openMsgStoreReadOnly(defaultMsgStorePath());
    try {
      const since = new Date(nowMs - lookbackMin * 60_000).toISOString();
      const rows = store.db.query(`SELECT id, sender, body, created_at FROM msg_messages WHERE recipient = 'OP' AND created_at >= ? AND body LIKE ? ORDER BY id ASC`)
        .all(since, `${APPROVAL_HEAD}%`) as Array<{ id: number; sender: string; body: string; created_at: string }>;
      for (const r of rows) {
        const decided = store.listReceipts({ messageId: r.id }).some(x => x.recipient === 'OP' && (x.state === 'accepted' || x.state === 'rejected'));
        const req = parseApprovalRequest(r.id, r.sender, r.body, Date.parse(r.created_at));
        if (!req) continue;
        if (decided) { if (out.get(req.seat)?.mailId !== undefined && out.get(req.seat)!.mailId < r.id) out.delete(req.seat); continue; }
        out.set(req.seat, req); // ascending ids: the newest pending request per seat wins
      }
    } finally { store.close(); }
  } catch { /* no ledger → no approval signal */ }
  return out;
}

/** The live hand views — WORKER-UNIFY: the hands are the census' (one liveWorkerCensus call), never a second pool read.
 *  NOT a pure read: reconcileHandHolders writes the seat registry, so that it names the pane each hand is really in. Do not call it to look. */
export async function liveHandStall(input: { conflicts?: Map<string, readonly string[]>; now?: number; lookbackMin: number; readConcurrency?: number; readCensus?: (now: number) => Promise<WorkerCensus>; readScreens?: (addresses: readonly string[], concurrency: number) => Promise<ReadonlyMap<string, string | null>> }): Promise<HandStallLive> {
  const now = input.now ?? Date.now();
  const approvals = await pendingApprovals(now, input.lookbackMin);
  let picked: ReturnType<typeof handStallCandidates> = { candidates: null, unobserved: null };
  let cli: typeof import('../../els/federation-client.js') | null = null;
  try {
    const { liveWorkerCensus } = await import('../../worker/census.js');
    cli = await import('../../els/federation-client.js');
    const census = input.readCensus ? await input.readCensus(now) : await liveWorkerCensus({ now });
    picked = handStallCandidates(census, census.panes ?? null, input.conflicts);   // the census' own listing — one read per tick
  } catch { picked = { candidates: null, unobserved: null }; }
  if (picked.candidates === null || cli === null) return { views: null, approvals, unobserved: picked.unobserved };
  const candidates = picked.candidates;
  try { reconcileHandHolders(candidates); }
  catch (e) { console.error('Hand holder reconciliation failed', e); }
  const els = cli;
  const hands = new Map<string, NonNullable<HandView['hand']>>();
  try {
    const ladderModule = await import('../../msg/hand-raise-ladder.js');
    const { defaultMsgStorePath, openMsgStoreReadOnly } = await import('../../msg/msg-store.js');
    const store = openMsgStoreReadOnly(defaultMsgStorePath());
    try {
      for (const h of [...ladderModule.openHands(store, { now, ladder: ladderModule.loadFederationLadder() })].sort((a, b) => a.id - b.id))
        hands.set(up(h.blockedSeat), { id: h.id, owner: up(h.receiver), sinceMs: h.createdAtMs, ...(h.reason ? { reason: h.reason } : {}) });
    } finally { store.close(); }
  } catch { /* no ✋ signal */ }
  // HAND-STALL-SKIP-ANSWERED-BLOCKS — a block with an answer row (block-answers.jsonl · proceed/block-door 등
  // resume 없는 답) is answered: that hand is not waiting on a decision any more, so its block is no stall
  // signal (no decision stall · no deadline card). Fail-soft like every source: an unreadable ledger answers nothing.
  // HAND-WAIT-LEDGER-BOUND — bind each observed wait to live HQ facts, not a timer alone: keep the rich
  // blocksBySeat/allBlocksBySeat rows (version · refs · mailId) and apply the answered-block filter in the loop.
  const blocks = new Map<string, NonNullable<HandView['block']>>();
  const blocksBySeat = new Map<string, { cell: string; on: string; sinceMs: number; version: string; reason?: string; refs?: readonly string[]; dependsOn?: string; mailId?: number }>();
  const allBlocksBySeat = new Map<string, Array<{ cell: string; on: string; sinceMs: number; version: string; reason?: string; refs?: readonly string[]; dependsOn?: string; mailId?: number }>>();
  try {
    const { openBlocksAllBoards } = await import('../../fed-state/block-clock.js');
    const { effectiveInstanceRoot } = await import('../../instance/resolve.js');
    const { cellBlocksPath, readCellBlockRows } = await import('../../steward/space/cell-block.js');
    const root = effectiveInstanceRoot();
    const answers = answersByBlock(readBlockAnswers(blockAnswersPath(root))); // answered → not a stall signal
    for (const b of openBlocksAllBoards(readCellBlockRows(cellBlocksPath(root)))) {
      const atMs = Date.parse(b.at);
      if (!Number.isFinite(atMs)) continue;
      if (answerOf(answers, b)) continue; // HAND-STALL-SKIP-ANSWERED-BLOCKS (main's filter, kept)
      const key = up(b.by);
      const on = up(b.decisionOwner ?? b.on);
      const row = { cell: b.cell, on, sinceMs: atMs, version: b.version, ...(b.reason ? { reason: b.reason } : {}), ...(b.refs ? { refs: b.refs } : {}), ...(b.dependsOn ? { dependsOn: b.dependsOn } : {}), ...(b.mailId ? { mailId: b.mailId } : {}) };
      const list = allBlocksBySeat.get(key) ?? [];
      list.push(row);
      allBlocksBySeat.set(key, list);
      const prev = blocksBySeat.get(key);
      if (!prev || prev.sinceMs < atMs) {
        blocksBySeat.set(key, row);
        blocks.set(key, { cell: b.cell, on, ...(b.kind ? { kind: b.kind } : {}), sinceMs: atMs, ...(b.refs ? { refs: b.refs } : {}), ...(b.dependsOn ? { dependsOn: b.dependsOn } : {}) });
      }
    }
  } catch { /* no block signal */ }
  // HAND-WAIT-LEDGER-BOUND — pre-load HQ ledger snapshots once per tick (pregate receipts ⊕ checklist items).
  let ledgerPolicy: ReturnType<typeof readHandStallPolicy>['ledgerBound'] | null = null;
  try { ledgerPolicy = readHandStallPolicy().ledgerBound; } catch { ledgerPolicy = null; }
  const pregateByPr = new Map<number, LedgerReceiptFact>();
  try {
    const { seatStateRoot, pregateLane, scanPregateLane } = await import('../../loop-agent/bodies/run-lifecycle-shared.js');
    const since = now - Math.max(0, ledgerPolicy?.pregateLookbackMin ?? 360) * 60_000;
    const root = seatStateRoot();
    for (const lane of ['PREGATE-GREEN', 'PREGATE-RED'] as const) {
      const rows = scanPregateLane(pregateLane(lane, root), since) ?? [];
      for (const x of rows) {
        if (x.pr === null) continue;
        const prev = pregateByPr.get(x.pr);
        if (!prev || x.at > prev.atMs) pregateByPr.set(x.pr, { pr: x.pr, lane: lane === 'PREGATE-GREEN' ? 'green' : 'red', id: x.id, head: x.head, atMs: x.at });
      }
    }
  } catch { /* no pregate evidence lane */ }
  const zombiePolicy = readHandStallPolicy().zombie;
  const zombie = (() => { try { return zombieObservations(now, zombiePolicy.unackedMin, candidates.map(c => c.seat)); } catch { return null; } })();
  const cellIndex = new Map<string, { cell: string; version: string; status: string; owner: string | null; writer: string | null }>();
  const heldBySeat = new Map<string, string[]>();
  const claims = new Map<string, { cell: string; priority: string }[]>();
  const claimedBySeat = new Set<string>();
  const p0 = new Set<string>();
  let boardKnown = false;
  try {
    const { listChecklist } = await import('../../release-loop/checklist.js');
    const { liveScheduledVersions } = await import('../../kit/work-pull/board-walk-live.js');
    for (const version of [...new Set(liveScheduledVersions())]) {
      for (const item of listChecklist(version).items) {
        const idUp = item.id.toUpperCase();
        if (!cellIndex.has(idUp)) cellIndex.set(idUp, { cell: item.id, version, status: item.status, owner: item.owner ?? null, writer: item.writer?.seat ?? null });
        if (item.status === 'yellow') {
          if (item.writer?.seat) {
            const writer = up(item.writer.seat);
            claimedBySeat.add(writer);
            const list = claims.get(writer) ?? [];
            if (!list.some(c => c.cell === item.id)) list.push({ cell: item.id, priority: item.priority ?? '' });
            claims.set(writer, list);
          }
          if (item.priority === 'P0') p0.add(item.id);
          const holder = up(item.writer?.seat ?? item.owner);
          if (holder) {
            const list = heldBySeat.get(holder) ?? [];
            if (!list.includes(item.id)) list.push(item.id);
            heldBySeat.set(holder, list);
          }
        }
      }
    }
    const { effectiveInstanceRoot } = await import('../../instance/resolve.js');
    const { readPriorityOrder } = await import('../../steward/space/work-next-cli.js');
    for (const [cell, hint] of Object.entries(readPriorityOrder(effectiveInstanceRoot()).hints ?? {})) {
      if (Date.parse(hint.until) <= now || cellIndex.get(up(cell))?.status !== 'yellow') continue;
      const seat = up(hint.seat);
      const held = heldBySeat.get(seat) ?? [];
      if (!held.includes(cell)) held.push(cell);
      heldBySeat.set(seat, held);
    }
    boardKnown = true;
  } catch { /* no checklist snapshot */ }
  for (const cells of heldBySeat.values()) cells.sort((a, b) => Number(p0.has(b)) - Number(p0.has(a)) || a.localeCompare(b));
  const views: HandView[] = [];
  try {
    const concurrency = input.readConcurrency ?? 4;
    const screens = await input.readScreens?.(candidates.map(c => c.address), concurrency);
    await mapLimit(candidates, concurrency, async ({ row, seat, address, host, duplicateTabs, heartbeat }) => {
      const status = row.status && typeof row.status === 'object' ? row.status as { state?: unknown; reason?: unknown; detail?: unknown; since?: unknown } : undefined;
      const screen = screens ? screens.get(address) ?? null : await els.federationReadScreen(address).catch(() => null);
      const hand = hands.get(seat); const block = blocks.get(seat); const approval = approvals.get(seat);
      const blockMeta = blocksBySeat.get(seat);
      const ledger: { receipt?: LedgerReceiptFact; reply?: NonNullable<HandLedgerFacts['reply']>; cellWho?: LedgerCellWhoFact; heldCells?: readonly string[] } = {};
      try {
        const wait = extractAwaitedCell({ ...(block ? { block } : {}), ...(hand ? { hand: { owner: hand.owner, refs: hand.refs } } : {}) });
        const pr = extractAwaitedPr({ ...(blockMeta ? { block: { refs: blockMeta.refs, dependsOn: blockMeta.dependsOn, reason: blockMeta.reason } } : {}), ...(hand ? { hand: { refs: hand.refs, reason: hand.reason } } : {}), ...(screen !== null && screen !== undefined ? { screen } : {}) });
        if (pr !== null) {
          const hit = pregateByPr.get(pr);
          if (hit) ledger.receipt = hit;
        }
        if (wait) {
          const hit = cellIndex.get(wait.cell);
          if (hit) ledger.cellWho = { ...hit, awaitedSeat: wait.awaitedSeat };
        }
        const stateUp = up(status?.state);
        const roots = allBlocksBySeat.get(seat) ?? [];
        const checkReply = roots.length > 0 || Boolean(hand) || stateUp === 'BLOCKED' || stateUp === 'WAITING_REPLY';
        if (checkReply) {
          const { answerToBlockedSeat } = await import('../../tui/blocked-resume.js');
          const { defaultMsgStorePath, openMsgStoreReadOnly } = await import('../../msg/msg-store.js');
          const lookbackMs = Math.max(1, ledgerPolicy?.replyLookbackMin ?? 360) * 60_000;
          const store = openMsgStoreReadOnly(defaultMsgStorePath());
          try {
            const mailIds = [...roots.map(b => b.mailId).filter((id): id is number => typeof id === 'number'), ...(hand ? [hand.id] : [])];
            const waitSinceMs = blockMeta?.sinceMs ?? hand?.sinceMs ?? (typeof status?.since === 'number' ? status.since : now - lookbackMs);
            const answer = answerToBlockedSeat(store, { seat, ...(mailIds.length ? { mailIds } : {}), sinceMs: waitSinceMs }, { lookbackMs, slackMs: 30_000 });
            if (answer) {
              ledger.reply = { handId: answer.handId, ...(blockMeta ? { blockCell: blockMeta.cell } : {}), answerId: answer.answerId, by: answer.by, closedBy: answer.closedBy, text: answer.text, atMs: now };
            } else {
              const direct = store.db.query(`SELECT r.id, r.sender, r.body, r.created_at FROM msg_messages r JOIN msg_messages q ON q.id = r.reply_to WHERE r.recipient = ? AND q.sender = ? AND r.sender != ? AND r.created_at >= ? ORDER BY r.id DESC LIMIT 1`)
                .get(seat, seat, seat, new Date(Math.max(0, waitSinceMs - 30_000)).toISOString()) as { id: number; sender: string; body: string; created_at: string } | null;
              if (direct) ledger.reply = { ...(blockMeta ? { blockCell: blockMeta.cell } : {}), answerId: direct.id, by: direct.sender, closedBy: 'direct-reply', text: direct.body, atMs: Date.parse(direct.created_at) || now };
            }
          } finally { store.close(); }
        }
        const held = heldBySeat.get(seat);
        if (held && held.length) ledger.heldCells = held;
      } catch { /* each ledger lane fails soft; classification retains structured pane state */ }
      const working = up(status?.state) === 'WORKING' || up(row.activityState ?? row.state) === 'WORKING';
      const lastProgress = Math.max(typeof row.lastEventAtMs === 'number' ? row.lastEventAtMs : -Infinity, zombie?.progress.get(seat) ?? -Infinity);
      const paneSince = typeof status?.since === 'number' ? status.since : zombie?.pool.get(seat);
      const onset = zombie && boardKnown && working && !approval && !zombie.quarantined.has(seat)
        ? zombieSince({ now, workingSince: paneSince ?? now, unackedSince: zombie.mail.get(seat) ?? now, lastProgress,
          withoutCellMin: zombie.policy.workingWithoutCellMin, unackedMin: zombiePolicy.unackedMin, claimed: claimedBySeat.has(seat) })
        : undefined;
      const reported = zombie?.pool.get(seat);
      views.push({ duplicateTabs, claims: boardKnown ? claims.get(seat) : undefined,
        platform: row.reach === 'local' ? process.platform : String(row.platform ?? row.os ?? ''),
        local: row.reach === 'local', frozen: row.stalled === true || up(status?.state) === 'FROZEN',
        progress: zombie?.progress.get(seat), heartbeat,
        seat, address, ...(host ? { host } : {}),
        ...(typeof row.pid === 'number' && row.pid > 0 ? { pid: row.pid } : {}),
        ...(typeof row.sessionId === 'string' ? { sessionId: row.sessionId } : {}),
        ...(onset === undefined ? {} : { zombieSince: onset }),
        ...(zombie?.quarantined.has(seat) ? { quarantined: true } : {}),
        ...(reported !== undefined && working && !approval && !hand && !block && !claimedBySeat.has(seat)
          && lastProgress <= reported && (paneSince ?? reported) <= reported && !zombie?.quarantined.has(seat)
          ? { poolZombie: true } : {}),
        ...(status && typeof status.state === 'string' ? { status: { state: status.state, ...(typeof status.reason === 'string' ? { reason: status.reason } : {}), ...(typeof status.detail === 'string' ? { detail: status.detail } : {}), ...(typeof status.since === 'number' ? { since: status.since } : {}) } } : {}),
        ...(typeof row.activityState === 'string' ? { activity: row.activityState } : typeof row.state === 'string' ? { activity: row.state } : {}),
        ...(typeof row.lastEventAtMs === 'number' ? { lastOutputAtMs: row.lastEventAtMs } : {}),
        ...(typeof row.personKeyAt === 'number' && Number.isSafeInteger(row.personKeyAt) && row.personKeyAt >= 0 ? { personKeyAt: row.personKeyAt } : {}),
        ...(typeof row.viewerCount === 'number' && Number.isSafeInteger(row.viewerCount) && row.viewerCount >= 0 ? { viewerCount: row.viewerCount } : {}),
        ...(screen !== null && screen !== undefined ? { screen } : {}),
        ...(hand ? { hand } : {}), ...(block ? { block } : {}), ...(approval ? { approval } : {}),
        ...(Object.keys(ledger).length ? { ledger } : {}),
      });
    });
  } catch { return { views: null, approvals, unobserved: picked.unobserved }; } // els not answering → unknown, not zero hands
  return { views: views.sort((a, b) => a.seat.localeCompare(b.seat)), approvals, unobserved: picked.unobserved?.filter(d => !zombie?.quarantined.has(d.seat)).map(d => ({
    ...d, ...(boardKnown ? { heldCells: heldBySeat.get(d.seat) ?? [] } : {}),
  })) ?? null };
}

/** Re-check right before the receipt: still pending (no OP decision) · still the seat's newest request · the seat still reports
 *  WAITING_APPROVAL (when the status is known). */
export async function recheckApproval(req: ApprovalRequest, lookbackMin: number): Promise<{ ok: boolean; why: string }> {
  const now = Date.now();
  const pending = await pendingApprovals(now, lookbackMin);
  const cur = pending.get(req.seat);
  if (!cur) return { ok: false, why: '이미 결정됐거나 창 시간 밖' };
  if (cur.mailId !== req.mailId) return { ok: false, why: `더 새 승인 요청 #${cur.mailId} 가 있다 — 이 창은 닫혔다` };
  try {
    const cli = await import('../../els/federation-client.js');
    const { paneSeatOf } = await import('../../seat/hand-pool-live.js');
    const rows = (await cli.federationPaneRows()) ?? [];
    const row = rows.find(r => up(paneSeatOf(r as { seat?: unknown; cwd?: unknown })) === req.seat);
    const state = row && row.status && typeof row.status === 'object' ? up((row.status as { state?: unknown }).state) : '';
    if (state && state !== 'WAITING_APPROVAL') return { ok: false, why: `자리 상태 ${state} — 승인 창이 이미 닫혔다` };
  } catch { /* status unknown: the receipt still binds to this request only */ }
  return { ok: true, why: '대기 중' };
}

/** The door: DELEGATED-APPROVAL-FORMAL (0.4.3) — a supervisor may leave an accepted receipt in OP's place only as a
 * declared, formally-marked delegated approval. 권한 선언(OP 의 seat-state/OP/delegated-approvers 등재)이 없으면 영수를
 * 남기지 않는다(선언 없는 우회 금지 — 자리 TUI 도 그런 영수를 승인으로 읽지 않는다). 파괴 명령 제외는 호출 쪽
 * approvalVerdict(safe_approval · allow_reasons · deny_literals)의 통과분만 여기 온다. */
export async function approveRequest(req: ApprovalRequest, rule: string, deps: { msgPath?: string; seatStateRoot?: string } = {}): Promise<{ ok: boolean; line: string }> {
  try {
    const { seatStateRoot } = await import('../../loop-agent/bodies/run-lifecycle-shared.js');
    const { readDelegatedApprovers } = await import('../../tui/seat-approval-policy.js');
    const root = deps.seatStateRoot ?? seatStateRoot();
    if (!readDelegatedApprovers(root).has('RUN-DOCTOR'))
      return { ok: false, line: 'OP 위임 승인자 선언 없음(seat-state/OP/delegated-approvers 에 RUN-DOCTOR 등재 필요) — 영수 안 남김' };
    const { MsgStore, defaultMsgStorePath } = await import('../../msg/msg-store.js');
    const store = new MsgStore(deps.msgPath ?? defaultMsgStorePath());
    try {
      store.recordReceipt({ messageId: req.mailId, recipient: 'OP', state: 'accepted', source: 'loop-agent', reason: `DELEGATED-APPROVAL RUN-DOCTOR safe-approve ${rule}`.slice(0, 200) });
      return { ok: true, line: `#${req.mailId} accepted (DELEGATED-APPROVAL RUN-DOCTOR · ${rule})` };
    } finally { store.close(); }
  } catch (e) { return { ok: false, line: `영수 실패 — ${e instanceof Error ? e.message : String(e)}`.slice(0, 200) }; }
}

/** The newest unanswered open block per hand — the block stall signal liveHandStall feeds classifyHand
 * (HAND-STALL-SKIP-ANSWERED-BLOCKS). A block whose identity (version · cell · at) has an answer row in
 * block-answers.jsonl (proceed · block-door 등 resume 없는 답 — kit/work-pull/block-answers) is answered: that
 * hand is not waiting on a decision any more, so its block never becomes a decision stall nor a deadline card.
 * Unanswered open blocks stand (newest per hand wins). Pure over the two ledgers' rows. */
export function blockSignalsBySeat(
  rows: readonly { readonly version: string; readonly cell: string; readonly by: string; readonly on: string; readonly at: string; readonly kind?: string; readonly decisionOwner?: string }[],
  answers: ReadonlyMap<string, BlockAnswerRow>,
): Map<string, NonNullable<HandView['block']>> {
  const out = new Map<string, NonNullable<HandView['block']>>();
  for (const b of rows) {
    const at = Date.parse(b.at);
    if (!Number.isFinite(at)) continue;
    if (answerOf(answers, b)) continue; // answered (resume 없는 답) → not a stall signal
    const prev = out.get(up(b.by));
    if (!prev || prev.sinceMs < at) out.set(up(b.by), { cell: b.cell, on: up(b.decisionOwner ?? b.on), ...(b.kind ? { kind: b.kind } : {}), sinceMs: at });
  }
  return out;
}

export function reconcileHandHolders(candidates: readonly HandStallCandidate[], seatStateRoot?: string) {
  const holders = new Map<string, { host: string; target: string }>();
  for (const { seat, row, address } of candidates) {
    if (row.driveHolder !== true || row.state === 'exited') continue;
    const a = parseAddress(address);
    if (a) holders.set(seat, { host: row.reach === 'local' ? 'local' : a.host, target: `els:${a.ws}/${a.tab}/${a.pane}` });
  }
  if (!holders.size) return;
  const { syncSeatRegistryFromEls } = require('../../loops/msg-wake.js') as typeof import('../../loops/msg-wake.js');
  return syncSeatRegistryFromEls([], new Set(), seatStateRoot ? { seatStateRoot } : {}, holders);
}
