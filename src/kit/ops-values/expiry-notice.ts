// FLEET-CANDIDATES-TRUTH: a ledger value that expires goes back to the YAML default without a word. 12-22 five fleet values were due to
// expire between 21:36 and 21:59: the fleet would have shrunk by half in the night with no event and no owner asked.
// OPS-EXPIRY-ASKS: 12-23 the owner did get that letter at 09:39 for fixed_pads_max (3 → 1 at 15:39), but as information, which is consumed on
// delivery: nobody had to answer, the paid servers stood idle and no hourly record showed it. So the letter is a request with the expiry as its
// deadline, and the hourly landing audit writes one line of everything that ends within the hour or ended in the last one.
// SWITCHED-ON-ASKS: 12-23 12:00 `board.cause_first.on` ended and the switch went back to off; it has no `wider`, so nobody was asked. What is
// on now and off after its end is asked about whatever its key declares.
// 관측 = `ops_expiry` in the audit row · 판단 근거 = the registry's `wider` direction ⊕ the ledger row's until · 수복과 인계 = one request to the
// key's owner, expiry_notice_hours ahead. A new write (new rev) is a new request. Nothing is ever set again by itself.
import { loadOpsRegistry } from './reader.js';
import { requiresMoneyApproval, ruleFor, type OpsRegistry } from './index.js';
import { showRows, type ShowRow } from './door.js';

export interface NarrowingExpiry { readonly key: string; readonly rev: number; readonly owner: string; readonly value: unknown; readonly after: unknown; readonly until: string; /** on now, off after it */ readonly off: boolean }
/** One value that ends within the hour or ended in the last one. `narrower` = it goes back to less capacity (only a key with `wider` can say so). */
export interface ExpiryLine { readonly key: string; readonly value: unknown; readonly after: unknown; readonly owner: string | null; readonly until: string; readonly ended: boolean; readonly narrower: boolean }

const HOUR = 3_600_000; // not-policy: unit conversion
const isNarrower = (wider: 'up' | 'down' | undefined, value: unknown, after: unknown): boolean =>
  !!wider && typeof value === 'number' && typeof after === 'number' && (wider === 'up' ? after < value : after > value);
/** On now and off after: true → false, a number above 0 → 0, a text → none, a table or list → empty. */
const turnsOff = (value: unknown, after: unknown): boolean => {
  const on = (v: unknown) => v === true || (typeof v === 'number' && v > 0) || (typeof v === 'string' && v !== '' && v !== 'none') || (typeof v === 'object' && v !== null && Object.keys(v).length > 0);
  return on(value) && !on(after);
};

/** Pure: the values that expire within the notice window, or did in the last hour with no new write, back to a narrower default or to off. */
export function narrowingExpiries(rows: readonly ShowRow[], reg: OpsRegistry, nowMs: number): NarrowingExpiry[] {
  if (!reg.expiryNoticeHours) return [];
  return rows.flatMap(r => {
    const rule = ruleFor(reg, r.key), until = r.ledger?.until;
    if (!rule?.owner || !until) return [];
    const value = r.ledger!.value, after = r.yamlDefault, left = Date.parse(until) - nowMs;
    const off = turnsOff(value, after);
    if (left > reg.expiryNoticeHours! * HOUR || left < -HOUR || !(off || isNarrower(rule.wider, value, after))) return [];
    return [{ key: r.key, rev: r.ledger!.rev, owner: rule.owner, value, after, until, off }];
  });
}

/** Tell each owner once per write (the mail door keeps one letter per key). Returns what is due, for the caller's event. */
export function noticeNarrowingExpiries(stateRoot: string, now: Date, mail: (key: string, to: string, body: string) => boolean): Array<NarrowingExpiry & { mailed: boolean }> {
  const { reg, error } = loadOpsRegistry();
  if (!reg) {
    if (error && !error.startsWith('ENOENT:')) throw new Error(`ops-values registry: ${error}`);
    return [];
  }
  return narrowingExpiries(showRows({ stateRoot, now }).rows, reg, +now).map(e => ({ ...e, mailed: mail(`ops-expiry:${e.key}:${e.rev}`, e.owner,
    `[OPS-VALUES] ${e.key} goes back from ${e.value} to ${e.after} at ${e.until} — less capacity. Keep it: eln ops-value set '${e.key}' ${e.value} --by ${e.owner} --until <time> --why '<measured reason>'. Or let it expire.`) }));
}

/** Pure: everything that ends within the hour or ended in the last one, whatever its direction. */
export function expiryLines(rows: readonly ShowRow[], reg: OpsRegistry, nowMs: number): ExpiryLine[] {
  return rows.flatMap(r => {
    const until = r.ledger?.until, left = until ? Date.parse(until) - nowMs : NaN;
    if (!until || !(Math.abs(left) <= HOUR)) return [];
    const rule = ruleFor(reg, r.key), value = r.ledger!.value, after = r.yamlDefault ?? null;
    return [{ key: r.key, value, after, owner: rule?.owner ?? null, until, ended: left <= 0, narrower: isNarrower(rule?.wider, value, after) || turnsOff(value, after) }];
  });
}

const text = (v: unknown): string => typeof v === 'string' ? v || 'none' : v === null || v === undefined ? 'none' : JSON.stringify(v);
export type ExpiryMail = (key: string, to: string, body: string, deadlineAt: string) => boolean;
/** Ask each owner once per write (the mail door keeps one letter per key) and return the hour's lines for the caller's record. */
export function noticeExpiries(stateRoot: string, now: Date, mail: ExpiryMail): { lines: ExpiryLine[]; asked: Array<NarrowingExpiry & { mailed: boolean }> } {
  const { reg, error } = loadOpsRegistry();
  if (!reg) {
    if (error && !error.startsWith('ENOENT:')) throw new Error(`ops-values registry: ${error}`);
    return { lines: [], asked: [] };
  }
  const rows = showRows({ stateRoot, now }).rows;
  return { lines: expiryLines(rows, reg, +now), asked: narrowingExpiries(rows, reg, +now).map(e => {
    const over = Date.parse(e.until) <= +now;
    const keep = requiresMoneyApproval(ruleFor(reg, e.key)!) ? 'Only the CEO can keep it.'
      : `Keep it: eln ops-value set '${e.key}' '${text(e.value)}' --by ${e.owner} --until <time> --why '<measured reason>'. Or answer that it may end.`;
    return { ...e, mailed: mail(`ops-expiry-ask:${e.key}:${e.rev}`, e.owner,
      `[OPS-VALUES] ${e.key} ${over ? 'went' : 'goes'} back from ${text(e.value)} to ${text(e.after)} at ${e.until}: ${e.off ? 'it is switched off' : 'less capacity'}. ${keep}`, e.until) };
  }) };
}
