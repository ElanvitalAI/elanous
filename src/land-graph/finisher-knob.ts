import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { activeFreeze, appendKnob, appendRxOnce, knobChange, knobPath, loadElanLedgerPolicy, parsePredicate, readKnobs, rxPath, sweepKnobs, type KnobRow } from '../kit/elan-ledger/index.js';
import { KPI_BUSY, KPI_DONE, kpiOf, kpiWindowMin, readBatchKpi } from './finisher-kpi.js';
import { withFileLockSync } from '../storage/file-lock.js';

export const FINISHER_KNOB = 'land.finisher.concurrency';
/** LAND-FINISHER-RESOLVE-SPLIT: LLM merge capsules at once — their own cap (land-finisher.yaml `resolve`). */
export const FINISHER_RESOLVE_KNOB = 'land.finisher.resolve';
/** The GUARDIAN knobs the finisher reads (and `eln elan knob set` may write) → their land-finisher.yaml block. */
export const FINISHER_KNOBS: Readonly<Record<string, 'concurrency' | 'resolve'>> = { [FINISHER_KNOB]: 'concurrency', [FINISHER_RESOLVE_KNOB]: 'resolve' };
const GUARDIAN = 'GUARDIAN';

type KnobPolicy = { fallback: number; clamp: readonly [number, number] };
const readPolicyFile = (): Record<string, unknown> => parse(readFileSync(join(import.meta.dir, '../../graphs/policies/land-finisher.yaml'), 'utf8')) as Record<string, unknown>;
function blockPolicy(block: 'concurrency' | 'resolve', y = readPolicyFile()): KnobPolicy {
  const b = y[block] as { default?: unknown; clamp?: unknown } | undefined;
  const [min, max] = Array.isArray(b?.clamp) ? b!.clamp as unknown[] : [];
  const fallback = b?.default;
  // the pregate cap needs ≥ 1 (a finisher that can launch nothing) · the capsule cap may be 0 (LLM capsules off)
  const floor = block === 'concurrency' ? 1 : 0;
  if (![min, fallback, max].every(Number.isSafeInteger) || (min as number) < floor || (fallback as number) < (min as number) || (fallback as number) > (max as number)) {
    throw new Error(`land-finisher.yaml: ${block} default must be within an integer clamp ≥ ${floor}`);
  }
  return { fallback: fallback as number, clamp: [min as number, max as number] as const };
}

export function finisherConcurrencyPolicy() {
  return blockPolicy('concurrency');
}
/** LAND-FINISHER-RESOLVE-SPLIT: the capsule cap's default and range. */
export function finisherResolvePolicy() {
  return blockPolicy('resolve');
}
const policyOf = (knob: string): KnobPolicy => {
  const block = FINISHER_KNOBS[knob];
  if (!block) throw new Error(`Unknown finisher knob: ${knob}`);
  return blockPolicy(block);
};

function effectiveValue(rows: KnobRow[], knob: string, { fallback, clamp: [min, max] }: KnobPolicy): number {
  let latest: KnobRow | undefined;
  for (const row of rows) {
    if (row.elan === GUARDIAN && row.knob === knob && (!latest || row.at >= latest.at)) latest = row;
  }
  if (!latest) return fallback;
  const value = latest.status === 'frozen' || latest.status === 'reverted' ? latest.from : latest.to;
  return Number.isSafeInteger(value) && value >= min && value <= max ? value : fallback;
}

function readKnobValue(knob: string, stateRoot?: string): number {
  const policy = policyOf(knob);
  if (!stateRoot) return policy.fallback;
  try {
    return effectiveValue(readKnobs(knobPath(stateRoot, GUARDIAN, loadElanLedgerPolicy())), knob, policy);
  } catch {
    return policy.fallback;
  }
}
export function readFinisherConcurrency(stateRoot?: string): number {
  return readKnobValue(FINISHER_KNOB, stateRoot);
}
/** LAND-FINISHER-RESOLVE-SPLIT: LLM merge capsules at once (GUARDIAN land.finisher.resolve · default land-finisher.yaml `resolve`). */
export function readFinisherResolve(stateRoot?: string): number {
  return readKnobValue(FINISHER_RESOLVE_KNOB, stateRoot);
}

export function setFinisherConcurrency(stateRoot: string, requested: number, reason: string, now = new Date(), verify?: VerifyOptions): KnobRow {
  return setFinisherKnob(stateRoot, FINISHER_KNOB, requested, reason, now, verify);
}

type VerifyOptions = { afterMin?: number; revertIf?: string };

/** The one write door of the finisher knobs (`eln elan knob set`): one `applied` row (who asked is the reason line) · clamped into the
 *  knob's land-finisher.yaml range · refused while the knob is frozen. */
export function setFinisherKnob(stateRoot: string, knob: string, requested: number, reason: string, now = new Date(), verify: VerifyOptions = {}): KnobRow {
  reason = reason.trim();
  if (!Number.isSafeInteger(requested) || !reason) throw new Error(`Finisher knob ${knob} requires an integer and a reason`);
  const defaults = readPolicyFile().knob_verify as { after_min: number; revert_if: string; parent: string };
  const after = verify.afterMin ?? defaults.after_min;
  const revertIf = verify.revertIf ?? defaults.revert_if;
  if (!Number.isFinite(after) || after <= 0) throw new Error('verify-after must be a positive number of minutes');
  const pred = parsePredicate(revertIf);
  if (!pred || ![KPI_DONE, KPI_BUSY].includes(pred.kpi)) throw new Error(`revert-if must name a readable KPI: ${KPI_DONE}, ${KPI_BUSY}`);
  const ledgerPolicy = loadElanLedgerPolicy();
  const policy = policyOf(knob);
  const file = knobPath(stateRoot, GUARDIAN, ledgerPolicy);
  mkdirSync(dirname(file), { recursive: true });
  return withFileLockSync(`${file}.finisher.lock`, () => {
    const rows = readKnobs(file);
    if (activeFreeze(rows, GUARDIAN, knob, now, ledgerPolicy.knob.freezeTtlMin)) {
      throw new Error(`Knob ${knob} is frozen. Ask the parent to unfreeze it.`);
    }
    if (rows.some(r => r.elan === GUARDIAN && r.knob === knob && r.status === 'applied' && !rows.some(c => c.id === r.id && c.status !== 'applied'))) throw new Error(`Knob ${knob} has a pending verification`);
    const row = knobChange({ elan: GUARDIAN, knob, from: effectiveValue(rows, knob, policy), to: requested, clamp: policy.clamp, reason,
      verify_at: new Date(now.getTime() + after * 60_000).toISOString(), revert_if: revertIf }, rows, now, ledgerPolicy.knob.freezeTtlMin);
    appendKnob(file, [row]);
    return row;
  }, { breakDeadHolder: true });
}

/** Only the finisher owns these rows and can interpret their KPI predicates. */
export function sweepFinisherKnobs(stateRoot: string, now: Date): void {
  const policy = loadElanLedgerPolicy();
  const file = knobPath(stateRoot, GUARDIAN, policy);
  const defaults = readPolicyFile().knob_verify as { parent: string };
  mkdirSync(dirname(file), { recursive: true });
  withFileLockSync(`${file}.finisher.lock`, () => {
    const rows = readKnobs(file).filter(r => r.elan === GUARDIAN && !!FINISHER_KNOBS[r.knob]);
    const kpis = kpiOf(readBatchKpi(stateRoot), now.getTime(), kpiWindowMin());
    const swept = sweepKnobs(rows, now, k => kpis[k as keyof typeof kpis] ?? null, policy, () => defaults.parent);
    appendRxOnce(rxPath(stateRoot, 'default', { elan: GUARDIAN }, policy), swept.escalations);
    appendKnob(file, swept.rows);
  }, { breakDeadHolder: true });
}
