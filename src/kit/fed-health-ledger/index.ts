// FED-HEALTH-JOINT-LEDGER (0.4.13 P0 · 대표 12-13 08:2x «OP 와 수호자가 연방 전체 헬스를 책임져야 · 공문·리포트를 Claude OP 도 알게»):
// the one ledger OP and GUARDIAN write together (<state>/elan/organs/fed-health-sweep/joint.jsonl — the GUARDIAN-captained
// fed-health-sweep organ's directory, reused). Health incidents (graphs/policies/fed-health-ledger.yaml classes) land here as
// observe rows and their OP mail is never folded by the COS door (cos-door.yaml health_exempt); GUARDIAN prescribes every
// unprescribed observe row on its sweep; GUARDIAN↔OP 공문 (report · request · prescribe) go through `eln fed health post`.
// Schema shared with FED-HEALTH-HOURLY-HEAL: seat-state/OP/fed-health/SCHEMA.md. No shadow mode.
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { withFileLockSync } from '../../storage/file-lock.js';

export const FED_HEALTH_POLICY_FILE = resolve(import.meta.dir, '../../../graphs/policies/fed-health-ledger.yaml');
/** The ref every OP line from this ledger carries — the COS door passes it (never folded). */
export const FED_HEALTH_REF = 'fed-health:';

export const FED_HEALTH_KINDS = ['observe', 'diagnose', 'prescribe', 'verify', 'escalate', 'report', 'request'] as const;
export type FedHealthKind = (typeof FED_HEALTH_KINDS)[number];
export type FedHealthSeverity = 'P0' | 'P1' | 'P2';

export interface FedHealthClass {
  readonly id: string;
  readonly match: readonly string[];
  readonly severity: FedHealthSeverity;
  readonly owner: string;
  readonly action: string;
  readonly dueMin: number;
}

export interface FedHealthPolicy {
  readonly ledger: string;
  readonly dedupeMs: number;
  readonly mailKinds: ReadonlySet<FedHealthKind>;
  readonly prescribeAfterMs: number;
  readonly prescribeLookbackMs: number;
  readonly telegram: { readonly severities: ReadonlySet<FedHealthSeverity>; readonly kinds: ReadonlySet<FedHealthKind>; readonly foldMs: number; readonly top: number; readonly sentIdsMax: number };
  readonly classes: readonly FedHealthClass[];
}

export interface FedHealthRow {
  readonly v: 1;
  readonly id: string;
  readonly at: string;
  readonly kind: FedHealthKind;
  readonly from: string;
  readonly to?: string;
  readonly class: string;
  readonly subject: string;
  readonly severity: FedHealthSeverity;
  readonly owner?: string;
  readonly due?: string;
  readonly metric?: { readonly name: string; readonly value: number | null; readonly target?: number | null; readonly unit?: string };
  readonly parent?: string;
  readonly verdict?: 'pass' | 'fail' | 'pending';
  readonly body: string;
  readonly refs?: readonly string[];
}

const SEVERITIES = new Set<FedHealthSeverity>(['P0', 'P1', 'P2']);
const isKind = (v: unknown): v is FedHealthKind => typeof v === 'string' && (FED_HEALTH_KINDS as readonly string[]).includes(v);
const num = (v: unknown, lo: number, hi: number, name: string): number => {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`fed-health-ledger: invalid ${name}`);
  return Math.max(lo, Math.min(hi, v));
};
const SEAT = /^[A-Z][A-Z0-9_-]{0,63}$/u;

/** Parse the table · throws on a refused table (callers fail-soft). Pure. */
export function fedHealthPolicyFrom(raw: unknown): FedHealthPolicy {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  if (o.version !== 1 || typeof o.ledger !== 'string' || !o.ledger.endsWith('.jsonl') || o.ledger.includes('..')) throw new Error('fed-health-ledger: bad version/ledger');
  const kinds = (v: unknown): FedHealthKind[] => (Array.isArray(v) ? v.filter(isKind) : []);
  const tg = o.telegram && typeof o.telegram === 'object' ? o.telegram as Record<string, unknown> : {};
  const classes = (Array.isArray(o.classes) ? o.classes : []).map((c, i): FedHealthClass => {
    const r = c && typeof c === 'object' ? c as Record<string, unknown> : {};
    const match = Array.isArray(r.match) ? r.match.filter((m): m is string => typeof m === 'string' && m.trim() !== '') : [];
    const owner = typeof r.owner === 'string' ? r.owner.trim().toUpperCase() : '';
    if (typeof r.id !== 'string' || !/^[a-z][a-z0-9-]{0,62}$/u.test(r.id) || !match.length || !SEVERITIES.has(r.severity as FedHealthSeverity) || !SEAT.test(owner) || typeof r.action !== 'string') {
      throw new Error(`fed-health-ledger: bad class #${i}`);
    }
    return { id: r.id, match, severity: r.severity as FedHealthSeverity, owner, action: r.action, dueMin: num(r.due_min, 1, 24 * 60, `${r.id}.due_min`) };
  });
  if (!classes.length) throw new Error('fed-health-ledger: no classes');
  return {
    ledger: o.ledger,
    dedupeMs: num(o.dedupe_min, 0, 24 * 60, 'dedupe_min') * 60_000,
    mailKinds: new Set(kinds(o.mail_kinds)),
    prescribeAfterMs: num(o.prescribe_after_min, 0, 24 * 60, 'prescribe_after_min') * 60_000,
    prescribeLookbackMs: num(o.prescribe_lookback_h, 1, 24 * 7, 'prescribe_lookback_h') * 3_600_000,
    telegram: {
      severities: new Set((Array.isArray(tg.severities) ? tg.severities : []).filter((s): s is FedHealthSeverity => SEVERITIES.has(s as FedHealthSeverity))),
      kinds: new Set(kinds(tg.kinds)),
      foldMs: num(tg.fold_min, 1, 24 * 60, 'telegram.fold_min') * 60_000,
      top: Math.floor(num(tg.top, 1, 20, 'telegram.top')),
      // how many sent row ids the fold state keeps (no time filter → the sent set is the whole memory) · absent = the table floor
      sentIdsMax: Math.floor(num(tg.sent_ids_max ?? 500, 500, 1_000_000, 'telegram.sent_ids_max')),
    },
    classes,
  };
}

let cache: { key: string; policy: FedHealthPolicy | null } | null = null;
/** The shipped table (cached by mtime) · null = none / refused. Never throws. */
export function readFedHealthPolicy(file = FED_HEALTH_POLICY_FILE): FedHealthPolicy | null {
  try {
    const key = `${file}@${statSync(file).mtimeMs}`;
    if (cache?.key === key) return cache.policy;
    let policy: FedHealthPolicy | null = null;
    try { policy = fedHealthPolicyFrom(parseYaml(readFileSync(file, 'utf8'))); } catch { policy = null; }
    cache = { key, policy };
    return policy;
  } catch { return null; }
}

/** The health class of an incident key / subject / ref (`incident:` prefix tolerated) · null = not a health event. Pure. */
export function classifyFedHealth(policy: FedHealthPolicy, key: string): FedHealthClass | null {
  if (key.startsWith(FED_HEALTH_REF)) {
    const id = key.slice(FED_HEALTH_REF.length).split(':')[0];
    return policy.classes.find(c => c.id === id) ?? null;
  }
  const k = key.startsWith('incident:') ? key.slice('incident:'.length) : key;
  return policy.classes.find(c => c.match.some(m => k.startsWith(m))) ?? null;
}

/** COS door exemption: does any ref of this post name a health event? Pure. */
export function fedHealthExempt(policy: FedHealthPolicy, refs: readonly string[]): FedHealthClass | null {
  for (const r of refs) { const c = classifyFedHealth(policy, r); if (c) return c; }
  return null;
}

/** The COS door's class of a post: a table class, or `other` for a ledger line whose class the table does not name (a GUARDIAN↔OP
 *  공문 with an unmatched subject carries `fed-health:other` — it still goes straight to the Director · review core
 *  unclassified-request-door) · null = not a health post. Pure. */
export function fedHealthDoorClass(policy: FedHealthPolicy, refs: readonly string[]): string | null {
  const c = fedHealthExempt(policy, refs);
  if (c) return c.id;
  const ledger = refs.find(r => r.startsWith(FED_HEALTH_REF) && /^[a-z][a-z0-9-]{0,62}$/u.test(r.slice(FED_HEALTH_REF.length)));
  return ledger ? ledger.slice(FED_HEALTH_REF.length) : null;
}

export const fedHealthLedgerPath = (stateRoot: string, policy: FedHealthPolicy): string => join(stateRoot, policy.ledger);

export function readFedHealthRows(stateRoot: string, policy: FedHealthPolicy): FedHealthRow[] {
  const file = fedHealthLedgerPath(stateRoot, policy);
  if (!existsSync(file)) return [];
  const out: FedHealthRow[] = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { const r = JSON.parse(line) as FedHealthRow; if (r && r.v === 1 && isKind(r.kind)) out.push(r); } catch { /* a torn line is skipped */ }
  }
  return out;
}

export interface FedHealthInput {
  readonly kind: FedHealthKind;
  readonly from: string;
  readonly subject: string;
  readonly body: string;
  readonly at?: Date;
  readonly to?: string;
  readonly class?: string;
  readonly severity?: FedHealthSeverity;
  readonly owner?: string;
  readonly due?: Date;
  readonly metric?: FedHealthRow['metric'];
  readonly parent?: string;
  readonly verdict?: FedHealthRow['verdict'];
  readonly refs?: readonly string[];
  /** a fixed id (idempotent re-post) · default `fh:<kind>:<from>:<subject>:<at minute>` */
  readonly id?: string;
}

/** Build one row (validates · fills class/severity/owner from the table). Pure. */
export function fedHealthRow(policy: FedHealthPolicy, input: FedHealthInput, now: Date): FedHealthRow {
  const at = input.at ?? now;
  const from = input.from.trim().toUpperCase();
  if (!SEAT.test(from)) throw new Error(`fed-health: bad from ${input.from}`);
  if (!isKind(input.kind)) throw new Error(`fed-health: bad kind ${String(input.kind)}`);
  const subject = input.subject.trim().slice(0, 200);
  if (!subject) throw new Error('fed-health: subject required');
  const cls = (input.class ? policy.classes.find(c => c.id === input.class) : null) ?? classifyFedHealth(policy, subject);
  const to = input.to?.trim().toUpperCase();
  if (to !== undefined && !SEAT.test(to)) throw new Error(`fed-health: bad to ${input.to}`);
  if ((input.kind === 'report' || input.kind === 'request') && !to) throw new Error(`fed-health: ${input.kind} needs --to`);
  const due = input.due ?? ((input.kind === 'prescribe' || input.kind === 'escalate') && cls ? new Date(at.getTime() + cls.dueMin * 60_000) : undefined);
  if ((input.kind === 'prescribe' || input.kind === 'escalate') && !due) throw new Error(`fed-health: ${input.kind} needs a due`);
  const severity = input.kind === 'escalate' ? 'P0' : input.severity ?? cls?.severity ?? 'P2';
  const owner = input.owner?.trim().toUpperCase() || cls?.owner;
  const minute = at.toISOString().slice(0, 16);
  return {
    v: 1,
    id: input.id ?? `fh:${input.kind}:${from}:${subject}:${minute}`.slice(0, 300),
    at: at.toISOString(),
    kind: input.kind,
    from,
    ...(to ? { to } : {}),
    class: cls?.id ?? input.class ?? 'other',
    subject,
    severity,
    ...(owner ? { owner } : {}),
    ...(due ? { due: due.toISOString() } : {}),
    ...(input.metric ? { metric: input.metric } : {}),
    ...(input.parent ? { parent: input.parent } : {}),
    ...(input.verdict ? { verdict: input.verdict } : {}),
    body: input.body.replace(/\s+/gu, ' ').trim().slice(0, 400),
    ...(input.refs?.length ? { refs: [...input.refs].slice(0, 20) } : {}),
  };
}

/** The one write door: append (idempotent by id inside dedupe_min) · returns the row and whether it is fresh. */
export function appendFedHealthRow(stateRoot: string, policy: FedHealthPolicy, input: FedHealthInput, now = new Date()): { row: FedHealthRow; fresh: boolean } {
  const row = fedHealthRow(policy, input, now);
  const file = fedHealthLedgerPath(stateRoot, policy);
  const nowMs = now.getTime();
  mkdirSync(dirname(file), { recursive: true });
  return withFileLockSync(`${file}.lock`, () => {
    const dup = readFedHealthRows(stateRoot, policy).find(r => r.id === row.id && nowMs - Date.parse(r.at) < Math.max(policy.dedupeMs, 1));
    if (dup) return { row: dup, fresh: false };
    appendFileSync(file, JSON.stringify(row) + '\n');
    return { row, fresh: true };
  }, { breakDeadHolder: true });
}

/** The OP line refs for a ledger row (the COS door passes `fed-health:<class>`). */
export const fedHealthMailRefs = (row: FedHealthRow): string[] => [`${FED_HEALTH_REF}${row.class}`, row.id.slice(0, 200), ...(row.refs ?? []).slice(0, 4)];

/** One OP line body (Korean · one line). */
export const fedHealthLine = (row: FedHealthRow): string =>
  `[연방 건강 · ${row.severity} · ${row.kind}] ${row.class} · ${row.subject} — ${row.body}${row.owner ? ` · 주인 ${row.owner}` : ''}${row.due ? ` · 기한 ${row.due.slice(11, 16)}Z` : ''} · 원장 ${row.id}`;

/** GUARDIAN's sweep: one prescribe row (owner · action · due · parent) for every observe row without a prescription. Pure plan. */
export function planGuardianPrescriptions(policy: FedHealthPolicy, rows: readonly FedHealthRow[], now: Date): FedHealthInput[] {
  const nowMs = now.getTime();
  const answered = new Set(rows.filter(r => r.kind === 'prescribe' && r.parent).map(r => r.parent!));
  const out: FedHealthInput[] = [];
  for (const r of rows) {
    if (r.kind !== 'observe' || answered.has(r.id)) continue;
    const age = nowMs - Date.parse(r.at);
    if (!(age >= policy.prescribeAfterMs) || age > policy.prescribeLookbackMs) continue;
    const cls = policy.classes.find(c => c.id === r.class);
    if (!cls) continue;
    answered.add(r.id);
    out.push({
      kind: 'prescribe', from: 'GUARDIAN', to: cls.owner, subject: r.subject, class: cls.id, severity: r.severity, owner: cls.owner,
      due: new Date(nowMs + cls.dueMin * 60_000), parent: r.id, body: cls.action, refs: r.refs ?? [], id: `fh:prescribe:GUARDIAN:${r.id}`.slice(0, 300),
    });
  }
  return out;
}

/** Telegram fold (P0 only · fold_min): which rows to send now, given the last send. Pure. */
export function planFedHealthTelegram(policy: FedHealthPolicy, rows: readonly FedHealthRow[], state: { lastSentAt?: string; sentIds?: readonly string[]; sentThroughSeq?: number }, now: Date):
  { send: false; why: string } | { send: true; rows: FedHealthRow[]; text: string; seq: number } {
  const nowMs = now.getTime();
  const last = state.lastSentAt ? Date.parse(state.lastSentAt) : Number.NaN;
  const sent = new Set(state.sentIds ?? []);
  // an unsent P0 stays due until it is sent — no time filter at all (review core telegram-first-send-delay · r2): a late first
  // verify or a send that failed for any time still delivers it; «sent» is the only exclusion (sentIds · telegram.sent_ids_max)
  // sentThroughSeq = the ledger position (append order · the ledger is append-only) read by the last successful send: that send
  // took every due row before it, so those rows are «sent» even when their id was cut by the cap. A row's own `at` is never used —
  // a row appended after the send may carry an equal or older time (review r2 core sent-watermark-not-time · sent-id-cap-no-resend)
  // a ledger shorter than the mark was replaced — the position means nothing then (the sent ids still exclude)
  const through = Number.isInteger(state.sentThroughSeq) && state.sentThroughSeq! > 0 && state.sentThroughSeq! <= rows.length ? state.sentThroughSeq! : 0;
  const due = rows.filter((r, i) => i >= through && policy.telegram.severities.has(r.severity) && policy.telegram.kinds.has(r.kind) && !sent.has(r.id));
  if (!due.length) return { send: false, why: 'no unsent P0' };
  if (Number.isFinite(last) && nowMs - last < policy.telegram.foldMs) return { send: false, why: `folded (${Math.round((nowMs - last) / 60_000)}m < ${policy.telegram.foldMs / 60_000}m)` };
  const byClass = new Map<string, number>();
  for (const r of due) byClass.set(r.class, (byClass.get(r.class) ?? 0) + 1);
  const head = `[연방 건강 P0 · ${due.length}건 · ${policy.telegram.foldMs / 60_000}분 접기] ${[...byClass].map(([c, n]) => `${c} ${n}`).join(' · ')}`;
  const top = due.slice(-policy.telegram.top).reverse().map(r => `- ${r.kind} ${r.subject.slice(0, 80)} · 주인 ${r.owner ?? '?'}`);
  return { send: true, rows: due, text: [head, ...top, '전체: eln fed health tail --since 60m'].join('\n'), seq: rows.length };
}

/** «Since» parser for the CLI: 30m · 2h · 1d. */
export function parseSinceMs(v: string | undefined, fallbackMs: number): number {
  const m = /^(\d+)\s*([mhd])$/u.exec((v ?? '').trim());
  if (!m) return fallbackMs;
  return Number(m[1]) * (m[2] === 'm' ? 60_000 : m[2] === 'h' ? 3_600_000 : 86_400_000);
}
