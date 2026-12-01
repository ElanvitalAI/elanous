// kit/hand-stall/live — RUN-DOCTOR-HAND-STALL-OWNER live wiring. Every read fails soft: an unreadable ledger adds no signal,
// an unreadable pane keeps only its status code (never counted as fine or as stalled from nothing).
//   sources: els federation rows (status code · activity · last output) ⊕ screens (local or remote · for the policy's literal
//   fragments only) ⊕ open ✋ (msg ledger · hand-raise-ladder) ⊕ open work blocks (steward cell-blocks) ⊕ the seat TUIs'
//   «[승인 요청 · <SEAT>]» request mails to OP without an OP decision receipt.
//   door: approve = OP's accepted receipt on that request mail (the seat TUI reads it by mail id · callId-bound) — no keys.
import { type ApprovalRequest, type HandView } from './index.js';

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
  readonly views: readonly HandView[];
  /** The newest pending approval request per seat. */
  readonly approvals: ReadonlyMap<string, ApprovalRequest>;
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

/** The live hand views (hand seats from the federation hand pool). */
export async function liveHandStall(input: { now?: number; lookbackMin: number; readConcurrency?: number }): Promise<HandStallLive> {
  const now = input.now ?? Date.now();
  const approvals = await pendingApprovals(now, input.lookbackMin);
  let handSeats: Set<string> | undefined;
  try { const { liveHandPool } = await import('../../seat/hand-pool-live.js'); handSeats = new Set((await liveHandPool({ now })).map(h => up(h.seat))); } catch { handSeats = undefined; }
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
  const blocks = new Map<string, NonNullable<HandView['block']>>();
  try {
    const { openBlocksAllBoards } = await import('../../fed-state/block-clock.js');
    const { effectiveInstanceRoot } = await import('../../instance/resolve.js');
    const { cellBlocksPath, readCellBlockRows } = await import('../../steward/space/cell-block.js');
    for (const b of openBlocksAllBoards(readCellBlockRows(cellBlocksPath(effectiveInstanceRoot())))) {
      const at = Date.parse(b.at);
      if (!Number.isFinite(at)) continue;
      const prev = blocks.get(up(b.by));
      if (!prev || prev.sinceMs < at) blocks.set(up(b.by), { cell: b.cell, on: up(b.decisionOwner ?? b.on), ...(b.kind ? { kind: b.kind } : {}), sinceMs: at });
    }
  } catch { /* no block signal */ }
  const views: HandView[] = [];
  try {
    const cli = await import('../../cli/els-cli.js');
    const { paneSeatOf } = await import('../../seat/hand-pool-live.js');
    const rows = (await cli.federationPaneRows()) ?? [];
    const handRows = rows.flatMap(row => {
      const seat = paneSeatOf(row as { seat?: unknown; cwd?: unknown });
      return seat && (handSeats ? handSeats.has(up(seat)) : up(seat).startsWith('HAND-')) && typeof row.address === 'string' ? [{ row, seat: up(seat) }] : [];
    });
    await mapLimit(handRows, input.readConcurrency ?? 4, async ({ row, seat }) => {
      const status = row.status && typeof row.status === 'object' ? row.status as { state?: unknown; reason?: unknown; detail?: unknown; since?: unknown } : undefined;
      const screen = await cli.federationReadScreen(row.address as string).catch(() => null);
      const hand = hands.get(seat); const block = blocks.get(seat); const approval = approvals.get(seat);
      views.push({
        seat, address: row.address as string, ...(typeof row.host === 'string' ? { host: row.host } : {}),
        ...(status && typeof status.state === 'string' ? { status: { state: status.state, ...(typeof status.reason === 'string' ? { reason: status.reason } : {}), ...(typeof status.detail === 'string' ? { detail: status.detail } : {}), ...(typeof status.since === 'number' ? { since: status.since } : {}) } } : {}),
        ...(typeof row.activityState === 'string' ? { activity: row.activityState } : typeof row.state === 'string' ? { activity: row.state } : {}),
        ...(typeof row.lastEventAtMs === 'number' ? { lastOutputAtMs: row.lastEventAtMs } : {}),
        ...(screen !== null && screen !== undefined ? { screen } : {}),
        ...(hand ? { hand } : {}), ...(block ? { block } : {}), ...(approval ? { approval } : {}),
      });
    });
  } catch { /* els not answering → no views */ }
  return { views: views.sort((a, b) => a.seat.localeCompare(b.seat)), approvals };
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
    const cli = await import('../../cli/els-cli.js');
    const { paneSeatOf } = await import('../../seat/hand-pool-live.js');
    const rows = (await cli.federationPaneRows()) ?? [];
    const row = rows.find(r => up(paneSeatOf(r as { seat?: unknown; cwd?: unknown })) === req.seat);
    const state = row && row.status && typeof row.status === 'object' ? up((row.status as { state?: unknown }).state) : '';
    if (state && state !== 'WAITING_APPROVAL') return { ok: false, why: `자리 상태 ${state} — 승인 창이 이미 닫혔다` };
  } catch { /* status unknown: the receipt still binds to this request only */ }
  return { ok: true, why: '대기 중' };
}

/** The door: OP's accepted receipt on the request mail (the seat TUI polls it every 5 s and approves only that callId). */
export async function approveRequest(req: ApprovalRequest, rule: string): Promise<{ ok: boolean; line: string }> {
  try {
    const { MsgStore, defaultMsgStorePath } = await import('../../msg/msg-store.js');
    const store = new MsgStore(defaultMsgStorePath());
    try {
      store.recordReceipt({ messageId: req.mailId, recipient: 'OP', state: 'accepted', source: 'loop-agent', reason: `RUN-DOCTOR safe-approve ${rule}`.slice(0, 200) });
      return { ok: true, line: `#${req.mailId} accepted (RUN-DOCTOR · ${rule})` };
    } finally { store.close(); }
  } catch (e) { return { ok: false, line: `영수 실패 — ${e instanceof Error ? e.message : String(e)}`.slice(0, 200) }; }
}
