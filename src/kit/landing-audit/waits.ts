// kit/landing-audit/waits — LANDING-WAITS-NOT-REFUSALS: the ONE rule that says «this row is a wait, not a refusal», for both readers of
// the land ledgers (the OP landing audit · the train manager's refusal supervision). Rules = op-landing-audit.yaml `waits:`.
// 12-22 HQ: the audit's #1 was «other:hold» (32 → 56 → 79 PRs, all `hold: cheap-check-… queued`) and the train manager's #1 was
// «unclassified-refusal in-queue»: both were lines moving through a door, and they hid the real refusals behind them.
export interface WaitRule {
  readonly id: string;
  /** who runs the door these rows wait at */
  readonly owner: string;
  /** a wait older than this is handed to the owner · absent = counted only */
  readonly target_min?: number;
  /** any one matches · every field given must hold · bare = the sentence ends right after `starts` ⊕ one word (a job key with no state) */
  readonly match: readonly { readonly code?: string; readonly starts?: string; readonly ends?: string; readonly bare?: boolean }[];
}
export interface WaitPolicy { readonly rules: readonly WaitRule[]; readonly ended_by: readonly string[] }
export interface WaitDoor {
  readonly id: string; readonly owner: string; readonly count: number;
  readonly oldest: { readonly pr: number; readonly head: string; readonly min: number };
  readonly target_min: number | null; readonly over: number;
}
type Raw = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

export function parseWaits(raw: unknown): WaitPolicy {
  const d = (raw ?? {}) as Raw;
  const rules = Array.isArray(d.rules) ? d.rules as WaitRule[] : [];
  for (const r of rules) {
    if (!r.id || !r.owner || !Array.isArray(r.match) || !r.match.length || r.match.some(m => !m.code && !m.starts))
      throw new Error(`op-landing-audit: waits rule ${String(r.id)} needs id, owner and a match with code or starts`);
    if (r.target_min !== undefined && !(r.target_min > 0)) throw new Error(`op-landing-audit: waits rule ${r.id} target_min must be positive`);
  }
  return { rules, ended_by: Array.isArray(d.ended_by) ? d.ended_by.filter((x): x is string => typeof x === 'string') : [] };
}

/** The wait this reason code ⊕ sentence stands for · null = a refusal (or anything else). */
export function waitOf(code: string | null, text: string, p: WaitPolicy | undefined): WaitRule | null {
  return p?.rules.find(r => r.match.some(m => (!m.code || m.code === code) && (!m.starts || text.startsWith(m.starts)) && (!m.ends || text.endsWith(m.ends)) && (!m.bare || !text.slice(m.starts?.length ?? 0).includes(' ')))) ?? null;
}

/** The waits standing now, one line per door, longest line first. A PR@head counts once per door. It stands while its newest row is a
 *  wait inside the window; its age runs from the first row of the unbroken run (no gap longer than the window). */
export function waitDoors(rows: readonly Raw[], nowMs: number, windowMs: number, p: WaitPolicy | undefined): WaitDoor[] {
  if (!p?.rules.length) return [];
  type Item = { at: number; pr: number; head: string; rule: WaitRule | null; ends: boolean };
  const items: Item[] = [];
  for (const r of rows) {
    const at = Date.parse(str(r.at));
    if (!(at <= nowMs) || r.synthetic) continue;
    if (r.event === 'train.intake-skip' && Array.isArray(r.skipped)) {
      for (const s of r.skipped as Raw[]) if (typeof s?.pr === 'number') {
        const why = str(s.why);
        const code = str(s.reason) || (why === 'draft' || why === 'held: draft' ? 'draft' : '');
        items.push({ at, pr: s.pr, head: '', rule: waitOf(code, why, p), ends: false });
      }
      continue;
    }
    if (typeof r.pr !== 'number') continue;
    const why = str(r.why);
    const rule = waitOf(str(r.cls) || (r.event === 'train.green-intake-skip' ? why : null), why, p);
    items.push({ at, pr: r.pr, head: str(r.head).slice(0, 12), rule, ends: p.ended_by.includes(str(r.event)) });
  }
  const standing = new Map<string, { rule: WaitRule; pr: number; head: string; since: number; last: number }>();
  for (const i of items.sort((a, b) => a.at - b.at)) {
    if (i.ends) { for (const r of p.rules) standing.delete(`${r.id}|${i.pr}`); continue; }
    if (!i.rule) continue;
    const key = `${i.rule.id}|${i.pr}`; const cur = standing.get(key);
    const same = cur && i.at - cur.last <= windowMs && (!i.head || !cur.head || i.head === cur.head);
    standing.set(key, same ? { ...cur, head: cur.head || i.head, last: i.at } : { rule: i.rule, pr: i.pr, head: i.head, since: i.at, last: i.at });
  }
  const out: WaitDoor[] = [];
  for (const rule of p.rules) {
    const mine = [...standing.values()].filter(w => w.rule === rule && nowMs - w.last <= windowMs).sort((a, b) => a.since - b.since);
    if (!mine.length) continue;
    const min = (w: { since: number }) => Math.round((nowMs - w.since) / 60_000); // not-policy: unit conversion
    const target = rule.target_min ?? null;
    out.push({ id: rule.id, owner: rule.owner, count: mine.length, oldest: { pr: mine[0]!.pr, head: mine[0]!.head, min: min(mine[0]!) },
      target_min: target, over: target === null ? 0 : mine.filter(w => min(w) > target).length });
  }
  return out.sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));
}
