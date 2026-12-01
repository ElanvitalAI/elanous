// GUARDIAN-CAPACITY-DOOR (board 0.4.3 · owner TC · «수호자 = 머신 현황 즉답 · 요구 던지면 증설 — 자원 요청 문의 주인») — the
// deterministic (L1 · LLM 0) door GUARDIAN's own-inbox pass runs before its voice. Pure: every effect is a port.
//
// S: a capacity ask to GUARDIAN («게이트 슬롯 2 늘려») went to the voice (one LLM turn) whose commands are reap · route ·
//    proposeHands · escalate — none of them takes a lease or admits a slot, so the ask ended as an OP card or a «제안» line and
//    RES did it by hand. A status question («머신 현황») cost one LLM turn and had no receipt.
// C: the parts exist — the guardian host lease (resource-ledger requestGuardianHostLease · idempotent by requestId), the gate
//    pool (pool-declared · replaceResourcePool CAS), the RES slot-capacity ceiling (slot-capacity-policy rows), the res-decision
//    receipt row, and the own-inbox pass that replies one line with `근거 msg:<id>` and marks the mail seen.
// Q: can GUARDIAN answer «늘려» and «현황» in the same tick, with a lease, a pool admission and one receipt each — or a refusal
//    with its reason — without an LLM and without a second request doubling the pool?
// A: classify the mail by policy phrasings / structured ref (graphs/policies/guardian-capacity-door.yaml) → status: read the
//    ledger → one row · request: receipt replay (same key = the earlier answer, nothing acted) → sender allowed → step bound →
//    the host with the most headroom (RES ceiling − pool count) → lease → admit → one row. Anything else = null (the voice).
//
// 세 얼굴: 관측 = the reply line (lease id · pool before→after · elapsed vs SLA · `영수 <key>`) ⊕ the res-decision row
//   (source res-tab · actor guardian.capacity-door · ref = the key) ⊕ the lease / pool-declared rows it caused / 판단 근거 = the
//   policy YAML ⊕ the ledger (RES ceiling · pool counts) — never the LLM / 수복과 인계 = a failed admission releases the lease and
//   refuses with the reason (the asker re-asks or RES acts) · a port that throws → null (the voice answers as before).

export interface CapacityDoorPolicy {
  readonly version: string;
  readonly answerSlaMs: number;
  readonly requesters: readonly string[];
  readonly request: { readonly kind: string; readonly poolPurpose: string; readonly maxStep: number; readonly leaseTtlMs: number;
    readonly phrasings: readonly RegExp[]; readonly refPrefix: string; readonly keyRefPrefix: string };
  readonly status: { readonly phrasings: readonly string[]; readonly ref: string };
}

const MINUTE = 60_000; // not-policy: one minute in ms (unit conversion)
const text = (v: unknown, what: string): string => { if (typeof v !== 'string' || !v.trim()) throw new Error(`capacity-door policy: ${what} required`); return v.trim(); };
const posNum = (v: unknown, what: string): number => { if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw new Error(`capacity-door policy: ${what} must be a positive number`); return v; };
const list = (v: unknown, what: string): string[] => { if (!Array.isArray(v) || !v.length) throw new Error(`capacity-door policy: ${what} must be a non-empty list`); return v.map((x, i) => text(x, `${what}[${i}]`)); };
const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

/** Normalise a mail body for whole-body phrasing match: NFC · trim · one space · trailing . ! ~ dropped · lower-case. Pure. */
export function normalizeAsk(body: string): string {
  return body.normalize('NFC').replace(/\s+/gu, ' ').trim().replace(/[.!~。]+$/u, '').trim().toLowerCase();
}

/** A phrasing template («게이트 슬롯 {n} 늘려») → an anchored pattern with one integer group. Pure. */
export function phrasingPattern(template: string): RegExp {
  const parts = normalizeAsk(template).split('{n}');
  if (parts.length !== 2) throw new Error(`capacity-door policy: phrasing needs exactly one {n}: ${template}`);
  return new RegExp(`^${escape(parts[0]!)}(\\d+)${escape(parts[1]!)}$`, 'u');
}

/** Parse graphs/policies/guardian-capacity-door.yaml (already YAML-parsed). Missing values throw — no invented numbers. */
export function parseCapacityDoorPolicy(raw: unknown): CapacityDoorPolicy {
  if (!raw || typeof raw !== 'object') throw new Error('capacity-door policy: not an object');
  const r = raw as Record<string, unknown>;
  const req = (r.request ?? {}) as Record<string, unknown>;
  const st = (r.status ?? {}) as Record<string, unknown>;
  const maxStep = posNum(req.max_step, 'request.max_step');
  if (!Number.isInteger(maxStep)) throw new Error('capacity-door policy: request.max_step must be an integer');
  return {
    version: `guardian-capacity-door@${String(r.version ?? '?')}`,
    answerSlaMs: posNum(r.answer_sla_min, 'answer_sla_min') * MINUTE,
    requesters: list(r.requesters, 'requesters').map(s => s.toUpperCase()),
    request: { kind: text(req.kind, 'request.kind'), poolPurpose: text(req.pool_purpose, 'request.pool_purpose'), maxStep,
      leaseTtlMs: posNum(req.lease_ttl_min, 'request.lease_ttl_min') * MINUTE,
      phrasings: list(req.phrasings, 'request.phrasings').map(phrasingPattern),
      refPrefix: text(req.ref_prefix, 'request.ref_prefix'), keyRefPrefix: text(req.key_ref_prefix, 'request.key_ref_prefix') },
    status: { phrasings: list(st.phrasings, 'status.phrasings').map(normalizeAsk), ref: text(st.ref, 'status.ref') },
  };
}

export type CapacityAsk = { kind: 'status' } | { kind: 'increase'; n: number };

/** What the mail asks — structured ref first, then the whole-body phrasing. null = not this door (the voice answers). Pure. */
export function classifyAsk(body: string, refs: readonly string[], p: CapacityDoorPolicy): CapacityAsk | null {
  for (const ref of refs) {
    if (ref === p.status.ref) return { kind: 'status' };
    if (ref.startsWith(p.request.refPrefix)) { const n = Number(ref.slice(p.request.refPrefix.length)); if (Number.isInteger(n)) return { kind: 'increase', n }; }
  }
  const b = normalizeAsk(body);
  if (!b) return null;
  if (p.status.phrasings.includes(b)) return { kind: 'status' };
  for (const re of p.request.phrasings) { const m = re.exec(b); if (m) return { kind: 'increase', n: Number(m[1]) }; }
  return null;
}

/** One host's gate-slot room: RES ceiling (slot-capacity-policy) and how many slots the pool already counts there. */
export interface HostRoom { readonly host: string; readonly capacity: number; readonly used: number }
export interface LeaseResult { readonly leaseId: string; readonly state: 'active' | 'denied' | 'released' | 'expired'; readonly expiresAt: string; readonly reason?: string }
export type AdmitResult = { readonly ok: true; readonly pool: string; readonly before: number; readonly after: number; readonly replayed: boolean } | { readonly ok: false; readonly reason: string };
/** The receipt row the door writes (one per answer) — the live port maps it to a res-decision row. */
export interface DoorReceipt { readonly key: string; readonly action: string; readonly host: string; readonly decision: 'allow' | 'deny'; readonly rule: string; readonly reply: string }

export interface CapacityDoorPorts {
  /** The earlier receipt for this key (a duplicate / retried ask), or null. */
  findReceipt(key: string): DoorReceipt | null;
  recordReceipt(r: DoorReceipt): void;
  /** Hosts that may take more slots of the policy's kind (RES ceiling rows ⊕ the pool's counts). */
  rooms(): readonly HostRoom[];
  lease(req: { requestId: string; host: string; n: number; requestedBy: string; runId: string; expiresAt: string }): LeaseResult;
  admit(req: { host: string; n: number; leaseId: string }): AdmitResult;
  release(leaseId: string, reason: string): void;
  /** The status lines (ledger ⊕ world) — one answer. */
  status(): readonly string[];
}

export interface CapacityDoorMail { readonly id: number | string; readonly from: string; readonly body: string; readonly at: string; readonly refs?: readonly string[] }
export interface CapacityDoorAnswer {
  readonly ask: CapacityAsk;
  readonly key: string;
  readonly outcome: 'status' | 'granted' | 'refused' | 'replayed';
  readonly reason?: string;
  readonly reply: string;
  readonly refs: readonly string[];
  readonly elapsedMs: number;
  readonly withinSla: boolean;
  readonly lease?: LeaseResult;
  readonly admit?: AdmitResult;
}

const hhmm = (iso: string): string => iso.slice(11, 16);
const secs = (ms: number): string => `${Math.max(0, Math.round(ms / 1000))}초`;

/** The door on one mail. null = not a capacity / status ask (the caller's voice answers). Never throws for a port failure on the
 *  read side (null → the voice); an effect that throws mid-request refuses with the reason. */
export function capacityDoor(mail: CapacityDoorMail, p: CapacityDoorPolicy, ports: CapacityDoorPorts, now: Date): CapacityDoorAnswer | null {
  const refs = mail.refs ?? [];
  const ask = classifyAsk(mail.body, refs, p);
  if (!ask) return null;
  const from = mail.from.trim().toUpperCase();
  const keyRef = refs.find(r => r.startsWith(p.request.keyRefPrefix) && r.length > p.request.keyRefPrefix.length);
  const key = `capacity-door:${keyRef ? `key:${keyRef.slice(p.request.keyRefPrefix.length)}` : `msg:${String(mail.id)}`}`;
  const atMs = Date.parse(mail.at);
  const elapsedMs = Number.isFinite(atMs) ? now.getTime() - atMs : 0;
  const withinSla = elapsedMs <= p.answerSlaMs;
  const sla = `답 ${secs(elapsedMs)} (SLA ${Math.round(p.answerSlaMs / MINUTE)}분${withinSla ? '' : ' 넘김'})`;
  const base = { ask, key, elapsedMs, withinSla };
  const outRefs = (...more: string[]): string[] => [`msg:${String(mail.id)}`, key, ...more];

  let prior: DoorReceipt | null;
  try { prior = ports.findReceipt(key); } catch { return null; }
  if (prior) {
    return { ...base, outcome: 'replayed', reply: `[수호자 · 같은 요청] ${prior.reply} · 이미 처리(${key}) — 다시 하지 않음`, refs: outRefs() };
  }
  const finish = (a: Omit<CapacityDoorAnswer, 'ask' | 'key' | 'elapsedMs' | 'withinSla'>, row: Omit<DoorReceipt, 'key' | 'reply'>): CapacityDoorAnswer => {
    ports.recordReceipt({ ...row, key, rule: `${row.rule}${withinSla ? '' : ' late'}`, reply: a.reply });
    return { ...base, ...a };
  };

  if (ask.kind === 'status') {
    let lines: readonly string[];
    try { lines = ports.status(); } catch { return null; }
    const reply = `[수호자 · 현황] ${lines.join(' · ') || '관측 없음'} · ${sla} · 영수 ${key}`;
    return finish({ outcome: 'status', reply, refs: outRefs() }, { action: 'status', host: 'all', decision: 'allow', rule: 'capacity-door:status' });
  }

  const what = `게이트 슬롯 +${ask.n}`;
  const refuse = (reason: string, why: string, host = 'none', extra: Partial<CapacityDoorAnswer> = {}): CapacityDoorAnswer =>
    finish({ outcome: 'refused', reason, reply: `[수호자 · 증설 거절] ${what} — ${why} · ${sla} · 영수 ${key}`, refs: outRefs(), ...extra },
      { action: `${p.request.kind}+${ask.n}`, host, decision: 'deny', rule: `capacity-door:refused:${reason}` });

  if (!p.requesters.includes(from)) return refuse('not-authorised', `${from} 는 증설 요청 권한 없음(정책 요청자 ${p.requesters.join('·')}) · 현황은 누구나`);
  if (!Number.isInteger(ask.n) || ask.n < 1 || ask.n > p.request.maxStep) return refuse('over-step', `한 번에 1~${p.request.maxStep} 슬롯(정책 max_step)`);

  let rooms: readonly HostRoom[];
  try { rooms = ports.rooms(); } catch (e) { return refuse('ledger-unavailable', `자원 원장을 못 읽음 (${e instanceof Error ? e.message : String(e)})`); }
  const ranked = [...rooms].map(r => ({ ...r, free: r.capacity - r.used })).sort((a, b) => b.free - a.free || a.host.localeCompare(b.host));
  const pick = ranked.find(r => r.free >= ask.n);
  if (!pick) {
    const best = ranked[0];
    return refuse('no-capacity', best ? `여유 부족 — 최대 ${best.host} ${Math.max(0, best.free)}칸(${best.used}/${best.capacity}) · RES 상한을 올려야 함` : 'RES 상한(slot-capacity-policy)이 있는 게이트 호스트 없음');
  }

  const expiresAt = new Date((Number.isFinite(atMs) ? atMs : now.getTime()) + p.request.leaseTtlMs).toISOString();
  let lease: LeaseResult;
  try { lease = ports.lease({ requestId: key.replace(/[^A-Za-z0-9._-]/gu, '-'), host: pick.host, n: ask.n, requestedBy: from, runId: `msg:${String(mail.id)}`, expiresAt }); }
  catch (e) { return refuse('lease-failed', `임대 실패 (${e instanceof Error ? e.message : String(e)})`, pick.host); }
  if (lease.state !== 'active') return refuse(`lease-${lease.state}`, `임대 ${lease.state}${lease.reason ? `: ${lease.reason}` : ''}`, pick.host, { lease });

  let admit: AdmitResult;
  try { admit = ports.admit({ host: pick.host, n: ask.n, leaseId: lease.leaseId }); }
  catch (e) { admit = { ok: false, reason: e instanceof Error ? e.message : String(e) }; }
  if (!admit.ok) {
    try { ports.release(lease.leaseId, `capacity-door admission failed: ${admit.reason}`); } catch { /* the lease TTL ends it */ }
    return refuse('admission-failed', `풀 편입 실패 (${admit.reason}) · 임대 ${lease.leaseId} 반납`, pick.host, { lease, admit });
  }
  const reply = `[수호자 · 증설] ${what} → ${pick.host} (${admit.before}→${admit.after}) · 임대 ${lease.leaseId} (~${hhmm(lease.expiresAt)}Z) · 풀 편입 ${admit.pool} · ${sla} · 영수 ${key}`;
  return finish({ outcome: 'granted', reply, refs: outRefs(`lease:${lease.leaseId}`, `pool:${admit.pool}`), lease, admit },
    { action: `${p.request.kind}+${ask.n}`, host: pick.host, decision: 'allow', rule: `capacity-door:granted lease=${lease.leaseId} pool=${admit.pool} ${admit.before}->${admit.after}` });
}
