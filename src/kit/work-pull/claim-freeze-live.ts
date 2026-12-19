// WORK-CLAIM-FREEZE-UNTIL-PR-CLEAN — live side: the policy (work-pull.yaml new_claim_freeze ⊕ the ops-value ledger overlay) and
// `eln work freeze on|off|status` (a thin wrapper over the ONE ops-value door — every write is one audited ledger row).
// Release is manual (`eln work freeze off`); the auto-release (open PRs ≤ N · roster restore) is cell WORK-CLAIM-FREEZE-AUTO-RELEASE.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { CLAIM_FREEZE_DEFAULT, parseClaimFreeze, type ClaimFreezePolicy } from './claim-freeze.js';

export const FREEZE_FILE = 'work-pull.yaml';
export const FREEZE_KEY = { enabled: `${FREEZE_FILE}#new_claim_freeze.enabled` } as const;
const policyPath = (): string => resolve(import.meta.dir, '../../../graphs/policies', FREEZE_FILE);

/** The CLI keeps its default. A conductor supplies its state root and needs an explicit, readable switch. */
export function liveClaimFreezePolicy(): ClaimFreezePolicy;
export function liveClaimFreezePolicy(stateRoot: string): ClaimFreezePolicy | null;
export function liveClaimFreezePolicy(stateRoot?: string): ClaimFreezePolicy | null {
  try {
    const doc = parse(readFileSync(policyPath(), 'utf8'));
    const { withOpsValues } = require('../ops-values/live.js') as typeof import('../ops-values/live.js');
    const effective = withOpsValues(FREEZE_FILE, doc, stateRoot === undefined ? {} : { stateRoot, requiredKey: FREEZE_KEY.enabled });
    if (stateRoot !== undefined && typeof (effective as { new_claim_freeze?: { enabled?: unknown } } | undefined)?.new_claim_freeze?.enabled !== 'boolean') return null;
    return parseClaimFreeze(effective);
  } catch { return stateRoot === undefined ? CLAIM_FREEZE_DEFAULT : null; }
}

/** `eln work freeze on|off|status`. */
export async function runWorkFreezeCli(action: string, opts: { by?: string; why?: string; json?: boolean }, log: (line: string) => void = (l) => console.log(l)): Promise<number> {
  const by = (opts.by ?? process.env.ELANOUS_TRACK ?? 'OP').trim().toUpperCase();
  const fail = (m: string): number => { console.error(`work freeze ${action}: ${m}`); return 2; };
  if (action === 'on' || action === 'off') {
    const { setOpsValue, unsetOpsValue } = await import('../ops-values/live.js');
    const r = action === 'on'
      ? await setOpsValue({ key: FREEZE_KEY.enabled, value: 'true', by, why: opts.why ?? 'work freeze on — new cell claims stop, PR repair only (CLI)' })
      : await unsetOpsValue(FREEZE_KEY.enabled, by, opts.why ?? 'work freeze off (CLI)');
    if (!r.ok) return fail(r.error ?? 'refused');
  } else if (action !== 'status') return fail('expects on | off | status');
  const p = liveClaimFreezePolicy();
  if (opts.json) log(JSON.stringify({ enabled: p.enabled, repairLanes: p.repairLanes, adoptDraftPrs: p.adoptDraftPrs }));
  else log(p.enabled
    ? `work freeze ON — new cells not claimed · PR repair only (own WIP/PR · ${p.repairLanes.join(',')} · ownerless PR adoption${p.adoptDraftPrs ? ' incl. drafts' : ''}) · release: eln work freeze off`
    : 'work freeze OFF — normal pull');
  return 0;
}
