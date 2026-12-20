// OP-DECIDE-VALUES-IN-LEDGER: one GUARDIAN snapshot per CEO tick. Only paths declared
// in the two OP policies are writable. Ledger rows cannot change doors or safety rules.
import { dirname } from 'node:path';
import { mkdirSync } from 'node:fs';
import { withFileLockSync } from '../../storage/file-lock.js';
import { activeFreeze, appendKnob, knobPath, loadElanLedgerPolicy, readKnobs, type KnobRow } from '../elan-ledger/index.js';

const owner = 'GUARDIAN';
const fileOf = (root: string) => knobPath(root, owner, loadElanLedgerPolicy());
export const opKnobs = (root: string) => readKnobs(fileOf(root));

type Range = readonly [number, number];
export interface OpRanges { readonly ledger_ranges: Record<string, Range> }

/** Resolve only YAML-declared numeric leaves on a freshly parsed policy. */
function fields(policy: OpRanges) {
  return Object.entries(policy.ledger_ranges).map(([path, clamp]) => {
    const keys = path.split('.');
    const leaf = keys.pop()!;
    const target = keys.reduce<Record<string, unknown>>((obj, k) => obj[k] as Record<string, unknown>, policy as unknown as Record<string, unknown>);
    const fallback = target[leaf] as number;
    const [lo, hi] = clamp;
    if (![lo, fallback, hi].every(Number.isSafeInteger) || fallback < lo || fallback > hi) throw new Error(`Invalid OP range: ${path}`);
    return { path, clamp, target, leaf, fallback };
  });
}

export function applyOpKnobs(prefix: string, policy: OpRanges, rows: readonly KnobRow[]) {
  const latest = new Map<string, KnobRow>();
  for (const row of rows) {
    if (row.elan !== owner || typeof row.knob !== 'string' || !row.knob.startsWith(prefix + '.') || !Number.isFinite(Date.parse(row.at))) continue;
    const prev = latest.get(row.knob);
    if (!prev || Date.parse(row.at) >= Date.parse(prev.at)) latest.set(row.knob, row);
  }
  for (const { path, clamp: [lo, hi], target, leaf } of fields(policy)) {
    const row = latest.get(prefix + '.' + path);
    if (!row) continue;
    const value = row.status === 'reverted' || row.status === 'frozen' ? row.from
      : row.status === 'applied' || row.status === 'kept' ? row.to : NaN;
    if (Number.isSafeInteger(value)) target[leaf] = Math.max(lo, Math.min(hi, value));
  }
}

/** Explicit operator decisions are kept until superseded, like a parent unfreeze. */
export async function setOpKnob(root: string, knob: string, value: number, reason: string, now = new Date()) {
  if (!Number.isSafeInteger(value) || !reason.trim()) throw new Error('OP knobs require an integer and a reason');
  const { loadOpDecide } = await import('./index.js');
  const { loadMandate } = await import('../op-mandate/index.js');
  const file = fileOf(root);
  mkdirSync(dirname(file), { recursive: true });
  return withFileLockSync(file + '.op.lock', () => {
    const rows = readKnobs(file);
    const prefix = knob.split('.')[0]!;
    const policy = prefix === 'op-decide' ? loadOpDecide(undefined, rows) : loadMandate(undefined, rows);
    const field = fields(policy).find(f => prefix + '.' + f.path === knob);
    if (!field || !['op-decide', 'op-mandate'].includes(prefix)) throw new Error(`Unknown OP knob: ${knob}`);
    if (activeFreeze(rows, owner, knob, now, loadElanLedgerPolicy().knob.freezeTtlMin)) throw new Error(`Frozen OP knob: ${knob}`);
    const { clamp, fallback: from } = field;
    const to = Math.max(clamp[0], Math.min(clamp[1], value));
    const at = now.toISOString();
    const row: KnobRow = { kind: 'knob', id: `${owner}:${knob}:${at}`, elan: owner, knob, from, to, clamp,
      at, reason: reason.trim(), status: 'kept', verify_at: at, revert_if: '', why: 'Explicit operator decision', clamped: to !== value };
    appendKnob(file, [row]);
    return row;
  }, { breakDeadHolder: true });
}
