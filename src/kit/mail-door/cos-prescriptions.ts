// COS prescription ledger. One overdue observation advances one prescription;
// a verified observation closes it. The ledger is the durable escalation guard.
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { MsgStore } from '../../msg/msg-store.js';
import { withFileLockSync } from '../../storage/file-lock.js';

export type PrescriptionStatus = 'open' | 'ongoing' | 'verified' | 'failed' | 'handed';
export interface PrescriptionRow {
  readonly id: string;
  readonly owner: string;
  readonly deputy: string;
  readonly dueAt: string;
  readonly verify: string;
  readonly status: PrescriptionStatus;
  readonly missed: number;
  readonly at: string;
  readonly result?: string;
}

export const prescriptionFile = (stateRoot: string): string => join(stateRoot, 'cos', 'prescriptions.jsonl');

export function readPrescriptions(file: string): PrescriptionRow[] {
  try {
    const latest = new Map<string, PrescriptionRow>();
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      const row = JSON.parse(line) as PrescriptionRow;
      latest.set(row.id, row);
    }
    return [...latest.values()];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

function append(file: string, row: PrescriptionRow): void {
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify(row)}\n`);
}

/** OP's structured prescription: owner, deadline, verification rule, and a distinct deputy are required. */
export function openPrescription(file: string, input: Pick<PrescriptionRow, 'id' | 'owner' | 'deputy' | 'dueAt' | 'verify'>, now: Date): PrescriptionRow {
  if (!Number.isFinite(now.getTime())) throw new Error('Prescription requires a valid clock');
  if (!input.id.trim() || !input.owner.trim() || !input.deputy.trim() || input.owner === input.deputy || !input.verify.trim() || !Number.isFinite(Date.parse(input.dueAt))) {
    throw new Error('Prescription requires id, owner, distinct deputy, deadline, and verification rule');
  }
  mkdirSync(dirname(file), { recursive: true });
  return withFileLockSync(`${file}.lock`, () => {
    if (readPrescriptions(file).some(row => row.id === input.id)) throw new Error(`Prescription already exists: ${input.id}`);
    const row: PrescriptionRow = { ...input, status: 'open', missed: 0, at: now.toISOString() };
    append(file, row);
    return row;
  }, { breakDeadHolder: true });
}

/** COS observes fulfillment at each check. One miss reminds, two hand to deputy, three send one OP card. */
export function observePrescription(file: string, id: string, observation: { fulfilled: boolean; result: string }, now: Date, mail: Pick<MsgStore, 'post'>): PrescriptionRow {
  if (!Number.isFinite(now.getTime())) throw new Error('Prescription observation requires a valid clock');
  if (typeof observation.result !== 'string' || !observation.result.trim()) throw new Error('Prescription observation requires a result');
  mkdirSync(dirname(file), { recursive: true });
  return withFileLockSync(`${file}.lock`, () => {
  const current = readPrescriptions(file).find(row => row.id === id);
  if (!current) throw new Error(`Unknown prescription: ${id}`);
  if (current.status === 'verified' || current.status === 'failed') return current;
  if (observation.fulfilled) {
    const row = { ...current, status: 'verified' as const, at: now.toISOString(), result: observation.result };
    append(file, row);
    return row;
  }
  const dueMs = Date.parse(current.dueAt);
  if (!Number.isFinite(dueMs)) throw new Error(`Invalid prescription deadline: ${id}`);
  if (now.getTime() <= dueMs || current.missed >= 3) return current;
  const missed = current.missed + 1;
  const to = missed === 1 ? current.owner : missed === 2 ? current.deputy : 'OP';
  const step = missed === 1 ? 'reminder' : missed === 2 ? 'deputy handoff' : 'OP escalation';
  mail.post({ from: 'COS', to, kind: 'request', intent: missed === 3 ? 'decision' : 'request',
    body: `Prescription ${id}: ${step}. Owner: ${current.owner}. Due: ${current.dueAt}. Verify: ${current.verify}. Observation: ${observation.result}`,
    refs: [`prescription:${id}`, `prescription-step:${missed}`, `causeRef:prescription:${id}:${missed}`] }, { dedupe: true });
  const row: PrescriptionRow = { ...current, status: missed >= 2 ? 'handed' : 'ongoing', missed, at: now.toISOString(), result: observation.result };
  append(file, row);
  return row;
  }, { breakDeadHolder: true });
}
