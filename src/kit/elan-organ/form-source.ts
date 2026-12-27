// kit/elan-organ/form-source — a live organ forms its units from its own `form.source` (ORGANS-LIVE-FROM-SOURCE · 대표 12-06 10:5x
// «쉐도우 모드 제일 싫다 · 바로 실전 투입»). No shadow mode.
//
// S: land-repair flipped to `level: live`, but the only live entry was `eln elan organs --run <id> --units <file>` — a person had to
//    write the unit list, and nothing scheduled it, so «live» launched nothing.
// C: the organ already names its fact source (form.source: land-ledger-refused) and its formation threshold (units_at_least in
//    window_min) and its budget (elan_runs_max) — the live run must read them, not a hand-written file.
// Q: which refused PRs become repair units without doing the train's job twice or re-gating a head that is already green?
// A: `formLandRepairUnits` over the land ledger's refused rows: in the window · not the train's own next step (next.owner
//    land-graph = finisher pregate · the train does it) · not held by the repair lane (TRAIN-MANAGER's churn lane touched it in
//    the window) · still open, not draft, head unchanged since the refusal · no green pregate receipt on that head (never re-gate
//    a green head) · the organ has not already run on that PR·head. An aged review FAIL can form outside the window and below units_at_least. More than the budget →
//    the oldest elan_runs_max (a unit the budget cannot start is left for the next run, not marked tried).
//
// 세 얼굴: 관측 = `<organ>/last-run.json` (formed · skipped with reasons · the run's end) ⊕ `<organ>/formed.jsonl` (pr@head tried) /
//          판단 근거 = organ.yaml form ⊕ budget ⊕ the land ledger ⊕ PREGATE-GREEN ⊕ the PR's live head / 수복과 인계 = a repaired PR
//          gets its same-head receipt ⊕ ready → the train lands it (landing is the train's job · land-train v2).
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LiveUnit } from './live.js';
import type { OrganSpec } from './spec.js';
import type { RefusedRow } from './sources.js';
import { organDir } from './store.js';

/** The land graph's own owner name on a refusal's `next` (its finisher re-pregates a stale head itself) — a ledger identity, not a number. */
export const TRAIN_OWN_NEXT = 'land-graph';
/** The judge a land repair unit's Elan must pass (land-repair-task pack.yaml judges · elan-cli prReadyJudge). */
export const LAND_REPAIR_DONE_WHEN = 'probe:pr-ready';

/** A land repair unit's goal line (the Elan's unit text · its first line) — one format, read back by {@link landRepairUnitOf}. */
export function landRepairUnitGoal(pr: number, head: string, cls: string, why: string): string {
  return `PR #${pr} @ ${head.slice(0, 12)} — refused ${cls}: ${why.slice(0, 160)}`;
}
/** The same unit with everything the asker knows. The unit's line has room for 160 characters, and a review names its finding after them. */
export function landRepairAsk(pr: number, head: string, cls: string, why: string): string {
  return `${landRepairUnitGoal(pr, head, cls, why)}${why.length > 160 ? `\n\n${why}` : ''}`;
}
/** ELAN-REPAIR-GOAL-CONTRACT-MISSING: a goal text whose first line is a land repair unit → its PR ⊕ head prefix ⊕ refusal class ·
 *  null = not a land repair unit (the fleet conductor's overflow door gives it the PR's one repair goal). */
export function landRepairUnitOf(text: string): { pr: number; head: string; cls: string } | null {
  const m = /^PR #(\d+) @ ([0-9a-f]{7,40}) — refused ([^:]+):/u.exec(text.split('\n')[0] ?? '');
  return m ? { pr: Number(m[1]), head: m[2]!, cls: m[3]!.trim() } : null;
}

export interface OpenPrFact { readonly state: string; readonly isDraft: boolean; readonly headRefOid: string; readonly headCommittedAt?: string }

export interface LandRepairFormDeps {
  /** The land ledger's refused rows (sources.ts landLedgerRefusedRows) — a string = unreadable (no run). */
  rows(): readonly RefusedRow[] | string;
  /** PRs the repair lane (TRAIN-MANAGER · `eln land repair run`) touched since `sinceMs` — its churn work is not repeated here. */
  laneTouched(sinceMs: number): ReadonlySet<number>;
  /** pr@head the organ already ran on (formed.jsonl). */
  tried(): ReadonlySet<string>;
  /** Start rows per pr@head (formed.jsonl). With form.body_shift_max, a started unit whose head did not move for
   *  form.repair_progress_min (zero output) forms again — generation n+1 — avoiding the hosts of the earlier bodies. */
  attempts?(): ReadonlyMap<string, { readonly n: number; readonly lastAt: string; readonly hosts: readonly string[]; readonly hostsKnown?: boolean }>;
  /** An existing board cell or conductor goal that owns this repair. */
  existingRepair?(pr: number, head: string, current: OpenPrFact): string | undefined;
  /** Canonical board cell to cite when an eligible repair has no active owner. */
  idleRepair?(pr: number): string | undefined;
  /** A green pregate receipt for this PR at this head (PREGATE-GREEN lane dir). */
  greenReceipt(pr: number, head: string): string | null;
  /** The PR now (gh pr view) — a thrown error = this PR is unreadable this run (skipped with the reason, never guessed). */
  pr(pr: number): Promise<OpenPrFact>;
  /** ELAN-REPAIR-GOAL-CONTRACT-MISSING: a refusal class only a NEW head clears (repair-cell.yaml review_classes · a terra FAIL) —
   *  a green pregate receipt on the refused head does not make it repaired, so the green skip does not apply. */
  needsNewHead?(cls: string): boolean;
}

export interface FormedUnits {
  readonly form: boolean;
  readonly reason: string;
  readonly units: readonly (LiveUnit & { readonly head: string })[];
  readonly skipped: ReadonlyArray<{ readonly pr: number; readonly why: string }>;
  readonly adopted: ReadonlyArray<{ readonly pr: number; readonly why: string }>;
  /** The source could not be read — the run reports failure with the source error. */
  readonly unreadable?: string;
}

const key = (pr: number, head: string): string => `${pr}@${head}`;

export async function formLandRepairUnits(spec: OrganSpec, now: Date, deps: LandRepairFormDeps): Promise<FormedUnits> {
  const rows = deps.rows();
  if (typeof rows === 'string') return { form: false, reason: `source ${spec.form.source} unreadable: ${rows}`, units: [], skipped: [], adopted: [], unreadable: rows };
  const from = now.getTime() - spec.form.windowMin * 60_000; // not-policy: unit conversion (min → ms)
  const lane = deps.laneTouched(from); const tried = new Set(deps.tried());
  const skipped: { pr: number; why: string }[] = [];
  const units: (LiveUnit & { head: string })[] = [];
  const adopted: { pr: number; why: string }[] = [];
  let agedFail = false;
  const selected = new Set<string>();
  const shifted = new Set<string>();
  const attempts = deps.attempts?.();
  for (const r of [...rows].sort((a, b) => a.at.localeCompare(b.at) || a.pr - b.pr)) {
    const refusedAt = Date.parse(r.at);
    if (!(refusedAt <= now.getTime())) continue;
    const reviewFail = r.cls !== null && deps.needsNewHead?.(r.cls);
    const aged = reviewFail && spec.form.agedFailMin !== undefined &&
      now.getTime() - Date.parse(r.since ?? r.at) >= spec.form.agedFailMin * 60_000; // not-policy: unit conversion (min → ms)
    const outsideWindow = refusedAt < from;
    const skip = (why: string): void => { skipped.push({ pr: r.pr, why }); };
    if (!r.head) { skip('the refusal names no head'); continue; }
    if (r.nextOwner === TRAIN_OWN_NEXT) { skip(`the train's own next step (${r.cls ?? 'refused'} → land-graph)`); continue; }
    if (lane.has(r.pr)) { skip('the repair lane holds it (TRAIN-MANAGER)'); continue; }
    const unitKey = key(r.pr, r.head);
    if (selected.has(unitKey)) {
      skip(shifted.has(unitKey) ? 'duplicate refusal for the same PR/head' : `the organ already ran on ${r.head.slice(0, 12)}`);
      continue;
    }
    const prior = attempts?.get(unitKey);
    // Progress supervision ⊕ body shift: the head is still the refused head (checked below) = the earlier body produced nothing.
    const shift = !!prior && prior.n <= (spec.form.bodyShiftMax ?? 1) &&
      now.getTime() - Date.parse(prior.lastAt) >= (spec.form.repairProgressMin ?? 0) * 60_000; // not-policy: unit conversion (min → ms)
    if (outsideWindow && !aged && !shift) continue;
    if (shift && (!prior.hosts.length || prior.hostsKnown === false)) {
      skip('body shift deferred: previous host unknown — restore placement history before retrying'); continue;
    }
    if (tried.has(key(r.pr, r.head)) && !shift) { skip(`the organ already ran on ${r.head.slice(0, 12)}`); continue; }
    const green = reviewFail ? null : deps.greenReceipt(r.pr, r.head);
    if (green) { skip(`the same head is already green (${green}) — never re-gated`); continue; }
    let cur: OpenPrFact;
    try { cur = await deps.pr(r.pr); } catch (e) { skip(`unreadable: ${(e instanceof Error ? e.message : String(e)).slice(0, 120)}`); continue; }
    if (cur.state !== 'OPEN') { skip(`not open (${cur.state})`); continue; }
    if (cur.isDraft) { skip('draft — its author is on it'); continue; }
    if (cur.headRefOid !== r.head) { skip('the head moved since the refusal — the train decides the new head'); continue; }
    const existing = deps.existingRepair?.(r.pr, r.head, cur);
    if (existing) { skip(`repair already owned by ${existing}`); continue; }
    const idle = deps.idleRepair?.(r.pr);
    if (idle) adopted.push({ pr: r.pr, why: `adopted from idle ${idle}` });
    if (aged) agedFail = true;
    selected.add(unitKey);
    if (shift) shifted.add(unitKey);
    units.push({ id: String(r.pr), head: r.head, goal: landRepairUnitGoal(r.pr, r.head, r.cls ?? '?', r.why ?? ''),
      items: [String(r.pr)], doneWhen: [LAND_REPAIR_DONE_WHEN], ...(shift && prior.hosts.length ? { avoidHosts: prior.hosts } : {}) });
  }
  const freshCount = units.filter(u => !shifted.has(key(Number(u.id), u.head))).length;
  const belowFloor = freshCount < spec.form.unitsAtLeast;
  const count = `${freshCount} repairable unit(s) in ${spec.form.windowMin}m ${belowFloor ? '<' : '≥'} ${spec.form.unitsAtLeast}`;
  if (belowFloor && !agedFail && !shifted.size) return { form: false, reason: count, units, skipped, adopted };
  const eligible = belowFloor && !agedFail ? units.filter(u => shifted.has(key(Number(u.id), u.head))) : units;
  const take = eligible.slice(0, spec.budget.elanRunsMax);
  return { form: true, reason: `${count}${belowFloor ? agedFail ? ' · aged-fail override' : ' · body-shift retry' : ''}${take.length < eligible.length ? ` · the budget takes ${take.length}` : ''}`, units: take, skipped, adopted };
}

/** Each started Elan can wake the driver once without spending a full polling interval.
 * Keep those ticks separate from formation and the first poll strictly past the wall. */
export function organMaxTicks(spec: OrganSpec, tickEveryMs: number, explicit: number | null): number {
  if (explicit && Number.isFinite(explicit) && explicit > 0) return explicit;
  const intervals = Math.floor(spec.budget.wallMin * 60_000 / tickEveryMs); // not-policy: unit conversion
  return intervals + 2 + spec.budget.elanRunsMax; // not-policy: formation + strict expiry
}

// ── the organ's own run files ──
export const formedPath = (stateRoot: string, id: string): string => join(organDir(stateRoot, id), 'formed.jsonl');
export const lastRunPath = (stateRoot: string, id: string): string => join(organDir(stateRoot, id), 'last-run.json');

export function readTried(stateRoot: string, id: string): Set<string> {
  const p = formedPath(stateRoot, id); const out = new Set<string>();
  if (!existsSync(p)) return out;
  for (const l of readFileSync(p, 'utf8').split('\n')) {
    if (!l) continue;
    try { const r = JSON.parse(l) as { pr?: unknown; head?: unknown }; if (typeof r.pr === 'number' && typeof r.head === 'string') out.add(key(r.pr, r.head)); } catch { /* a torn line is skipped */ }
  }
  return out;
}

/** pr@head → how many bodies started on it, when the last started, and on which hosts (the next generation avoids them). */
export function readAttempts(stateRoot: string, id: string): Map<string, { n: number; lastAt: string; hosts: string[]; hostsKnown: boolean }> {
  const p = formedPath(stateRoot, id); const out = new Map<string, { n: number; lastAt: string; hosts: string[]; hostsKnown: boolean }>();
  if (!existsSync(p)) return out;
  for (const l of readFileSync(p, 'utf8').split('\n')) {
    if (!l) continue;
    try {
      const r = JSON.parse(l) as { pr?: unknown; head?: unknown; at?: unknown; host?: unknown };
      if (typeof r.pr !== 'number' || typeof r.head !== 'string' || typeof r.at !== 'string') continue;
      const row = out.get(key(r.pr, r.head)) ?? { n: 0, lastAt: r.at, hosts: [], hostsKnown: true };
      row.n += 1; if (r.at > row.lastAt) row.lastAt = r.at;
      if (typeof r.host !== 'string' || !r.host.trim()) row.hostsKnown = false;
      else if (!row.hosts.includes(r.host)) row.hosts.push(r.host);
      out.set(key(r.pr, r.head), row);
    } catch { /* a torn line is skipped */ }
  }
  return out;
}

export function recordFormed(stateRoot: string, id: string, at: string, units: readonly { readonly id: string; readonly head: string; readonly host?: string }[]): void {
  mkdirSync(organDir(stateRoot, id), { recursive: true });
  appendFileSync(formedPath(stateRoot, id), units.map(u => `${JSON.stringify({ at, pr: Number(u.id), head: u.head, ...(u.host ? { host: u.host } : {}) })}\n`).join(''));
}

/** Wrap an organ's event sink: a unit is «tried» on its head (formed.jsonl) when its Elan STARTED (node.started) — a door refusal or
 *  a unit the budget never reached is formed again next run. A started one needs the bounded, timed body-shift policy
 *  and complete prior host history to retry on the same head (a new head is a new unit). */
export function recordStartedUnits<L extends { readonly type: string; readonly at: string; readonly [k: string]: unknown }>(stateRoot: string, id: string, heads: ReadonlyMap<string, string>, emit: (line: L) => void): (line: L) => void {
  const left = new Map(heads);
  return (line: L): void => {
    emit(line);
    const unit = typeof line.node === 'string' ? line.node : null;
    const head = unit ? left.get(unit) : undefined;
    const host = (line.placement as { host?: unknown } | undefined)?.host;
    if (line.type === 'node.started' && unit && head) { recordFormed(stateRoot, id, line.at, [{ id: unit, head, ...(typeof host === 'string' ? { host } : {}) }]); left.delete(unit); }
  };
}

export function writeLastRun(stateRoot: string, id: string, report: Record<string, unknown>): void {
  mkdirSync(organDir(stateRoot, id), { recursive: true });
  writeFileSync(lastRunPath(stateRoot, id), `${JSON.stringify(report)}\n`);
}

/** PRs the repair lane touched since `sinceMs` (<state>/land-graph/repair-lane.jsonl rows {at, pr}). */
export function repairLaneTouched(stateRoot: string, sinceMs: number): Set<number> {
  const p = join(stateRoot, 'land-graph', 'repair-lane.jsonl'); const out = new Set<number>();
  if (!existsSync(p)) return out;
  for (const l of readFileSync(p, 'utf8').split('\n')) {
    if (!l) continue;
    try { const r = JSON.parse(l) as { pr?: unknown; at?: unknown }; if (typeof r.pr === 'number' && typeof r.at === 'string' && Date.parse(r.at) >= sinceMs) out.add(r.pr); } catch { /* torn */ }
  }
  return out;
}
