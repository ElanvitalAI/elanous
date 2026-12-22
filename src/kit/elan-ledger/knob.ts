// kit/elan-ledger/knob — knob rows: clamp, freeze, unfreeze, sweep.
// A freeze escalates as one prescription (rxRow); the knob file never writes an Rx itself.
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { withFileLockSync } from '../../storage/file-lock.js';
import { isObj, knobPath, loadElanLedgerPolicy, MIN_MS, type ElanLedgerPolicy } from './policy.js';
import { appendLine, rows, rxRow, type RxRow } from './rx.js';
import { holds, parsePredicate, type KpiRead } from './verify.js';

// ── knob rows ───────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface StageReading {
  readonly work?: { finished: number; running: number; outsideCause?: string };
  readonly demand: number;
  readonly hostRoom: number | null;
  readonly capRoom: number | null;
}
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
  readonly reading?: StageReading;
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
export const latestKnobs = (list: readonly KnobRow[]): KnobRow[] => { const m = new Map<string, KnobRow>(); for (const r of list) m.set(r.id, r); return [...m.values()]; };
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
export function sweepKnobs(ledger: readonly KnobRow[], now: Date, read: KpiRead, p: ElanLedgerPolicy, parentOf: (elan: string) => string,
  verifyStage?: (row: KnobRow) => StageReading | null): KnobSweep {
  const at = now.toISOString(); const out: KnobRow[] = []; const reverts: { elan: string; knob: string; to: number }[] = []; const escalations: RxRow[] = [];
  const latest = latestKnobs(ledger);
  // Legacy stage ledgers can contain several outstanding raises. Only the last
  // cap was in force for the sample. Close predecessors at supersession time,
  // even if the new raise is still cooling down or its reading is unavailable.
  if (verifyStage) {
    const pending = new Map<string, KnobRow>();
    for (const row of latest) {
      if (row.status !== 'applied') continue;
      const key = `${row.elan}\u0000${row.knob}`;
      const previous = pending.get(key);
      if (previous) out.push({ ...previous, status: 'kept', at: row.at, why: `superseded by ${row.id} before verification` });
      pending.set(key, row);
    }
  }
  for (const r of latestKnobs([...latest, ...out])) {
    if (r.status !== 'applied' || now.getTime() < Date.parse(r.verify_at)) continue;
    const reading = verifyStage?.(r);
    if (reading === null) continue; // unavailable: leave applied for retry and preserve the reverted tail
    const measured = reading ? { ...r, reading } : r;
    if (reading?.work?.outsideCause) {
      out.push({ ...measured, status: 'kept', at, why: `outside cause: ${reading.work.outsideCause}` }); continue;
    }
    if (reading) {
      const why = !(reading.demand > 0) || (p.knob.stageMinValidDemand !== undefined && reading.demand < p.knob.stageMinValidDemand)
        ? 'unmeasured-no-demand'
        : !reading.work && reading.hostRoom !== null && reading.capRoom !== null && reading.hostRoom > reading.capRoom ? 'cap-bound' : null;
      // A kept closure also breaks the reverted tail, including on a TTL re-test.
      if (why) { out.push({ ...measured, status: 'kept', at, why }); continue; }
    }
    const pred = parsePredicate(r.revert_if)!;
    const work = reading?.work;
    // Stage queue depth is not a throughput metric without measured net inflow. Legacy queue rows wait for a baseline.
    if (verifyStage && !work && pred.kpi.endsWith('.queue')) continue;
    if (work && r.reading?.work === undefined) {
      out.push({ ...measured, status: 'kept', at, why: 'unmeasured baseline: retry with throughput' }); continue;
    }
    const noEffect = work ? work.finished + work.running - r.reading!.work!.running <= 0
      : holds(pred, kpi => read(kpi));
    if (noEffect === false) { out.push({ ...measured, status: 'kept', at, why: `revert_if false at verify_at: ${r.revert_if}` }); continue; }
    out.push({ ...measured, status: 'reverted', at, why: noEffect === null ? `${pred.kpi} unmeasured at verify_at (unknown is no effect)` : `no effect: ${r.revert_if}` });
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

// Change ids differ across retries and parent decisions. Status needs the latest row per knob.
export function frozenKnobLines(root: string, elan: string, now: Date, policy = loadElanLedgerPolicy()): string[] {
  const latest = new Map<string, KnobRow>();
  for (const row of readKnobs(knobPath(root, elan, policy))) {
    if (row.elan !== elan) continue;
    const prev = latest.get(row.knob);
    if (!prev || row.at >= prev.at) latest.set(row.knob, row);
  }
  const ttl = policy.knob.freezeTtlMin;
  const lines: string[] = [];
  for (const row of latest.values()) {
    if (row.status !== 'frozen') continue;
    const age = Math.max(0, Math.floor((now.getTime() - Date.parse(row.at)) / MIN_MS));
    const expiry = activeFreeze([row], row.elan, row.knob, now, ttl) ? '' : ' · expired — next change re-tests';
    lines.push(`frozen knobs: ${row.knob} since ${row.at} (${age}m) · ttl ${ttl === undefined ? 'none' : ttl + 'm'}${expiry}`);
  }
  return lines;
}
