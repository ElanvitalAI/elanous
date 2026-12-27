// KIT mail-door · prescription mail — PRESCRIPTION-TO-OWNER-KPI ②③ (0.4.12 P0 · RCA seat-state/OP/COORDINATOR-ELAN-RCA-1211.md S2).
//
// S: 12-11 all 115 of OP's mails were stored needsAck false (#354811 OP → DSP «02:30 기한» = kind coord → info → consumed) · two
//    multi-owner asks to COS (#357665 «→ DSP·GUARDIAN» · #358025 «→ TRAIN-MANAGER·GATE-DESK·BRD») were acked by COS and reached no
//    owner's box.
// C: a reply duty existed only when the sender typed a deadline · COS had no door that spreads an ask · nothing told OP an ask
//    went unanswered past its deadline.
// Q: how does a prescription become an obligation the owner sees, and its silence a row OP sees — with no number in TypeScript?
// A: one policy (graphs/policies/prescription-mail.yaml), three pure readers here:
//    ① requestDuty — the post gate's patch for an ask from a prescription sender (needsAck · intent request · default deadline)
//    ② overdueRows — the COS tick's «미회신» rows (deadline passed · no recipient reply) — live query in overdueAsks
//    ③ fanoutOwners — the owners a mail to COS addresses (refs owner:<ADDR> first · else the first-line «→ A·B·C:» header whose
//       every name is a liaison-map actor) → fanoutDoor posts one row per owner and answers the original with the list.
//
// 세 얼굴: 관측 = the stored envelope (needsAck · deadlineAt) ⊕ the fan-out rows (refs fanout-by:<actor> ⊕ msg:<id>) ⊕ the «미회신»
//   rows (refs cos:unanswered ⊕ msg:<id>) / 판단 근거 = prescription-mail.yaml ⊕ liaison-map.yaml actors / 수복과 인계 = an
//   unreadable policy = no patch, no rows (the pre-policy behaviour · never a guessed owner) · a header with one unknown name is
//   not an addressing header (the voice answers as before).
import { readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { MessageEnvelope, MsgStore } from '../../msg/msg-store.js';
import type { DspDeps } from '../../loop-agent/bodies/hand-steward.js';

export const PRESCRIPTION_MAIL_POLICY = join(resolve(import.meta.dir, '../../..'), 'graphs', 'policies', 'prescription-mail.yaml');
/** Read and settle the DSP's assignment alerts without advancing its mailbox cursor. */
export function overdueAssignDoors(open: () => MsgStore): Required<Pick<DspDeps, 'readOverdueAssigns' | 'ackOverdueAssign' | 'assignAnswered'>> {
  const box = 'DSP';
  const on = <T>(f: (store: MsgStore) => T): T => { const store = open(); try { return f(store); } finally { store.close(); } };
  const answered = (store: MsgStore, id: number): boolean => !!store.db.query(`SELECT 1 FROM msg_messages r JOIN msg_messages m ON m.id = r.reply_to WHERE m.id = ? AND r.sender = m.recipient
    AND (r.recipient = m.sender OR instr(COALESCE(r.refs_json, ''), '"forwarded-from:' || m.sender || '"') > 0) LIMIT 1`).get(id);
  return {
    assignAnswered: id => on(store => answered(store, id)),
    ackOverdueAssign: id => { try { on(store => store.recordReceipt({ messageId: id, recipient: box, state: 'seen', source: 'loop-agent', reason: 'every assignment in it is settled' })); } catch { /* unread: judged again next tick */ } },
    readOverdueAssigns() {
      try {
        return on(store => {
          const PAGE = 1000, unread: ReturnType<MsgStore['list']> = []; // largest page the store gives
          for (let page = store.list(box, 0, PAGE); ; page = store.list(box, page.at(-1)!.id, PAGE)) { unread.push(...page); if (page.length < PAGE) break; }
          return unread.filter(m => m.from.toUpperCase() === 'COS' && (m.refs ?? []).includes('cos:unanswered:assign'))
          .flatMap(alert => (alert.refs ?? []).filter(r => r.startsWith('msg:')).flatMap(ref => {
            const msgId = Number(ref.slice(4)), orig = Number.isSafeInteger(msgId) ? store.getMessage(msgId) : null;
            const cell = orig?.refs?.find(r => r.startsWith('cell:'))?.slice(5);
            // An unreadable reference is unknown, not settled: retain the alert for a later tick.
            return [{ cell: cell ?? '', seat: orig?.to.toUpperCase() ?? '', msgId, alertId: alert.id, answered: orig ? answered(store, msgId) : false }];
          }));
        });
      } catch { return []; }
    },
  };
}

export const FANOUT_BY_REF = 'fanout-by:';
export const UNANSWERED_REF = 'cos:unanswered';

export interface PrescriptionMailPolicy {
  readonly requestDuty: { readonly senders: readonly string[]; readonly kinds: readonly string[]; readonly defaultDeadlineMin: number };
  readonly overdue: { readonly watchSenders: readonly string[]; readonly notify: string; readonly lookbackH: number; readonly rowsPerTickMax: number; readonly assignFoldWindowMin?: number };
  readonly fanout: { readonly actors: readonly string[]; readonly ownerRef: string; readonly arrow: string; readonly separators: readonly string[]; readonly defaultDeadlineMin: number };
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const up = (s: string): string => s.trim().toUpperCase();
const strList = (v: unknown, where: string): string[] => {
  if (!Array.isArray(v) || !v.every(x => typeof x === 'string' && x.length)) throw new Error(`prescription-mail: ${where} must be a list of strings`);
  return v as string[];
};
const posNum = (o: Obj, k: string, where: string): number => {
  const v = o[k];
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw new Error(`prescription-mail: ${where}.${k} must be a positive number`);
  return v;
};
const text = (o: Obj, k: string, where: string): string => {
  const v = o[k];
  if (typeof v !== 'string' || !v.length) throw new Error(`prescription-mail: ${where}.${k} must be a string`);
  return v;
};

/** Pure: the YAML document → policy · throws on a malformed file (the reader turns that into «no policy»). */
export function parsePrescriptionMailPolicy(doc: unknown): PrescriptionMailPolicy {
  if (!isObj(doc)) throw new Error('prescription-mail: root must be a mapping');
  const rd = isObj(doc.request_duty) ? doc.request_duty : null; const od = isObj(doc.overdue) ? doc.overdue : null; const fo = isObj(doc.fanout) ? doc.fanout : null;
  if (!rd || !od || !fo) throw new Error('prescription-mail: request_duty · overdue · fanout are required');
  return {
    requestDuty: { senders: strList(rd.senders, 'request_duty.senders').map(up), kinds: strList(rd.kinds, 'request_duty.kinds').map(s => s.trim().toLowerCase()),
      defaultDeadlineMin: posNum(rd, 'default_deadline_min', 'request_duty') },
    overdue: { watchSenders: strList(od.watch_senders, 'overdue.watch_senders').map(up), notify: up(text(od, 'notify', 'overdue')),
      lookbackH: posNum(od, 'lookback_h', 'overdue'), rowsPerTickMax: posNum(od, 'rows_per_tick_max', 'overdue'),
      ...(od.assign_fold_window_min !== undefined ? { assignFoldWindowMin: posNum(od, 'assign_fold_window_min', 'overdue') } : {}) },
    fanout: { actors: strList(fo.actors, 'fanout.actors').map(up), ownerRef: text(fo, 'owner_ref', 'fanout'), arrow: text(fo, 'arrow', 'fanout'),
      separators: strList(fo.separators, 'fanout.separators'), defaultDeadlineMin: posNum(fo, 'default_deadline_min', 'fanout') },
  };
}

const cache = new Map<string, { mtimeMs: number; policy: PrescriptionMailPolicy | null }>();
/** The policy in force (re-read when the file changes) · null = absent / malformed (callers then change nothing). */
export function readPrescriptionMailPolicy(file: string = PRESCRIPTION_MAIL_POLICY): PrescriptionMailPolicy | null {
  let mtimeMs: number;
  try { mtimeMs = statSync(file).mtimeMs; } catch { cache.delete(file); return null; }
  const hit = cache.get(file);
  if (hit && hit.mtimeMs === mtimeMs) return hit.policy;
  let policy: PrescriptionMailPolicy | null = null;
  try { policy = parsePrescriptionMailPolicy(parseYaml(readFileSync(file, 'utf8'))); } catch { policy = null; }
  cache.set(file, { mtimeMs, policy });
  return policy;
}

// ── ① the reply duty (post gate) ─────────────────────────────────────────────────────────────────────────────────

export interface RequestDutyInput {
  readonly from: string; readonly to: string;
  /** the gate's canonical class of the kind (post-discipline canonicalPostKind) · null = kindless */
  readonly cls: string | null;
  readonly intent: string | null;
  /** the sender's explicit reply choice (--needs-reply / --no-needs-reply · a stored needsAck) · null = not given */
  readonly explicitNeedsReply: boolean | null;
  readonly deadlineAt: string | null;
  /** the sender named the kind or the intent (post-discipline rule explicit · intent) — an inferred kind (order · kindless · default)
   *  is the gate's guess, not the sender's ask, and gets no duty. Absent = named. */
  readonly named?: boolean;
}
export interface RequestDutyPatch { readonly needsAck: true; readonly intent: 'request' | 'decision'; readonly deadlineAt: string; readonly why: string }

/** Pure: the patch an ask from a prescription sender gets — null when the policy does not apply (another sender · a passive kind ·
 *  a group address · the sender said «no reply needed» · the sender typed another intent). A decision keeps its intent; a coord /
 *  request with no intent becomes a request (never the legacy kind → info mapping). */
export function requestDuty(input: RequestDutyInput, policy: PrescriptionMailPolicy | null, now: Date): RequestDutyPatch | null {
  if (!policy) return null;
  const p = policy.requestDuty;
  if (!p.senders.includes(up(input.from))) return null;
  if (input.to === 'ALL' || input.to.startsWith('group:') || up(input.to) === up(input.from)) return null;
  const cls = (input.cls ?? '').toLowerCase();
  const intent = (input.intent ?? '').toLowerCase();
  if (!p.kinds.includes(cls) && intent !== 'request') return null;
  if (input.explicitNeedsReply === false) return null;
  if (input.named === false) return null;
  // the sender's own intent wins — only an ask stored with no intent (or as request/decision) gets the duty (an explicit --intent info stays info)
  if (intent && intent !== 'request' && intent !== 'decision') return null;
  const deadlineAt = input.deadlineAt && Number.isFinite(Date.parse(input.deadlineAt)) ? input.deadlineAt : new Date(now.getTime() + p.defaultDeadlineMin * 60_000).toISOString();
  return { needsAck: true, intent: intent === 'decision' ? 'decision' : 'request', deadlineAt,
    why: `prescription-mail request_duty: ${up(input.from)} ${cls || intent || 'ask'} → 답할 의무 ⊕ 기한${input.deadlineAt ? '' : ` ${p.defaultDeadlineMin}분(기본)`}` };
}

// ── ② «미회신» rows (COS tick) ───────────────────────────────────────────────────────────────────────────────────

export interface OverdueAsk { readonly id: number; readonly from: string; readonly to: string; readonly deadlineAt: string; readonly createdAt: string; readonly body: string; readonly kind?: string; readonly refs?: readonly string[]; readonly ackFailed?: boolean }
export interface UnansweredReassignment {
  readonly from: string;
  readonly to: string;
  readonly via: 'self' | 'deputy' | 'up' | 'succession' | 'proxy';
  readonly path: readonly string[];
  readonly why: string | null;
  readonly proxy?: true;
}
export interface UnansweredRow {
  readonly to: string;
  readonly key: string;
  readonly refs: string[];
  readonly body: string;
  readonly ids?: readonly number[];
  readonly foldedHands?: readonly string[];
  readonly reassigned?: UnansweredReassignment;
}
export interface UnansweredOwnerBodyResolver {
  verdict(address: string): 'acting' | 'observe-only' | 'silent' | 'no-body';
  ackFailed?(ask: OverdueAsk): boolean;
  resolveAlternate(address: string, exclude: readonly string[]): {
    readonly resolved_body: string;
    readonly via: 'self' | 'deputy' | 'up' | 'succession' | 'proxy';
    readonly path: readonly string[];
    readonly why: string | null;
    readonly proxy?: true;
  };
}

const flat = (s: string, n: number): string => { const f = s.replace(/\s+/gu, ' ').trim(); return f.length <= n ? f : `${f.slice(0, n - 1)}…`; };
const isSeatAssignAsk = (a: OverdueAsk): boolean => a.kind === 'assign' && a.body.startsWith('[SEAT-ASSIGN]');
const cellRefOf = (refs?: readonly string[]): string | undefined => refs?.find(r => r.startsWith('cell:'))?.slice(5);
const defaultAckFailed = (a: OverdueAsk): boolean => Boolean(
  a.ackFailed
  || /^HAND-CC/iu.test(up(a.to))
  || a.refs?.some(r => r.startsWith('ack-failed') || r.startsWith('readback:bounce')),
);

/** Pure: overdue asks → one «미회신» row each (idempotent key per ask) for `overdue.notify`, capped per tick.
 *  SEAT-ASSIGN-ALERTS-TO-ASSIGNER: SEAT-ASSIGN asks route to their real assigner (`a.from`) and fold per assigner ⊕ per (assigner, hand) within `assignFoldWindowMin`.
 *  COS-NOREPLY-ECHO-TO-SENDER: when `resolver` is supplied and the recipient is unavailable (`observe-only` · `silent` · `no-body`) or ack failed (`HAND-CC`),
 *  reassign to an alternate acting owner (excluding sender and actor) rather than echoing the alert back to the sender (`OP`). */
export function unansweredRows(asks: readonly OverdueAsk[], policy: PrescriptionMailPolicy, actor: string, now: Date, handFoldedAt?: ReadonlyMap<string, number>, resolver?: UnansweredOwnerBodyResolver): UnansweredRow[] {
  const assignAsks = asks.filter(isSeatAssignAsk);
  const otherAsks = asks.filter(a => !isSeatAssignAsk(a));
  const out: UnansweredRow[] = [];
  const foldMin = policy.overdue.assignFoldWindowMin ?? policy.requestDuty.defaultDeadlineMin;
  const foldMs = foldMin * 60_000;

  const byAssigner = new Map<string, OverdueAsk[]>();
  for (const a of assignAsks) {
    const assigner = up(a.from);
    (byAssigner.get(assigner) ?? byAssigner.set(assigner, []).get(assigner)!).push(a);
  }
  for (const [assigner, group] of byAssigner) {
    const active: OverdueAsk[] = [];
    for (const a of group) {
      const last = handFoldedAt?.get(`${assigner}:${up(a.to)}`);
      if (last === undefined || now.getTime() - last >= foldMs) active.push(a);
    }
    if (!active.length) continue;
    const ids = active.map(a => a.id);
    const hands = [...new Set(active.map(a => up(a.to)))];
    const cells = [...new Set(active.map(a => cellRefOf(a.refs)).filter((c): c is string => !!c))];
    const parts = active.map(a => {
      const lateMin = Math.max(0, Math.round((now.getTime() - Date.parse(a.deadlineAt)) / 60_000));
      const cell = cellRefOf(a.refs);
      return `#${a.id} ${cell ? `${cell}→` : ''}${up(a.to)}(+${lateMin}분)`;
    });
    out.push({
      to: assigner,
      key: `cos:unanswered:assign:${assigner}:${[...ids].sort((a, b) => a - b).join(',')}`,
      refs: [UNANSWERED_REF, 'cos:unanswered:assign', ...ids.map(id => `msg:${id}`), ...hands.map(h => `owner:${h}`), ...cells.map(c => `cell:${c}`)],
      body: `[${up(actor)} · 미회신] 배정 ${active.length}건 미회신(기한 지남) → ${assigner} · ${parts.join(' · ')} · 원문: eln msg list --thread ${active[0]!.id}`,
      ids,
      foldedHands: hands.map(h => `${assigner}:${h}`),
    });
  }

  for (const a of otherAsks) {
    const lateMin = Math.max(0, Math.round((now.getTime() - Date.parse(a.deadlineAt)) / 60_000));
    if (resolver) {
      const verdict = resolver.verdict(a.to);
      const ackFail = resolver.ackFailed ? resolver.ackFailed(a) : defaultAckFailed(a);
      if (verdict !== 'acting' || ackFail) {
        const alt = resolver.resolveAlternate(a.to, [a.from, actor, a.to, 'CROWN']);
        const target = alt.resolved_body;
        if (up(target) !== up(a.from)) {
          const reason = ackFail ? 'ack-failed' : verdict;
          out.push({
            to: target,
            key: `cos:unanswered:reassign:${a.id}:${target}`,
            refs: [
              UNANSWERED_REF,
              'cos:unanswered:reassign',
              `msg:${a.id}`,
              `owner:${up(a.to)}`,
              `resolved:${target}`,
              ...(alt.proxy ? ['owner-body:proxy'] : []),
            ],
            ids: [a.id],
            reassigned: {
              from: up(a.to),
              to: target,
              via: alt.via,
              path: alt.path,
              why: alt.why,
              ...(alt.proxy ? { proxy: true as const } : {}),
            },
            body: `[${up(actor)} · 미회신 재배정] #${a.id} ${up(a.from)} → ${up(a.to)} (${reason}) · 대체 주인 ${target} (${alt.via}) · 기한 ${a.deadlineAt.slice(11, 16)}Z 지남(${lateMin}분) — ${flat(a.body, 140)} · 원문: eln msg list --thread ${a.id}`,
          });
          continue;
        }
      }
    }
    out.push({ to: policy.overdue.notify, key: `cos:unanswered:${a.id}`, refs: [UNANSWERED_REF, `msg:${a.id}`, `owner:${up(a.to)}`], ids: [a.id],
      body: `[${up(actor)} · 미회신] #${a.id} ${up(a.from)} → ${up(a.to)} · 기한 ${a.deadlineAt.slice(11, 16)}Z 지남(${lateMin}분) · 답 0 · 완료 영수 0 — ${flat(a.body, 160)} · 원문: eln msg list --thread ${a.id}` });
  }
  return out.slice(0, policy.overdue.rowsPerTickMax);
}

/** Pure: ids waiting for their per-(assigner, hand) fold window to expire. */
export function suppressedAssignIds(asks: readonly OverdueAsk[], policy: PrescriptionMailPolicy, now: Date, handFoldedAt?: ReadonlyMap<string, number>): number[] {
  if (!handFoldedAt?.size) return [];
  const foldMs = (policy.overdue.assignFoldWindowMin ?? policy.requestDuty.defaultDeadlineMin) * 60_000;
  const out: number[] = [];
  for (const a of asks) {
    if (!isSeatAssignAsk(a)) continue;
    const last = handFoldedAt.get(`${up(a.from)}:${up(a.to)}`);
    if (last !== undefined && now.getTime() - last < foldMs) out.push(a.id);
  }
  return out;
}

/** The live query: asks from `watch_senders` with a reply duty whose DEADLINE passed inside the lookback (a long deadline is kept
 *  however old the ask — the window is on the deadline, never on created_at), with no reply from
 *  the recipient to the sender. Accepted, rejected, and done receipts do not substitute for a linked reply.
 *  COORD-INBOX-REPLY (12-19 live: 12h of OP asks · strict-recipient replies 0 · 251 replies carried `forwarded-from:OP`): the COS
 *  door (msg-store throughCosDoor) reroutes a reply addressed to the door seat into the steward's box with `forwarded-from:<seat>` —
 *  that linked reply IS the answer to the sender, so it counts (every «미회신» row for TC · TRAIN-MANAGER · DSP … was this).
 *  `exclude` = ids already noted (state). Read-only. */
export function overdueAsks(db: { query(sql: string): { all(...a: unknown[]): unknown[]; get(...a: unknown[]): unknown } }, policy: PrescriptionMailPolicy, now: Date, exclude: ReadonlySet<number> = new Set()): OverdueAsk[] {
  const senders = policy.overdue.watchSenders;
  const senderFilter = senders.length ? `(m.sender IN (${senders.map(() => '?').join(',')}) OR (m.kind = 'assign' AND m.body LIKE '[SEAT-ASSIGN]%'))` : `(m.kind = 'assign' AND m.body LIKE '[SEAT-ASSIGN]%')`;
  const rows = db.query(`SELECT m.id AS id, m.sender AS sender, m.recipient AS recipient, m.deadline_at AS deadline_at, m.created_at AS created_at, m.body AS body, m.kind AS kind, m.refs_json AS refs_json,
    EXISTS (SELECT 1 FROM msg_receipts r2 WHERE r2.message_id = m.id AND r2.state IN ('rejected', 'expired')) AS ack_failed
    FROM msg_messages m WHERE ${senderFilter} AND (m.needs_ack = 1 OR m.kind = 'request' OR m.intent = 'request') AND m.deadline_at IS NOT NULL
      AND m.deadline_at < ? AND m.deadline_at >= ? AND m.recipient <> m.sender
      AND NOT EXISTS (SELECT 1 FROM msg_messages r WHERE r.reply_to = m.id AND r.sender = m.recipient
        AND (r.recipient = m.sender OR instr(COALESCE(r.refs_json, ''), '"forwarded-from:' || m.sender || '"') > 0))
    ORDER BY m.id ASC LIMIT ?`)
    .all(...senders, now.toISOString(), new Date(now.getTime() - policy.overdue.lookbackH * 3_600_000).toISOString(), policy.overdue.rowsPerTickMax + exclude.size) as Array<{ id: number; sender: string; recipient: string; deadline_at: string; created_at: string; body: string; kind: string; refs_json: string | null; ack_failed?: number }>;
  const parseRefs = (raw: string | null): string[] => { try { const v = JSON.parse(raw ?? '[]'); return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []; } catch { return []; } };
  return rows.filter(r => !exclude.has(r.id)).map(r => ({ id: r.id, from: r.sender, to: r.recipient, deadlineAt: r.deadline_at, createdAt: r.created_at, body: r.body, kind: r.kind, refs: parseRefs(r.refs_json), ...(r.ack_failed ? { ackFailed: true } : {}) }));
}

// ── ③ fan-out (COS door) ─────────────────────────────────────────────────────────────────────────────────────────

/** Pure: the owners a mail addresses — refs `owner:<ADDR>` first, else the first line's «→ A·B·C:» header when every name is a known
 *  address. The actor itself and the sender are never owners. [] = not a multi-owner ask (the voice answers as before). */
export function fanoutOwners(m: { readonly from: string; readonly body: string; readonly refs: readonly string[] }, known: ReadonlySet<string>, policy: PrescriptionMailPolicy, actor: string): string[] {
  const f = policy.fanout;
  const skip = new Set([up(actor), up(m.from)]);
  const clean = (xs: readonly string[]): string[] => [...new Set(xs.map(up).filter(x => x && !skip.has(x)))];
  const byRef = clean(m.refs.filter(r => r.startsWith(f.ownerRef)).map(r => r.slice(f.ownerRef.length)));
  // one unknown owner = not an addressing we can honour whole — no partial fan-out (the voice answers as before)
  if (byRef.length) return byRef.every(x => known.has(x)) ? byRef : [];
  const first = m.body.split('\n', 1)[0] ?? '';
  const at = first.indexOf(f.arrow);
  if (at < 0) return [];
  const rest = first.slice(at + f.arrow.length);
  const end = rest.search(/[:：]/u);
  if (end < 0) return [];
  let names = [rest.slice(0, end)];
  for (const sep of f.separators) names = names.flatMap(n => n.split(sep));
  const toks = names.map(n => n.trim()).filter(Boolean);
  if (!toks.length || !toks.every(t => known.has(up(t)))) return [];
  return clean(toks);
}

export interface FanoutRow { readonly to: string; readonly from: string; readonly key: string; readonly refs: string[]; readonly body: string; readonly deadlineAt: string }
/** Pure: one row per owner — from the ORIGINAL sender (the owner's answer goes back to the one who asked · its reply duty and the
 *  «미회신» watch follow) · refs fanout-by:<actor> ⊕ msg:<orig> · the original's deadline, else the policy's. */
export function fanoutRows(m: { readonly id: number; readonly from: string; readonly body: string; readonly deadlineAt?: string | null }, owners: readonly string[], policy: PrescriptionMailPolicy, actor: string, now: Date): FanoutRow[] {
  const deadlineAt = m.deadlineAt && Number.isFinite(Date.parse(m.deadlineAt)) ? m.deadlineAt : new Date(now.getTime() + policy.fanout.defaultDeadlineMin * 60_000).toISOString();
  return owners.map(o => ({ to: o, from: up(m.from), key: `cos:fanout:${m.id}:${o}`, refs: [`${FANOUT_BY_REF}${up(actor)}`, `msg:${m.id}`], deadlineAt,
    body: `[${up(actor)} · 펼침 · 원문 #${m.id} · 주인 ${owners.join('·')}] ${m.body}` }));
}

/** The store the door writes through (MsgStore subset). */
export interface FanoutStore {
  appendWithProvenance(row: MessageEnvelope, key: string): { id: number };
}
/** The fan-out door: owners → one row each (idempotent per (mail, owner) — a retry reuses the rows already written) → the reply text
 *  for the original · null = not a multi-owner ask (or the policy names another actor) · any failed row = `retry: true` (no reply ·
 *  the original stays pending for the next tick · never answered with a prescription missing in an owner's box). */
export function fanoutDoor(store: FanoutStore, actor: string, m: { readonly id: number; readonly from: string; readonly body: string; readonly refs: readonly string[]; readonly deadlineAt?: string | null },
  known: ReadonlySet<string>, policy: PrescriptionMailPolicy | null, now: Date): { reply: string; refs: string[]; rows: Array<{ to: string; id: number | null }>; retry?: true } | null {
  if (!policy || !policy.fanout.actors.includes(up(actor))) return null;
  const owners = fanoutOwners(m, known, policy, actor);
  if (!owners.length) return null;
  const rows: Array<{ to: string; id: number | null }> = [];
  for (const r of fanoutRows(m, owners, policy, actor, now)) {
    try {
      const out = store.appendWithProvenance({ from: r.from, to: r.to, kind: 'request', intent: 'request', needsAck: true, refs: r.refs, body: r.body, deadlineAt: r.deadlineAt }, r.key);
      rows.push({ to: r.to, id: out.id });
    } catch { rows.push({ to: r.to, id: null }); }
  }
  const ok = rows.filter(r => r.id !== null);
  if (ok.length < rows.length) return { reply: `[${up(actor)} · 펼침 실패 — 다음 틱 재시도] ${rows.filter(r => r.id === null).map(r => r.to).join('·')}`, refs: [], rows, retry: true };
  const reply = `[${up(actor)} · 펼침] 주인 ${owners.length}곳 우편함에 행 — ${rows.map(r => (r.id === null ? `${r.to} 실패` : `${r.to} #${r.id}`)).join(' · ')} · 기한 ${fanoutRows(m, owners.slice(0, 1), policy, actor, now)[0]!.deadlineAt.slice(11, 16)}Z · 답은 각 주인이 ${up(m.from)} 에게`;
  return { reply, refs: ok.map(r => `msg:${r.id}`), rows };
}

/** The known addresses (liaison-map actors) — the header's every name must be one. Empty on an unreadable map (no fan-out). */
export function liveKnownAddresses(): Set<string> {
  try {
    const { loadLiaisonMap } = require('../liaison/index.js') as typeof import('../liaison/index.js');
    const map = loadLiaisonMap();
    return new Set(map ? [...map.actors.keys()].map(up) : []);
  } catch { return new Set(); }
}

/** Build an unanswered-alert owner-body resolver from `OwnerBodyFacts` + `OwnerBodyPolicy`.
 *  Pool hands (`HAND-*`) without an explicit liaison-map parent walk up to `DSP`. */
export function ownerBodyResolverFrom(
  facts: import('../owner-body/index.js').OwnerBodyFacts,
  ownerBodyPolicy: Pick<import('../owner-body/index.js').OwnerBodyPolicy, 'seatsWithoutBody' | 'proxy'>,
  ackFailed: (ask: OverdueAsk) => boolean = defaultAckFailed,
): UnansweredOwnerBodyResolver {
  const ob = require('../owner-body/index.js') as typeof import('../owner-body/index.js');
  const wrapped: import('../owner-body/index.js').OwnerBodyFacts = {
    ...facts,
    up: a => facts.up(a) ?? (/^HAND-/iu.test(up(a)) ? 'DSP' : null),
  };
  return {
    verdict: a => ob.bodyVerdictOf(a, wrapped, ownerBodyPolicy).verdict,
    ackFailed,
    resolveAlternate: (a, exclude) => ob.resolveOwnerBody(a, wrapped, ownerBodyPolicy, { exclude }),
  };
}

/** Live owner-body resolver for `unansweredRows` (returns null if owner-body policy is unavailable). */
export function liveUnansweredOwnerBodyResolver(stateRoot: string, now: Date): UnansweredOwnerBodyResolver | null {
  try {
    const ob = require('../owner-body/index.js') as typeof import('../owner-body/index.js');
    const ownerBodyPolicy = ob.loadOwnerBodyPolicy();
    const facts = ob.liveOwnerBodyFacts(stateRoot, now, ownerBodyPolicy);
    return ownerBodyResolverFrom(facts, ownerBodyPolicy);
  } catch { return null; }
}
