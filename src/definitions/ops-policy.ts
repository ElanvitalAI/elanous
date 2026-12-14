import { fileURLToPath } from 'node:url';
import { readDefinitionYaml } from './yaml.js';
import { validAllocBudgetPolicy, type AllocBudgetPolicy } from '../allocation/alloc-events.js';

/** The two independent operating policy consumers, validated as one atomic document. */
export interface OpsPolicyPack {
  apiVersion: 'elanous.ai/ops-policy-v1';
  mailRoute: { windowMinutes: number; foldedWindowMinutes: number; selfMailMailboxKinds?: readonly string[] };
  /** MSG-LEDGER-LOCK-CONTENTION — optional; absent = the ledger-lock fallback (src/msg/ledger-lock.ts). */
  msgLedgerLock?: { walSwitchBusyMs: number; writeRetries: number; retryBaseMs: number };
  allocationBudget: AllocBudgetPolicy;
}
function validMsgLedgerLock(v: unknown): boolean {
  if (v === undefined) return true;
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  const int = (n: unknown, max: number) => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= max;
  return int(o.walSwitchBusyMs, 60_000) && int(o.writeRetries, 10) && int(o.retryBaseMs, 10_000);
}
export const OPS_POLICY_DEFAULT_PATH = fileURLToPath(new URL('../../policies/ops.yaml', import.meta.url));
export function loadOpsPolicyPack(path = process.env.ELANOUS_OPS_POLICY_PACK || OPS_POLICY_DEFAULT_PATH): OpsPolicyPack {
  const { doc } = readDefinitionYaml(path);
  if (doc.errors.length) throw new Error(`Invalid ops policy YAML: ${doc.errors.map(e => e.message).join('; ')}`);
  const v = doc.toJS() as OpsPolicyPack;
  if (!v || typeof v !== 'object' || v.apiVersion !== 'elanous.ai/ops-policy-v1' ||
      !v.mailRoute || !['windowMinutes', 'foldedWindowMinutes'].every(k => {
        const n = (v.mailRoute as unknown as Record<string, unknown>)[k];
        return typeof n === 'number' && Number.isFinite(n) && n > 0 && n <= 1440;
      }) || !validAllocBudgetPolicy(v.allocationBudget) || !validMsgLedgerLock(v.msgLedgerLock)) throw new Error('Invalid ops policy schema');
  return v;
}
