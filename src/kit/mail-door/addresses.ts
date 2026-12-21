// kit/mail-door · address book — «who answers this address?» (MAIL-DEAD-ADDRESS-GUARD · CEO 11-29 16:0x «RES 가 없지 않나요?»).
//
// S: a hand waited ✋ on «RES 의 영수 회신» — no RES seat exists (resources = the guardian loop agent · pregate receipts are
//    written by the tool). 11-29: 11 mails to RES and 3 to REL sat unread. The seat registry still lists RES/REL els panes
//    that are gone, so the entrance's live probe said «live» and the dormant reroute never ran.
// C: a sender must learn at the door that nobody answers — not two hours later from a silent box.
// A: ONE table (addresses.yaml · data) read by the msg store's write path: `answer: none` refuses a seat's own post with a
//    guide (automatic doors' mail goes to the row's `automation` reader) · `forward: X` moves every post to X. The verdict is
//    the table row only — never the body. The same rows answer «is this waited-on party missing?» (fed snapshot).
// 세 얼굴: 관측 = `forwarded-from:<address>` ref on the stored row ⊕ the refusal text the sender sees · 판단 근거 = the
// address row (built-in ⊕ `<state>/msg/mail-addresses.yaml`) · 수복과 인계 = the guide names the answering party; a revived
// seat is one override row (`answer: seat`).
import { organId } from '../../loop-agent/organ-id.js';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';

export const BUILTIN_MAIL_ADDRESSES_FILE = join(import.meta.dir, 'addresses.yaml');
export const FORWARDED_FROM_REF = 'forwarded-from:';

export interface AddressRow {
  readonly address: string;
  /** none = nobody answers (refuse a seat's post · automation → `automation`) · forward = every post → `forward`. */
  readonly answer: 'none' | 'forward';
  readonly forward?: string;
  readonly automation?: string;
  readonly guide: string;
  readonly passKinds: readonly string[];
}
export interface MailAddressBook { readonly rows: ReadonlyMap<string, AddressRow>; readonly fallback: string; readonly problems: readonly string[] }

export type AddressVerdict =
  | { readonly action: 'pass' }
  | { readonly action: 'forward'; readonly to: string; readonly note: string }
  | { readonly action: 'refuse'; readonly guide: string };

/** A post refused at the door: nobody answers `address`. `guide` says where to go instead. */
export class DeadAddressError extends Error {
  readonly address: string;
  readonly guide: string;
  constructor(address: string, guide: string) {
    super(`no one answers ${address} — not sent. ${guide}`);
    this.name = 'DeadAddressError';
    this.address = address;
    this.guide = guide;
  }
}

const addr = (v: unknown): string => (typeof v === 'string' ? organId(v) : '');
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});

/** Parse the table (merged object). Malformed rows are dropped (fail toward «deliver as addressed»). Pure. */
export function mailAddressBookFrom(raw: unknown): MailAddressBook {
  const o = obj(raw);
  const problems: string[] = [];
  const rows = new Map<string, AddressRow>();
  for (const [key, value] of Object.entries(obj(o.addresses))) {
    const address = addr(key);
    const r = obj(value);
    const answer = typeof r.answer === 'string' ? r.answer.trim().toLowerCase() : '';
    const forward = addr(r.forward);
    const automation = addr(r.automation);
    const guide = typeof r.guide === 'string' ? r.guide.trim() : '';
    const passKinds = Array.isArray(r.passKinds) ? r.passKinds.filter((k): k is string => typeof k === 'string').map((k) => k.trim().toLowerCase()).filter(Boolean) : [];
    if (!address || answer === 'seat') continue; // `answer: seat` = a revived seat (override removes the row)
    if (forward && forward !== address) { rows.set(address, { address, answer: 'forward', forward, guide: guide || `${address} 는 옛 주소다 — --to ${forward}`, passKinds }); continue; }
    if (answer === 'none' && guide) { rows.set(address, { address, answer: 'none', ...(automation && automation !== address ? { automation } : {}), guide, passKinds }); continue; }
    problems.push(`address ${address}: needs forward: <address> or answer: none with a guide`);
  }
  return { rows, fallback: addr(o.fallback) || 'OP', problems };
}

export function mailAddressesOverrideFile(): string {
  try {
    const { elanousStateRoot } = require('../../autopilot/state-paths.js') as typeof import('../../autopilot/state-paths.js');
    return join(elanousStateRoot(), 'msg', 'mail-addresses.yaml');
  } catch { return ''; }
}

const mtime = (file: string): number | null => { if (!file) return null; try { return statSync(file).mtimeMs; } catch { return null; } };
const cache = new Map<string, { stamp: string; book: MailAddressBook }>();

/** The book in force: built-in ⊕ override (each address the override names replaces its row). Never throws. */
export function readMailAddressBook(files: readonly string[] = [BUILTIN_MAIL_ADDRESSES_FILE, mailAddressesOverrideFile()]): MailAddressBook {
  const present = files.filter((f) => mtime(f) !== null);
  const stamp = present.map((f) => `${f}@${mtime(f)}`).join('|');
  const key = files.join('|');
  const hit = cache.get(key);
  if (hit && hit.stamp === stamp) return hit.book;
  // Each file's rows are parsed on their own: a later file's VALID row replaces the earlier one, `answer: seat` removes it,
  // and a malformed row is reported and leaves the earlier (built-in) row in force — a broken override never opens a guard.
  const rows = new Map<string, AddressRow>();
  let fallback = 'OP';
  const problems: string[] = [];
  for (const file of present) {
    try {
      const o = obj(parseYaml(readFileSync(file, 'utf8')));
      const one = mailAddressBookFrom(o);
      problems.push(...one.problems.map((p) => `${file}: ${p}`));
      for (const key of Object.keys(obj(o.addresses))) {
        const address = addr(key);
        const row = one.rows.get(address);
        if (row) rows.set(address, row);
        else if (typeof obj(obj(o.addresses)[key]).answer === 'string' && String(obj(obj(o.addresses)[key]).answer).trim().toLowerCase() === 'seat') rows.delete(address);
      }
      if (o.fallback !== undefined && addr(o.fallback)) fallback = addr(o.fallback);
    } catch (error) { problems.push(`${file}: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`); }
  }
  const book: MailAddressBook = { rows, fallback, problems };
  cache.set(key, { stamp, book });
  return book;
}

export interface AddressPost {
  readonly from: string;
  readonly to: string;
  readonly kind?: string | null;
  /** A seat's own post through a sender entrance (`eln msg post` · MsgPost) with no automatic door — the one that is refused. */
  readonly seatTurn: boolean;
}

/** Pure: what the door does with one post. A forward never goes back to the sender (→ fallback; the fallback is the sender
 *  too → refuse a seat · deliver an automatic door's mail as addressed). */
export function addressVerdict(book: MailAddressBook, p: AddressPost): AddressVerdict {
  const to = addr(p.to);
  const from = addr(p.from);
  const row = book.rows.get(to);
  if (!row) return { action: 'pass' };
  if (row.passKinds.includes((p.kind ?? '').trim().toLowerCase())) return { action: 'pass' };
  // ALIAS-OWNER-WAKE (12-10): a demoted body posting to its OWN old address (SILENCE-WATCH → SILENCE-WATCH incidents · AUD → AUD)
  // is still an alias post — it goes to the owner; before, `from === to` passed it and the box only grew (nobody reads it).
  if (row.answer === 'forward' && row.forward && from === to) return { action: 'forward', to: row.forward, note: `${to} → ${row.forward} (${row.guide})` };
  if (from === to) return { action: 'pass' };
  const notSender = (t: string | undefined): string | null => (t && t !== from ? t : book.fallback !== from ? book.fallback : null);
  // An alias always goes to its declared reader — even when that reader is the sender (GUARDIAN → WATCHERS-CHECK = GUARDIAN's own box).
  if (row.answer === 'forward' && row.forward) return { action: 'forward', to: row.forward, note: `${to} → ${row.forward} (${row.guide})` };
  if (p.seatTurn) return { action: 'refuse', guide: row.guide };
  const target = notSender(row.automation);
  return target ? { action: 'forward', to: target, note: `nobody answers ${to} — automatic mail → ${target}` } : { action: 'pass' };
}

/** «Nobody answers here» by the book (a forward row has an answering party, so it is not missing). */
export function addressHasNoAnswer(book: MailAddressBook, address: string): AddressRow | null {
  const row = book.rows.get(addr(address));
  return row && row.answer === 'none' ? row : null;
}

// DSP-RENAME (대표 12-01 10:5x «HAND-STEWARD 도 바로 처분») — the forward rows are THE alias table for old names: every reader of
// old ledger rows (a sender's trust · an agent's unread backlog · a steward's unanswered ask · a stage-ledger actor · a machine
// sender list) asks here instead of carrying the old name in its own list or agent.yaml `voices:`. Nothing writes an old name.

/** Old addresses whose forward row ends at `address` (follows forward chains · ≤ 8 hops). Pure over the book. */
export function oldAddressesOf(address: string, book: MailAddressBook = readMailAddressBook()): string[] {
  const target = addr(address);
  if (!target) return [];
  return [...book.rows.values()].filter((r) => r.answer === 'forward' && currentAddressOf(r.address, book) === target && r.address !== target).map((r) => r.address).sort();
}

/** The address an old one forwards to (forward chain · ≤ 8 hops) — itself when it is no forward row. */
export function currentAddressOf(address: string, book: MailAddressBook = readMailAddressBook()): string {
  let cur = addr(address);
  for (let i = 0; i < 8; i++) {
    const row = book.rows.get(cur);
    if (!row || row.answer !== 'forward' || !row.forward || row.forward === cur) break;
    cur = row.forward;
  }
  return cur;
}

/** `list` ⊕ every old address that forwards to one of its members (order kept · no duplicates). */
export function withOldAddresses(list: readonly string[], book: MailAddressBook = readMailAddressBook()): string[] {
  const out = list.map(addr).filter(Boolean);
  for (const a of [...out]) for (const old of oldAddressesOf(a, book)) if (!out.includes(old)) out.push(old);
  return out;
}
