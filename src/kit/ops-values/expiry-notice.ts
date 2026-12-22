// FLEET-CANDIDATES-TRUTH: a ledger value that expires goes back to the YAML default without a word. 12-22 five fleet values were due to
// expire between 21:36 and 21:59: the fleet would have shrunk by half in the night with no event and no owner asked.
// 관측 = the `ops-expiry` event · 판단 근거 = the registry's `wider` direction ⊕ the ledger row's until · 수복과 인계 = one mail to the key's
// owner, expiry_notice_hours ahead, with the command that keeps the value. A new write (new rev) is a new notice.
import { loadOpsRegistry } from './reader.js';
import { ruleFor, type OpsRegistry } from './index.js';
import { showRows, type ShowRow } from './door.js';

export interface NarrowingExpiry { readonly key: string; readonly rev: number; readonly owner: string; readonly value: number; readonly after: number; readonly until: string }

/** Pure: the live values that expire within the notice window back to a narrower default. */
export function narrowingExpiries(rows: readonly ShowRow[], reg: OpsRegistry, nowMs: number): NarrowingExpiry[] {
  if (!reg.expiryNoticeHours) return [];
  return rows.flatMap(r => {
    const rule = ruleFor(reg, r.key), until = r.ledger?.until;
    if (!rule?.wider || !rule.owner || !until || r.source !== 'ledger') return [];
    const value = r.effective, after = r.yamlDefault;
    if (typeof value !== 'number' || typeof after !== 'number' || Date.parse(until) - nowMs > reg.expiryNoticeHours! * 3_600_000) return [];
    return (rule.wider === 'up' ? after < value : after > value) ? [{ key: r.key, rev: r.ledger.rev, owner: rule.owner, value, after, until }] : [];
  });
}

/** Tell each owner once per write (the mail door keeps one letter per key). Returns what is due, for the caller's event. */
export function noticeNarrowingExpiries(stateRoot: string, now: Date, mail: (key: string, to: string, body: string) => boolean): Array<NarrowingExpiry & { mailed: boolean }> {
  const { reg } = loadOpsRegistry();
  if (!reg) return [];
  return narrowingExpiries(showRows({ stateRoot, now }).rows, reg, +now).map(e => ({ ...e, mailed: mail(`ops-expiry:${e.key}:${e.rev}`, e.owner,
    `[OPS-VALUES] ${e.key} goes back from ${e.value} to ${e.after} at ${e.until} — less capacity. Keep it: eln ops-value set '${e.key}' ${e.value} --by ${e.owner} --until <time> --why '<measured reason>'. Or let it expire.`) }));
}
