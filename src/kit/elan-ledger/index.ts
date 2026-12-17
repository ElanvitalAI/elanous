// kit/elan-ledger — ELAN-V2 RX-LEDGER ⊕ KNOB-LEDGER ⊕ KPI-TREE-NO-NULL-MEASURE (내부 문서 `ELAN-V2` §2 · §3 ·
// graphs/policies/elan-ledger.yaml). Owner of the cells = TC (CTO super Elan); slice 1 built by OP as stand-in.
//
// S: 12-09 every Elan grew its own v2-like rows — the OP organ's bottleneck doctor (cos/prescriptions.jsonl · owner/due/verify ·
//    state/history) · the coordinator organs (elan/organs/<id>/prescriptions.jsonl · owner/door/due/verify) · the guardian's
//    host-health transitions (world-host-cognition rows) · stage-slots knob step-ups — four shapes of one concept, none swept on
//    one clock, none with a succession chain, and a knob changed four times with no effect was never frozen.
// C: ELAN-V2 names one prescription row (actor · door · due · verify · succession · status) and one knob row (from → to · clamp ·
//    reason · verify_at · revert_if) — and «unmeasured is not green».
// Q: one row shape, one reader, one sweep — without moving any file a current reader reads?
// A: this kit. Rx rows and knob rows are built (and refused when a field is missing) here · appended under one lock · read by one
//    tolerant reader (the legacy row shapes above fold into the same Rx) · swept on a fake-able clock: verify true → verified ·
//    due passed → the next succession address (same tick) · chain spent → escalated; a knob at verify_at → kept or reverted
//    (revert_if true or unmeasured) · N reverted in a row → frozen ⊕ one escalation Rx to the parent. A KPI tree node whose
//    measure is null (or read null) opens one «unmeasured» Rx per day to its owner instead of passing silently.
//    File locations come from the path policy (family → template), so the existing readers keep their files.
//
// 세 얼굴: 관측 = the jsonl ledgers the path policy names (`readRx` · `readKnobs`) / 판단 근거 = the row's own verify / revert_if
//   predicate on a KPI read ⊕ elan-ledger.yaml / 수복과 인계 = succession (same tick) → OP → DIRECTOR · a frozen knob = a parent Rx ·
//   every step is an appended row (append-only · latest row per id wins).
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { liveOwnerLiveness } from './owner-liveness.js';
import { withFileLockSync } from '../../storage/file-lock.js';

const MIN_MS = 60_000; // not-policy: unit conversion
export const ELAN_LEDGER_POLICY_PATH = resolve(import.meta.dir, '../../../graphs/policies/elan-ledger.yaml');

// ── policy ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface ElanLedgerPolicy {
  readonly paths: { readonly rx: Readonly<Record<string, string>>; readonly knob: string };
  /** noReader (TC-ELAN-ACTS-ON-MAIL): addresses with no body that reads this family's ledger — refused as an actor when a row is
   *  written and skipped in a succession chain (a legacy chain naming one stops before it · absent = none refused). */
  readonly rx: { readonly handoffDueMin: number; readonly successionTail: readonly string[]; readonly noReader?: readonly string[];
    /** RX-VERIFY-MACHINE-PROBE (B2): the probe kinds a `probe:<kind>:<arg>` verify may name (elan-ledger.yaml rx.probes) */
    readonly probes: readonly string[] };
  readonly knob: { readonly freezeAfterNoEffect: number; readonly freezeDoor: string; readonly freezeDueMin: number; readonly freezeTtlMin?: number };
  readonly unmeasured: { readonly door: string; readonly dueMin: number; readonly ownerless: string };
}
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const need = <T>(v: T | undefined | null, f: string): T => { if (v === undefined || v === null || v === '') throw new Error(`elan-ledger.yaml ${f}: required`); return v; };
const num = (v: unknown, f: string): number => { if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`elan-ledger.yaml ${f}: number ≥ 0 required`); return v; };

export function parseElanLedgerPolicy(raw: unknown): ElanLedgerPolicy {
  if (!isObj(raw) || !isObj(raw.paths) || !isObj(raw.paths.rx) || !isObj(raw.rx) || !isObj(raw.knob) || !isObj(raw.unmeasured)) throw new Error('elan-ledger.yaml: paths.rx · rx · knob · unmeasured required');
  const rx = Object.fromEntries(Object.entries(raw.paths.rx).map(([k, v]) => [k, need(typeof v === 'string' ? v : null, `paths.rx.${k}`)]));
  need(rx.default, 'paths.rx.default');
  const tail = Array.isArray(raw.rx.succession_tail) ? raw.rx.succession_tail.map(String) : [];
  if (!tail.length) throw new Error('elan-ledger.yaml rx.succession_tail: at least one address');
  return {
    paths: { rx, knob: need(typeof raw.paths.knob === 'string' ? raw.paths.knob : null, 'paths.knob') },
    rx: { handoffDueMin: num(raw.rx.handoff_due_min, 'rx.handoff_due_min'), successionTail: tail,
      probes: (() => { const v = raw.rx.probes; if (!Array.isArray(v) || !v.length || !v.every(x => typeof x === 'string' && /^[a-z][a-z0-9-]*$/u.test(x))) throw new Error('elan-ledger.yaml rx.probes: a list of probe kinds required'); return v as string[]; })() },
    knob: { freezeAfterNoEffect: Math.max(1, num(raw.knob.freeze_after_no_effect, 'knob.freeze_after_no_effect')), freezeDoor: need(String(raw.knob.freeze_door ?? ''), 'knob.freeze_door'), freezeDueMin: num(raw.knob.freeze_due_min, 'knob.freeze_due_min'), ...(raw.knob.freeze_ttl_min === undefined || raw.knob.freeze_ttl_min === null ? {} : { freezeTtlMin: num(raw.knob.freeze_ttl_min, 'knob.freeze_ttl_min') }) },
    unmeasured: { door: need(String(raw.unmeasured.door ?? ''), 'unmeasured.door'), dueMin: num(raw.unmeasured.due_min, 'unmeasured.due_min'), ownerless: need(String(raw.unmeasured.ownerless ?? ''), 'unmeasured.ownerless') },
  };
}
export const loadElanLedgerPolicy = (path = ELAN_LEDGER_POLICY_PATH): ElanLedgerPolicy => parseElanLedgerPolicy(parseYaml(readFileSync(path, 'utf8')));

const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9-]+/gu, '-').replace(/^-+|-+$/gu, '') || 'unknown';
const fill = (tpl: string, vars: Readonly<Record<string, string>>): string => tpl.replace(/\{(\w+)\}/gu, (_, k: string) => slug(need(vars[k], `path variable {${k}}`)));
/** The Rx file of a family (`organ` · `op` · `guardian` · `kpi-tree` · else `default`) under the state root. */
export const rxPath = (stateRoot: string, family: string, vars: Readonly<Record<string, string>>, p: ElanLedgerPolicy): string =>
  join(stateRoot, fill(p.paths.rx[family] ?? p.paths.rx.default!, vars));
export const knobPath = (stateRoot: string, elan: string, p: ElanLedgerPolicy): string => join(stateRoot, fill(p.paths.knob, { elan }));

// ── predicate on a KPI read ──────────────────────────────────────────────────────────────────────────────────────────────
export type KpiRead = (kpi: string) => number | null;
export interface KpiPredicate { readonly kpi: string; readonly op: '<=' | '<' | '>=' | '>' | '==' | 'measured'; readonly value: number | null }
/** `<kpi> <op> <number>` or `<kpi> measured` (an optional `kpi:` prefix is the doctor's legacy form) · anything else = text only (null). */
export function parsePredicate(text: string | null | undefined): KpiPredicate | null {
  // r1b: a probe is never a KPI predicate (`probe:vibes:x<=5` must not pass as one) — parseProbe owns that prefix
  if (/^probe:/u.test((text ?? '').trim())) return null;
  const t = (text ?? '').trim().replace(/^kpi:/u, '');
  // a KPI id may carry a scope (`organ_stalled:REVIEW-LOOP` · RX-VERIFY-MACHINE-PROBE r1: the doctor's per-organ rows)
  const m = /^([A-Za-z_][\w.:-]*?)\s*(<=|>=|==|<|>)\s*(-?\d+(?:\.\d+)?)$/u.exec(t);
  if (m) return { kpi: m[1]!, op: m[2] as KpiPredicate['op'], value: Number(m[3]) };
  const u = /^([A-Za-z_][\w.:-]*)\s+measured$/u.exec(t);
  return u ? { kpi: u[1]!, op: 'measured', value: null } : null;
}
/** RX-VERIFY-MACHINE-PROBE (B2) — a machine probe: `probe:<kind>:<arg>` (kind ∈ elan-ledger.yaml rx.probes) · null = not a probe. */
export interface MachineProbe { readonly kind: string; readonly arg: string }
export function parseProbe(text: string | null | undefined): MachineProbe | null {
  const m = /^probe:([a-z][a-z0-9-]*):(\S.*)$/u.exec((text ?? '').trim());
  return m ? { kind: m[1]!, arg: m[2]!.trim() } : null;
}
/** A probe reader for the sweep: true / false · null = not measured (stays open · the due clock moves it). */
export type ProbeRead = (probe: MachineProbe) => boolean | null;
/** B2: a verify is a machine check — a KPI predicate or a declared probe kind. Free text is refused when a row is written. */
export function verifyIsMachine(verify: string, p: ElanLedgerPolicy): boolean {
  if (parsePredicate(verify)) return true;
  const pr = parseProbe(verify);
  return !!pr && p.rx.probes.includes(pr.kind);
}

/** true / false on a read · null = the KPI is unmeasured (unknown is never green). */
export function holds(p: KpiPredicate, read: KpiRead): boolean | null {
  const v = read(p.kpi);
  if (p.op === 'measured') return v !== null && Number.isFinite(v);
  if (v === null || !Number.isFinite(v) || p.value === null) return null;
  switch (p.op) { case '<=': return v <= p.value; case '<': return v < p.value; case '>=': return v >= p.value; case '>': return v > p.value; default: return v === p.value; }
}

// ── Rx rows ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
// carded (SUPER-COORDINATOR-COVERS-SUBS · OP 12-18): the super covered the row and could not close it — its first-class card carries it
// now. Closed for the sweep (never handed to COS a second time — one escalation, not two) · the card's outcome is joined to the row
// later (`resolution` · resolveCardedRx) without reopening it.
export type RxStatus = 'open' | 'assigned' | 'handoff' | 'done' | 'verified' | 'failed' | 'escalated' | 'carded';
const OPEN: ReadonlySet<RxStatus> = new Set(['open', 'assigned', 'handoff', 'done']);
export interface RxRow {
  readonly kind: 'rx'; readonly id: string; readonly elan: string; readonly kpi: string; readonly symptom: string;
  /** role address (liaison-map actor) — never a tab or seat name */
  readonly actor: string; readonly door: string; readonly due: string;
  /** `<kpi> <op> <number>` · `<kpi> measured` · or free text (then only the due/succession clock moves it) */
  readonly verify: string;
  /** next actors on a miss, in order — ends at OP / DIRECTOR */
  readonly succession: readonly string[];
  /** how many succession steps were taken */
  readonly step: number;
  readonly status: RxStatus; readonly at: string;
  readonly treg?: TregClass;
  readonly why?: string;
  /** RX-VERIFY-MACHINE-PROBE r1: the row is the writer's own act read back (actor = elan allowed) — the mark stays on the row for audit */
  readonly actReceipt?: true;
}
export type RxInput = Omit<RxRow, 'kind' | 'status' | 'step' | 'at' | 'succession'> & { readonly succession?: readonly string[] };

/** Build one open Rx (refused when a field is missing) · the succession chain gets the policy tail (OP · DIRECTOR) and never names its actor. */
export function rxRow(i: RxInput, now: Date, p: ElanLedgerPolicy, o: { readonly actReceipt?: boolean } = {}): RxRow {
  for (const f of ['id', 'elan', 'kpi', 'symptom', 'actor', 'door', 'verify'] as const) if (!String(i[f] ?? '').trim()) throw new Error(`Rx ${i.id || '?'}: ${f} required`);
  // RX-VERIFY-MACHINE-PROBE (B2 · TC-SUPER-ELAN §3): «verified» is read by a machine, never claimed in prose — text is refused here
  if (!verifyIsMachine(i.verify, p)) throw new Error(`Rx ${i.id}: verify «${i.verify.slice(0, 80)}» is text — use «<kpi> <op> <n>» · «<kpi> measured» · probe:<${p.rx.probes.join('|')}>:<arg>`);
  // V9 on prescriptions: an Elan does not prescribe to itself (a self row is a wish, not a hand-off) — an act receipt (the writer's
  // own reversible act, read back by machine in the same call) is the one exception, and it says so
  if (!o.actReceipt && i.actor.trim().toUpperCase() === i.elan.trim().toUpperCase()) throw new Error(`Rx ${i.id}: actor ${i.actor} = elan ${i.elan} — a prescription names another owner (self_owned_rx)`);
  if (!Number.isFinite(Date.parse(i.due))) throw new Error(`Rx ${i.id}: due must be a time`);
  const noReader = new Set((p.rx.noReader ?? []).map(a => a.toUpperCase()));
  if (noReader.has(i.actor.toUpperCase())) throw new Error(`Rx ${i.id}: actor ${i.actor} reads no ledger of this family (rx.noReader) — name an owner with a door`);
  const chain: string[] = [];
  for (const a of [...(i.succession ?? []), ...p.rx.successionTail]) if (a && a !== i.actor && !chain.includes(a) && !noReader.has(a.toUpperCase())) chain.push(a);
  return { kind: 'rx', id: i.id, elan: i.elan, kpi: i.kpi, symptom: i.symptom, actor: i.actor, door: i.door, due: new Date(i.due).toISOString(), verify: i.verify, succession: chain, step: 0, status: 'open', at: now.toISOString(), ...(o.actReceipt ? { actReceipt: true as const } : {}) };
}

const LEGACY_STATUS: Readonly<Record<string, RxStatus>> = { ongoing: 'assigned', handed: 'handoff', acted: 'verified' };
/** A legacy state word (doctor · COS tracker · cognition result) → the Rx status. */
export const rxStatusOf = (state: string): RxStatus => (LEGACY_STATUS[state] ?? state) as RxStatus;
const s = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
/** One reader for every prescription shape on disk today (v2 rows ⊕ doctor/COS ⊕ organ rows) · null = not a prescription. */
export function normalizeRx(raw: unknown): RxRow | null {
  if (!isObj(raw)) return null;
  const pred = parsePredicate(s(raw.verify));
  const id = s(raw.id) || (raw.unit && raw.since ? `${s(raw.organ)}:${s(raw.unit)}@${s(raw.since)}` : '');
  const actor = s(raw.actor) || s(raw.owner) || s(raw.restorer);
  const due = s(raw.due) || s(raw.due_at) || s(raw.dueAt) || s(raw.deadline);
  if (!id || !actor || !Number.isFinite(Date.parse(due))) return null;
  const st = s(raw.status) || s(raw.state) || 'open';
  const deputy = s(raw.deputy);
  return {
    kind: 'rx', id, elan: s(raw.elan) || s(raw.issued_by) || s(raw.organ) || '?', kpi: s(raw.kpi) || pred?.kpi || s(raw.metric) || '?',
    symptom: s(raw.symptom) || s(raw.cause_key) || s(raw.unit) || s(raw.finding) || '?', actor, door: s(raw.door) || s(raw.action) || '?',
    due: new Date(due).toISOString(), verify: s(raw.verify), succession: Array.isArray(raw.succession) ? raw.succession.map(String) : deputy ? [deputy, 'OP'] : [],
    step: typeof raw.step === 'number' ? raw.step : 0, status: rxStatusOf(st), at: s(raw.at) || new Date(due).toISOString(),
    ...(raw.why ? { why: s(raw.why) } : {}),
    ...(raw.actReceipt === true ? { actReceipt: true as const } : {}),
  };
}

function rows(path: string): unknown[] {
  let text = '';
  try { text = readFileSync(path, 'utf8'); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []; throw e; }
  const out: unknown[] = [];
  for (const line of text.split('\n')) { if (!line.trim()) continue; try { out.push(JSON.parse(line)); } catch { /* torn line */ } }
  return out;
}
/** Latest row per id (append-only ledger) · `raw` = that row as written (a writer's own legacy fields). */
function latestRx(path: string): Map<string, { row: RxRow; raw: Record<string, unknown> }> {
  const latest = new Map<string, { row: RxRow; raw: Record<string, unknown> }>();
  for (const r of rows(path)) { const n = normalizeRx(r); if (n) latest.set(n.id, { row: n, raw: r as Record<string, unknown> }); }
  return latest;
}
export const readRx = (path: string): RxRow[] => [...latestRx(path).values()].map(x => x.row);
const appendLine = (path: string, row: unknown): void => { mkdirSync(dirname(path), { recursive: true }); appendFileSync(path, `${JSON.stringify(row)}\n`); };
/** Append rows under the ledger lock. `extra` keeps a writer's own legacy fields on the same line (its readers keep working). */
export function appendRx(path: string, list: readonly RxRow[], extra: (r: RxRow) => Record<string, unknown> = () => ({})): void {
  if (!list.length) return;
  mkdirSync(dirname(path), { recursive: true });
  withFileLockSync(`${path}.lock`, () => { for (const r of list) appendLine(path, { ...extra(r), ...r }); }, { breakDeadHolder: true });
}
/** Append only the rows whose id is not in the ledger yet (once per id). Returns what was written. */
export function appendRxOnce(path: string, list: readonly RxRow[], extra?: (r: RxRow) => Record<string, unknown>): RxRow[] {
  const have = new Set(readRx(path).map(r => r.id));
  const fresh = list.filter(r => !have.has(r.id));
  appendRx(path, fresh, extra);
  return fresh;
}

export interface RxStep { readonly id: string; readonly from: RxStatus; readonly to: RxStatus; readonly row: RxRow }
/** Pure sweep on one clock: verify true → verified · due passed → next succession address (same tick) · chain spent → escalated. */
export function sweepRx(list: readonly RxRow[], now: Date, read: KpiRead, p: ElanLedgerPolicy, probe?: ProbeRead): RxStep[] {
  const at = now.toISOString(); const out: RxStep[] = [];
  for (const r of list) {
    if (!OPEN.has(r.status)) continue;
    const pred = parsePredicate(r.verify);
    const pr = pred ? null : parseProbe(r.verify);
    // B2: the due-time re-read is the machine's — a probe the sweep can read decides verified/failed like a KPI predicate
    const ok = pred ? holds(pred, read) : pr && probe ? probe(pr) : null;
    if (ok === true) { out.push({ id: r.id, from: r.status, to: 'verified', row: { ...r, status: 'verified', at, why: `verify holds: ${r.verify}` } }); continue; }
    if (now.getTime() <= Date.parse(r.due)) continue;
    // a legacy row written without a chain still climbs the policy tail (OP · DIRECTOR) — never «spent» on an empty chain
    // noReader addresses are skipped in place — the chain and the step index keep their positions (a legacy [DIRECTOR, OP] at step 1
    // still hands to OP), so a skipped address never shifts the next owner
    const noReader = new Set((p.rx.noReader ?? []).map(a => a.toUpperCase()));
    const chain = r.succession.length ? r.succession : p.rx.successionTail.filter(a => a !== r.actor);
    let at_ = r.step; while (at_ < chain.length && noReader.has(chain[at_]!.toUpperCase())) at_ += 1;
    const next = chain[at_];
    const why = `due ${r.due} passed · ${ok === null ? (pred ? `${pred.kpi} unmeasured` : pr ? `probe ${pr.kind} unmeasured` : 'verify is text only') : `verify false: ${r.verify}`} · ${r.actor} missed`;
    out.push(next
      ? { id: r.id, from: r.status, to: 'handoff', row: { ...r, actor: next, succession: chain, step: at_ + 1, status: 'handoff', due: new Date(now.getTime() + p.rx.handoffDueMin * MIN_MS).toISOString(), at, why } }
      : { id: r.id, from: r.status, to: 'escalated', row: { ...r, status: 'escalated', at, why: `${why} · succession spent` } });
  }
  return out;
}
/** Live sweep of one ledger file (read · sweep · append the steps) · each step row keeps its writer's own fields (readers keep working). */
export function sweepRxFile(path: string, now: Date, read: KpiRead, p: ElanLedgerPolicy, probe?: ProbeRead): RxStep[] {
  // #47630 r1b must 3: read ⊕ sweep ⊕ append under ONE ledger lock — a «carded» close (cardRx) and a due hand-off never interleave
  // (neither writes over a transition the other made after its read)
  mkdirSync(dirname(path), { recursive: true });
  return withFileLockSync(`${path}.lock`, () => {
    const latest = latestRx(path);
    const steps = sweepRx([...latest.values()].map(x => x.row), now, read, p, probe);
    for (const x of steps) appendLine(path, { ...(latest.get(x.row.id)?.raw ?? {}), ...x.row });
    return steps;
  }, { breakDeadHolder: true });
}

// ── knob rows ───────────────────────────────────────────────────────────────────────────────────────────────────────────
export type KnobStatus = 'applied' | 'kept' | 'reverted' | 'frozen';
export interface KnobRow {
  readonly kind: 'knob'; readonly id: string; readonly elan: string; readonly knob: string;
  readonly from: number; readonly to: number; readonly clamp: readonly [number, number];
  /** the triage / Rx id that justified the change */
  readonly reason: string; readonly verify_at: string;
  /** `<kpi> <op> <number>` — true at verify_at = no effect → revert (unmeasured counts as no effect) */
  readonly revert_if: string;
  /** Measured KPI target for keeping the change. Older ledger rows predate this field. */
  readonly expected?: string;
  readonly status: KnobStatus; readonly at: string; readonly clamped?: boolean; readonly why?: string;
  /** KNOB-FREEZE-HOST-LOSS: the hosts the change was measured on (a stage lane's open hosts) — a freeze whose hosts left is host loss */
  readonly hosts?: readonly string[];
}
export type KnobInput = Omit<KnobRow, 'kind' | 'status' | 'at' | 'clamped' | 'id' | 'expected'> & { readonly id?: string };
/** Build one applied knob row · the new value is clamped (the one write door clamps) · refused while the knob is frozen. */
/** KNOB-FREEZE-TTL (OP 12-10 21:0x · impl cap frozen at 8 for 17 h with 604 waiting and no unfreeze door): the latest row of a
 *  knob is a freeze younger than `freezeTtlMin` → the knob is frozen. Past the TTL the next change is one re-test (a second
 *  no-effect re-freezes it at once · the last two closed rows are both reverted). No TTL (policy key absent) = frozen until a
 *  later row. Pure. */
export function activeFreeze(ledger: readonly KnobRow[], elan: string, knob: string, now: Date, freezeTtlMin?: number): KnobRow | null {
  let last: KnobRow | undefined; for (const r of ledger) if (r.elan === elan && r.knob === knob && (!last || r.at >= last.at)) last = r;
  if (last?.status !== 'frozen') return null;
  if (typeof freezeTtlMin === 'number' && now.getTime() - Date.parse(last.at) >= freezeTtlMin * MIN_MS) return null;
  return last;
}
export function knobChange(i: KnobInput, ledger: readonly KnobRow[], now: Date, freezeTtlMin?: number): KnobRow {
  const predicate = parsePredicate(i.revert_if);
  if (!i.elan || !i.knob || !i.reason || !predicate || !Number.isFinite(Date.parse(i.verify_at))) throw new Error(`knob ${i.knob || '?'}: elan · knob · reason · revert_if predicate · verify_at required`);
  // A measured value keeps the change exactly when the rollback predicate is false.
  const inverse = { '<': '>=', '<=': '>', '>': '<=', '>=': '<', '==': '!=' };
  const expected = predicate.op === 'measured' ? `revert on any measurement of ${predicate.kpi}`
    : `${predicate.kpi} ${inverse[predicate.op]} ${predicate.value}`;
  const [lo, hi] = i.clamp; if (!(lo <= hi)) throw new Error(`knob ${i.knob}: clamp [${lo}, ${hi}] empty`);
  const frozen = typeof freezeTtlMin === 'number' ? activeFreeze(ledger, i.elan, i.knob, now, freezeTtlMin) : latestKnobs(ledger).find(r => r.elan === i.elan && r.knob === i.knob && r.status === 'frozen');
  if (frozen) throw new Error(`knob ${i.knob} of ${i.elan} is frozen since ${frozen.at} (${frozen.why ?? 'no effect'}) — the parent decides`);
  const to = Math.min(hi, Math.max(lo, i.to));
  return { kind: 'knob', id: i.id ?? `${i.elan}:${i.knob}:${now.toISOString()}`, elan: i.elan, knob: i.knob, from: i.from, to, clamp: [lo, hi], reason: i.reason,
    verify_at: new Date(i.verify_at).toISOString(), revert_if: i.revert_if, expected, status: 'applied', at: now.toISOString(), ...(to !== i.to ? { clamped: true } : {}) };
}
/** KNOB-FREEZE-HOST-LOSS (OP 12-14 14:4x · the door the freeze Rx names — `knob.freeze_door` — had no writer): the parent's decision.
 *  One `kept` row from someone on the succession tail lifts a live freeze (who · why on the row · the value stays the freeze's last
 *  working value) · refused when the knob is not frozen, `by` is not on the tail or `why` is empty. Pure. */
export function knobUnfreeze(ledger: readonly KnobRow[], i: { elan: string; knob: string; by: string; why: string }, now: Date, p: ElanLedgerPolicy): KnobRow {
  const why = i.why.trim(); const by = i.by.trim().toUpperCase();
  if (!why) throw new Error(`knob ${i.knob}: --why is required (the decision and its cause)`);
  const tail = p.rx.successionTail.map(a => a.toUpperCase());
  if (!tail.includes(by)) throw new Error(`knob ${i.knob}: --by ${i.by || '(none)'} — only the parent chain (${tail.join(' › ')}) decides a frozen knob`);
  const frozen = activeFreeze(ledger, i.elan, i.knob, now, p.knob.freezeTtlMin);
  if (!frozen) throw new Error(`knob ${i.knob} of ${i.elan} is not frozen — nothing to decide`);
  const at = now.toISOString();
  return { ...frozen, id: `${i.elan}:${i.knob}:parent-decision:${at}`, to: frozen.from, status: 'kept', at,
    reason: `${p.knob.freezeDoor} · by ${by}`, why: `parent decision (${by}): unfreeze — ${why}` };
}
const latestKnobs = (list: readonly KnobRow[]): KnobRow[] => { const m = new Map<string, KnobRow>(); for (const r of list) m.set(r.id, r); return [...m.values()]; };
export const readKnobs = (path: string): KnobRow[] => rows(path).filter((r): r is KnobRow => isObj(r) && r.kind === 'knob') as KnobRow[];
export const appendKnob = (path: string, list: readonly KnobRow[]): void => {
  if (!list.length) return;
  mkdirSync(dirname(path), { recursive: true });
  withFileLockSync(`${path}.lock`, () => { for (const r of list) appendLine(path, r); }, { breakDeadHolder: true });
};

export interface KnobSweep {
  /** closed rows (kept / reverted) and freeze rows to append */
  readonly rows: KnobRow[];
  /** the values to write back (the elan's own knob door does it) */
  readonly reverts: ReadonlyArray<{ elan: string; knob: string; to: number }>;
  /** one escalation Rx per newly frozen knob (to the parent) */
  readonly escalations: RxRow[];
}
/** Pure: every applied row past verify_at closes kept / reverted · `freezeAfterNoEffect` reverted in a row → frozen ⊕ parent Rx. */
export function sweepKnobs(ledger: readonly KnobRow[], now: Date, read: KpiRead, p: ElanLedgerPolicy, parentOf: (elan: string) => string): KnobSweep {
  const at = now.toISOString(); const out: KnobRow[] = []; const reverts: { elan: string; knob: string; to: number }[] = []; const escalations: RxRow[] = [];
  const latest = latestKnobs(ledger);
  for (const r of latest) {
    if (r.status !== 'applied' || now.getTime() < Date.parse(r.verify_at)) continue;
    const pred = parsePredicate(r.revert_if)!;
    const noEffect = holds(pred, read);
    if (noEffect === false) { out.push({ ...r, status: 'kept', at, why: `revert_if false at verify_at: ${r.revert_if}` }); continue; }
    out.push({ ...r, status: 'reverted', at, why: noEffect === null ? `${pred.kpi} unmeasured at verify_at (unknown is no effect)` : `no effect: ${r.revert_if}` });
    reverts.push({ elan: r.elan, knob: r.knob, to: r.from });
  }
  const all = latestKnobs([...ledger, ...out]);
  for (const key of new Set(out.filter(r => r.status === 'reverted').map(r => `${r.elan}\u0000${r.knob}`))) {
    const [elan, knob] = key.split('\u0000') as [string, string];
    const closed = all.filter(r => r.elan === elan && r.knob === knob && (r.status === 'kept' || r.status === 'reverted')).sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
    const tail = closed.slice(-p.knob.freezeAfterNoEffect);
    if (tail.length < p.knob.freezeAfterNoEffect || tail.some(r => r.status !== 'reverted')) continue;
    const why = `${tail.length} changes with no effect (${tail.map(r => `${r.from}→${r.to}`).join(' · ')}) — a structure problem, not a knob`;
    const last = tail[tail.length - 1]!;
    out.push({ ...last, id: `${elan}:${knob}:frozen:${at}`, status: 'frozen', at, why });
    escalations.push(rxRow({ id: `knob-frozen:${elan}:${knob}:${at}`, elan, kpi: parsePredicate(last.revert_if)!.kpi, symptom: `knob ${knob} frozen: ${why}`,
      actor: parentOf(elan), door: p.knob.freezeDoor, due: new Date(now.getTime() + p.knob.freezeDueMin * MIN_MS).toISOString(), verify: `probe:decision-row:${elan}/${knob}` }, now, p));
  }
  return { rows: out, reverts, escalations };
}

export type TregClass = 'none' | 'destructive' | 'paid' | 'security';
const TREG: ReadonlySet<string> = new Set(['none', 'destructive', 'paid', 'security']);
export interface TriageInput {
  readonly id: string; readonly elan: string; readonly kpi: string; readonly symptom: string;
  readonly actor: string; readonly door: string; readonly due: string; readonly verify: string;
  readonly succession?: readonly string[]; readonly treg?: TregClass;
}
export interface OutcomeInput { readonly rx: string; readonly by: string; readonly outcome: 'done' | 'no-effect' | 'blocked' | 'refused'; readonly why?: string }
export interface LedgerRunResult { readonly prescriptions: RxRow[]; readonly outcomes: RxRow[]; readonly steps: RxStep[] }
/** One triage → one open prescription on the real ledger file. A seat/tab address or a missing field is refused. */
export function triage(stateRoot: string, family: string, vars: Readonly<Record<string, string>>, row: TriageInput, now: Date, p: ElanLedgerPolicy = loadElanLedgerPolicy()): RxRow {
  if (/\b(seat|tab|pane)-/iu.test(row.actor)) throw new Error(`Rx ${row.id}: actor must be a role address`);
  const treg: TregClass = row.treg ?? 'none';
  if (!TREG.has(treg)) throw new Error(`Rx ${row.id}: treg class required`);
  const live = liveOwnerLiveness(stateRoot, now);
  const address = (role: string) => role.trim().replace(/^role:/iu, '').split('/')[0]!.toUpperCase();
  const primary = address(row.actor);
  const deputy = live.deputy(primary);
  const chain = row.succession?.length ? row.succession : [deputy, live.up(primary)].filter((a): a is string => !!a);
  const rx = rxRow({ ...row, succession: chain }, now, p);
  // Check before the first append. Consume skipped positions so a later due sweep cannot go backwards.
  const candidates = [rx.actor, ...rx.succession];
  const step = candidates.findIndex(actor => {
    const key = address(actor);
    return key && key !== address(row.elan) && !/\b(seat|tab|pane)-/iu.test(actor)
      && !p.rx.noReader?.some(a => a.toUpperCase() === key) && live.live(key) !== false;
  });
  const built: RxRow = step < 0
    ? { ...rx, treg, status: 'escalated', why: 'No live prescription actor on the succession chain' }
    : step === 0 ? { ...rx, treg }
    : { ...rx, treg, actor: candidates[step]!, step, status: 'handoff',
        why: `Skipped unavailable actors: ${candidates.slice(0, step).join(', ')}` };
  appendRx(rxPath(stateRoot, family, vars, p), [built]);
  return built;
}
/** The actor's outcome row closes the open prescription (`done` → verified on the next sweep when verify holds). */
export function closeRx(stateRoot: string, family: string, vars: Readonly<Record<string, string>>, outcome: OutcomeInput, now: Date, p: ElanLedgerPolicy = loadElanLedgerPolicy()): RxRow {
  const path = rxPath(stateRoot, family, vars, p);
  const open = readRx(path).find(r => r.id === outcome.rx);
  if (!open) throw new Error(`Rx ${outcome.rx}: no open prescription`);
  const closed: RxRow = { ...open, status: outcome.outcome === 'done' ? 'done' : 'failed', at: now.toISOString(), why: `${outcome.by}: ${outcome.outcome}${outcome.why ? ` · ${outcome.why}` : ''}` };
  appendRx(path, [closed]);
  return closed;
}
/** SUPER-COORDINATOR-COVERS-SUBS: the super's card took the row — «carded» = an OPEN matter the super did everything it could for and
 *  handed to a person / OP by its card: only the sweep's re-hand-off stops (never «resolved» · no resolution until the card's outcome is
 *  joined · resolveCardedRx). #47630 r1b must 3: the read and the transition are ONE critical section under the ledger lock (the sweep
 *  takes the same lock) and compare-and-set on what the caller saw (`seen` actor ⊕ step) — a row the sweep handed to a new owner after
 *  the caller's read is never overwritten by a stale «carded» (null = not carded · the row stays with its new owner). */
export function cardRx(stateRoot: string, family: string, vars: Readonly<Record<string, string>>, c: { readonly rx: string; readonly by: string; readonly card: string; readonly to: string; readonly why: string; readonly seen?: { readonly actor: string; readonly step: number } }, now: Date, p: ElanLedgerPolicy = loadElanLedgerPolicy()): RxRow | null {
  const path = rxPath(stateRoot, family, vars, p);
  mkdirSync(dirname(path), { recursive: true });
  return withFileLockSync(`${path}.lock`, () => {
    const latest = latestRx(path).get(c.rx);
    if (!latest || !OPEN.has(latest.row.status)) return null;
    if (c.seen && (latest.row.actor.toUpperCase() !== c.seen.actor.toUpperCase() || latest.row.step !== c.seen.step)) return null;
    const row = { ...latest.raw, ...latest.row, status: 'carded' as const, at: now.toISOString(), why: `${c.by}: carded to ${c.to} · ${c.why}`.slice(0, 900), card: c.card, card_to: c.to };
    appendLine(path, row);
    return row as RxRow;
  }, { breakDeadHolder: true });
}
/** A carded row's card state: pending (no outcome yet) · resolved (its outcome) · null = not a carded row (absent · another status). */
export function cardedRxState(stateRoot: string, family: string, vars: Readonly<Record<string, string>>, id: string, p: ElanLedgerPolicy = loadElanLedgerPolicy()): { readonly pending: boolean; readonly outcome: string | null } | null {
  const latest = latestRx(rxPath(stateRoot, family, vars, p)).get(id);
  if (!latest || latest.row.status !== 'carded') return null;
  const res = (latest.raw as { resolution?: { outcome?: unknown } }).resolution;
  return res ? { pending: false, outcome: typeof res.outcome === 'string' ? res.outcome : '?' } : { pending: true, outcome: null };
}
/** The card's outcome (a person / OP decision on the card) joined to its carded row — the only writer of `resolution`. The row stays
 *  «carded» (closed for the sweep). Not carded / already resolved = null (one outcome per card) · one critical section (r1b must 3). */
export function resolveCardedRx(stateRoot: string, family: string, vars: Readonly<Record<string, string>>, r: { readonly rx: string; readonly by: string; readonly outcome: 'resolved' | 'rejected'; readonly why: string }, now: Date, p: ElanLedgerPolicy = loadElanLedgerPolicy()): RxRow | null {
  const path = rxPath(stateRoot, family, vars, p);
  mkdirSync(dirname(path), { recursive: true });
  return withFileLockSync(`${path}.lock`, () => {
    const latest = latestRx(path).get(r.rx);
    if (!latest || latest.row.status !== 'carded' || (latest.raw as { resolution?: unknown }).resolution) return null;
    const row = { ...latest.raw, ...latest.row, at: now.toISOString(), resolution: { by: r.by, outcome: r.outcome, why: r.why.slice(0, 600), at: now.toISOString() } };
    appendLine(path, row);
    return row as RxRow;
  }, { breakDeadHolder: true });
}
export interface ConformityReport { readonly reported: readonly string[]; readonly stopped: readonly string[] }
/** Report elans whose contract has no `v2:` block. Reporting never stops the named elan. */
export function reportNonCompliant(contracts: Readonly<Record<string, { readonly running: boolean; readonly v2?: unknown }>>): ConformityReport {
  return { reported: Object.entries(contracts).filter(([, c]) => c.v2 === undefined).map(([id]) => id), stopped: [] };
}
/** Direct entry: triage every row, record outcomes, then sweep the same fake-universe ledger. */
export async function run(input: { readonly universeRoot: string; readonly family?: string; readonly vars?: Readonly<Record<string, string>>; readonly now: Date; readonly triage: readonly TriageInput[]; readonly outcomes?: readonly OutcomeInput[]; readonly read?: KpiRead }): Promise<LedgerRunResult> {
  const family = input.family ?? 'default'; const vars = input.vars ?? { elan: 'op' }; const p = loadElanLedgerPolicy();
  const prescriptions = input.triage.map(row => triage(input.universeRoot, family, vars, row, input.now, p));
  const outcomes = (input.outcomes ?? []).map(row => closeRx(input.universeRoot, family, vars, row, input.now, p));
  const steps = sweepRxFile(rxPath(input.universeRoot, family, vars, p), input.now, input.read ?? (() => null), p);
  return { prescriptions, outcomes, steps };
}

// ── KPI-TREE-NO-NULL-MEASURE ─────────────────────────────────────────────────────────────────────────────────────────────
/** Flow KPI receipts count only when their declared kind has an actual proof and the event is not a bulk reclassification. */
export interface KpiReceipt { readonly kind: string; readonly proof?: string | null; readonly bulk?: boolean }
export function countKpiReceipts(receipts: readonly KpiReceipt[], counts: readonly string[]): number {
  return receipts.filter(r => counts.includes(r.kind) && typeof r.proof === 'string' && r.proof.trim().length > 0 && r.bulk !== true).length;
}
export interface KpiTreeNode { readonly stage: string; readonly owner: string; readonly kpi: string; readonly measure: string | null }
/** Pure: every node whose measure is null — or whose measure read null — is unknown (red) → one «unmeasured» Rx per owner·kpi·day. */
export function unmeasuredRx(nodes: readonly KpiTreeNode[], valueOf: (measure: string) => unknown, now: Date, p: ElanLedgerPolicy): RxRow[] {
  const day = now.toISOString().slice(0, 10);
  const out: RxRow[] = [];
  for (const n of nodes) {
    if (!n.kpi) continue;
    const v = n.measure ? valueOf(n.measure) : null;
    if (n.measure && typeof v === 'number' && Number.isFinite(v)) continue;
    const actor = n.owner || p.unmeasured.ownerless;
    out.push(rxRow({ id: `unmeasured:${n.kpi}:${day}`, elan: 'KPI-TREE', kpi: n.kpi,
      symptom: n.measure ? `unmeasured: ${n.stage} · measure ${n.measure} read null` : `unmeasured: ${n.stage} · measure: null on the KPI tree`,
      actor, door: p.unmeasured.door, due: new Date(now.getTime() + p.unmeasured.dueMin * MIN_MS).toISOString(), verify: `${n.kpi} measured` }, now, p));
  }
  return out;
}
