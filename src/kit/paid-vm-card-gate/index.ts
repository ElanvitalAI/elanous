// GUARDIAN-PAID-VM-CARD-GATE — when the guardian may raise a paid-VM card to OP (OPS-RULES «유료 VM 증설 판단» · OP 12-19).
//
// S: 12-19 «[수호자 → OP · 유료 VM 판단]» reached OP dozens of times (three «증설 안 함» answers · COS bundled nine) with idle hands > 0.
// C: idle hands next to ready cells is an assignment problem (DSP); the card fired on every hour key with no persistence or day cap.
// A: graphs/policies/guardian-paid-vm-card.yaml (⊕ the ops-value ledger overlay) → idle hands > idle_hands_max = DSP signal · a VM card
//    only when idle ≤ idle_hands_max ∧ ready > ready_min held ≥ sustain_min (first-seen in the guardian state) · ≤ per_day_max per KST day.
// 세 얼굴: 관측 = guardian cases (`paid-escalate` · `assign-signal`) ⊕ `eln ops-value show` · 판단 근거 = this file's pure gate ⊕ the YAML ·
//          수복과 인계 = the DSP signal (배정) · the VM card stays OP's call.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { withOpsValues } from '../ops-values/live.js';

export const PAID_VM_CARD_FILE = 'guardian-paid-vm-card.yaml';
export interface PaidVmCardGate {
  readonly idleHandsMax: number;
  readonly readyMin: number;
  readonly sustainMin: number;
  readonly perDayMax: number;
  readonly assignSignalEveryMin: number;
}
/** Fallback when the YAML is missing or a field is malformed — the same numbers as the shipped YAML (OPS-RULES 12-19). */
export const PAID_VM_CARD_FALLBACK: PaidVmCardGate = { idleHandsMax: 0, readyMin: 200, sustainMin: 30, perDayMax: 1, assignSignalEveryMin: 60 };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const int = (v: unknown, d: number): number => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : d);

export function parsePaidVmCardGate(doc: unknown): PaidVmCardGate {
  const r = isObj(doc) && isObj(doc.paid_vm_card) ? doc.paid_vm_card : {};
  const f = PAID_VM_CARD_FALLBACK;
  return { idleHandsMax: int(r.idle_hands_max, f.idleHandsMax), readyMin: int(r.ready_min, f.readyMin), sustainMin: int(r.sustain_min, f.sustainMin),
    perDayMax: int(r.per_day_max, f.perDayMax), assignSignalEveryMin: int(r.assign_signal_every_min, f.assignSignalEveryMin) };
}

const repoRoot = (): string => resolve(import.meta.dir, '../../..');
/** The live gate: repo YAML ⊕ the ops-value ledger overlay. Never throws (unreadable = fallback). */
export function loadPaidVmCardGate(opts: { root?: string; overlay?: (doc: unknown) => unknown } = {}): PaidVmCardGate {
  try {
    const doc = parse(readFileSync(join(opts.root ?? repoRoot(), 'graphs', 'policies', PAID_VM_CARD_FILE), 'utf8')) as unknown;
    return parsePaidVmCardGate((opts.overlay ?? ((d) => withOpsValues(PAID_VM_CARD_FILE, d)))(doc));
  } catch { return PAID_VM_CARD_FALLBACK; }
}

/** KST calendar day (the day cap counts in the HQ's day). */
export const kstDay = (now: Date): string => new Date(now.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);

export const SINCE_KEY = 'paid-vm-cond-since';
export const DAY_KEY = 'paid-vm-card-day';
export const DAY_N_KEY = 'paid-vm-card-day-n';

/** Sustain step: records/clears the first-seen time in `sent` and says whether the VM condition held long enough. */
export function sustained(sent: Record<string, string>, cond: boolean, now: Date, gate: PaidVmCardGate): { ok: boolean; heldMin: number } {
  if (!cond) { delete sent[SINCE_KEY]; return { ok: false, heldMin: 0 }; }
  const since = sent[SINCE_KEY] && Number.isFinite(Date.parse(sent[SINCE_KEY]!)) ? Date.parse(sent[SINCE_KEY]!) : (sent[SINCE_KEY] = now.toISOString(), now.getTime());
  const heldMin = (now.getTime() - since) / 60_000;
  return { ok: heldMin >= gate.sustainMin, heldMin };
}

/** Day cap: cards already sent this KST day. */
export function dayCount(sent: Record<string, string>, now: Date): number {
  return sent[DAY_KEY] === kstDay(now) ? Number(sent[DAY_N_KEY] ?? 0) || 0 : 0;
}
export function countCard(sent: Record<string, string>, now: Date): void {
  const n = dayCount(sent, now) + 1; sent[DAY_KEY] = kstDay(now); sent[DAY_N_KEY] = String(n);
}
