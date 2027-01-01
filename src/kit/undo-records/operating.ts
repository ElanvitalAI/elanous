import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { sealRecord, sealedOnly } from './seal.js';

/** The existing sealed undo-records ledger also holds operating-step rehearsal rows. */
export interface OperatingUndoRecord {
  readonly kind: 'operating-step-undo';
  readonly stepHash: string;
  readonly door: string;
  readonly action: string;
  readonly params: Readonly<Record<string, unknown>>;
  readonly undo: string | Readonly<Record<string, unknown>>;
  readonly restored: true;
  readonly scene: string;
  readonly at: string;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** Hash the exact door, action, parameters and undo declaration; undoTried is deliberately not included. */
function operatingStepHash(step: Pick<OperatingUndoRecord, 'door' | 'action' | 'params' | 'undo'>): string {
  return createHash('sha256').update(canonical({ door: step.door, action: step.action, params: step.params, undo: step.undo })).digest('hex');
}

export function writeOperatingUndoRecord(stateRoot: string, record: Omit<OperatingUndoRecord, 'stepHash'>): void {
  const full = { ...record, stepHash: operatingStepHash(record) } satisfies OperatingUndoRecord;
  mkdirSync(join(stateRoot, 'undo-records'), { recursive: true, mode: 0o700 });
  appendFileSync(join(stateRoot, 'undo-records', 'records.jsonl'), `${JSON.stringify(sealRecord(stateRoot, full))}\n`, { mode: 0o600 });
}

/** Read only authenticated operating rows. A broken JSON line is unreadable evidence, not a refusal bypass. */
function readOperatingUndoRecords(stateRoot: string): readonly OperatingUndoRecord[] {
  const path = join(stateRoot, 'undo-records', 'records.jsonl');
  if (!existsSync(path)) return [];
  const raw = readFileSync(path, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>);
  const candidates = raw.filter(row => row.kind === 'operating-step-undo');
  return sealedOnly(stateRoot, candidates).records.filter(row =>
    row.kind === 'operating-step-undo' && row.restored === true && typeof row.stepHash === 'string' &&
    typeof row.door === 'string' && typeof row.action === 'string' && row.params !== null && typeof row.params === 'object' &&
    row.undo !== undefined && typeof row.scene === 'string' && typeof row.at === 'string',
  ) as unknown as OperatingUndoRecord[];
}

export function hasOperatingUndoRecord(stateRoot: string, step: { readonly door: string; readonly action: string; readonly params?: Readonly<Record<string, unknown>>; readonly undo: string | Readonly<Record<string, unknown>> }): boolean {
  const expected = operatingStepHash({ door: step.door, action: step.action, params: step.params ?? {}, undo: step.undo });
  return readOperatingUndoRecords(stateRoot).some(row => row.stepHash === expected && operatingStepHash(row) === expected);
}
