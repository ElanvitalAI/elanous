// FLEET-CANDIDATES-TRUTH: a ledger value that expires goes back to the YAML default without a word. 12-22 five fleet values were due to
// expire between 21:36 and 21:59: the fleet would have shrunk by half in the night with no event and no owner asked.
// OPS-EXPIRY-ASKS: 12-23 the owner did get that letter at 09:39 for fixed_pads_max (3 → 1 at 15:39), but as information, which is consumed on
// delivery: nobody had to answer, the paid servers stood idle and no hourly record showed it. So the letter is a request with the expiry as its
// deadline, and the hourly landing audit writes one line of everything that ends within the hour or ended in the last one.
// VALUE-END-IS-ASKED (12-30) made one letter for each seat of them; see endings() below.
// SWITCHED-ON-ASKS: 12-23 12:00 `board.cause_first.on` ended and the switch went back to off; it has no `wider`, so nobody was asked. What is
// on now and off after its end is asked about whatever its key declares.
// 관측 = `ops_expiry` in the audit row · 판단 근거 = the registry's `wider` direction ⊕ the ledger row's until · 수복과 인계 = one request to the
// key's owner, expiry_notice_hours ahead. A new write (new rev) is a new request. Nothing is ever set again by itself.
import { readFileSync, writeFileSync, renameSync, mkdirSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { createHash } from 'node:crypto';
import { loadOpsRegistry } from './reader.js';
import { requiresMoneyApproval, rowLive, ruleFor, standing, type OpsRegistry } from './index.js';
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

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
/** What fell because its time ended and nobody wrote it anew, a kept list that lost its paid members too: newest first. */
export function wentBack(rows: readonly ShowRow[], sinceMs: number): Array<{ key: string; value: unknown; after: unknown; until: string }> {
  return rows.flatMap(r => (r.source === 'expired' || r.ledger?.keep !== undefined) && r.ledger?.until && Date.parse(r.ledger.until) >= sinceMs && !same(r.ledger.value, r.effective)
    ? [{ key: r.key, value: r.ledger.value, after: r.effective, until: r.ledger.until }] : []).sort((a, b) => b.until.localeCompare(a.until));
}

const text = (v: unknown): string => typeof v === 'string' ? v || 'none' : v === null || v === undefined ? 'none' : JSON.stringify(v);
/** VALUE-END-IS-ASKED. 12-29 16:25 and 12-30 09:27 the two values of the relay road were asked about, one letter per key, among 59 such letters in two days: the
 *  mail door gave all of them to the chief of staff as routine, and nobody answered. At 15:00 and 15:34 both ended. Now one letter for each seat names every
 *  value of it that ends, a day before and again shortly before; it stays in the seat's own box (class `ops-value-ending` of fed-health-ledger.yaml). */
export type Stage = 'early' | 'last' | 'ended' | `over-${number}`;
export interface Ending { readonly key: string; readonly rev: number; readonly to: readonly string[]; readonly value: unknown; /** what it is after its end */ readonly after: unknown; readonly until: string; readonly stage: Stage | null; readonly kept: boolean; readonly money: boolean; readonly what: string }
export type ExpiryMail = (key: string, to: string, body: string, deadlineAt: string, informational?: boolean, urgent?: boolean) => boolean;

const SEAT_OF: Readonly<Record<string, string>> = { DIRECTOR: 'OP', CROWN: 'OP' }; // the Director reads the box OP; nobody writes to the CEO from here
/** 0 = at the end, then after two hours, after six, and once a day: how often it was said since. */
const overStage = (hours: number): Stage => `over-${hours < 2 ? 0 : hours < 6 ? 1 : 2 + Math.floor(hours / 24)}`; // not-policy: a slow rise, once a day in the end

/** Pure: every value whose end changes what runs. `stage` = what is due to be said now (null = not yet). */
export function endings(rows: readonly ShowRow[], reg: OpsRegistry, nowMs: number): Ending[] {
  return rows.flatMap(r => {
    const led = r.ledger, rule = ruleFor(reg, r.key), end = led?.until ? Date.parse(led.until) : NaN;
    if (!led || led.ends || !rule || !Number.isFinite(end)) return [];
    let next = led.keep !== undefined ? led : led.previous ?? null;
    while (next && !rowLive(next, end + 1)) next = next.previous ?? null;
    const after = next ? standing(next, end + 1) : r.yamlDefault, left = (end - nowMs) / HOUR, kept = led.keep !== undefined;
    if (same(led.value, after) && !kept || same(led.value, r.yamlDefault)) return [];
    const last = reg.expiryLastCallHours ?? 0, early = reg.expiryNoticeHours ?? 0;
    const stage: Stage | null = left <= 0 ? (kept ? overStage(-left) : left > -2 && (last || early) ? 'ended' : null) : left <= last ? 'last' : left <= early ? 'early' : null;
    const money = requiresMoneyApproval(rule) || rule.owner === 'CROWN';
    const to = [...new Set([led.by, ...(rule.owner && rule.owner !== 'CROWN' ? [rule.owner] : []), ...(/^over-[1-9]/u.test(stage ?? '') ? ['OP'] : [])].map(s => SEAT_OF[s] ?? s))];
    return stage === null && left <= 0 ? [] : [{ key: r.key, rev: led.rev, to, value: led.value, after: kept ? led.keep : after, until: led.until!, stage, kept, money, what: rule.what ?? `graphs/policies/${rule.file}` }];
  });
}

const cut = (s: string): string => s.length > 90 ? `${s.slice(0, 87)}…` : s; // not-policy: one line for one value
/** The commands of the letter, whole, for its first value: each is one the write door takes (scene VALUE-KEPT-UNTIL-ANSWERED runs them). */
function answers(by: string, all: readonly Ending[], nowMs: number): string[] {
  const e = all.find(x => !x.money), past = !!e && Date.parse(e.until) <= nowMs, why = `--by ${by} --why '<reason>'`;
  const one = e && `'${e.key}'`, set = e && `eln ops-value set ${one} '${text(e.value).replaceAll("'", "'\\''")}' ${why}`;
  return [...(e ? [`Keep: ${set} --until 24h (or any later time).`, past && !e.kept ? 'Let go: nothing to do, it has ended.' : past ? `Let go: eln ops-value unset ${one} ${why}` : `Let go: ${set} --until ${e.until} --ends`] : []),
    ...(all.some(x => x.money) ? ['«Only the CEO can keep it» needs his words in --why, and --by DIRECTOR.'] : [])];
}
/** Pure: the letter for one seat. */
export function endingLetter(to: string, all: readonly Ending[], nowMs: number): string {
  const over = all.some(e => e.kept && Date.parse(e.until) <= nowMs), lines = all.map((e, i) => {
    const past = Date.parse(e.until) <= nowMs, then = e.kept ? `${past ? 'it stays' : 'then it stays'} at ${cut(text(e.after))} until you answer` : `${past ? 'it went' : 'it goes'} to ${cut(text(e.after))} by itself`;
    return `${i + 1}. ${e.key} = ${cut(text(e.value))} · ${past ? 'ended' : 'ends'} ${e.until} · ${then}${e.money ? ' · only the CEO can keep it' : ''} · read by: ${e.what}`;
  });
  return [`[OPS-VALUES] ${all.length} value${all.length === 1 ? '' : 's'} ${over ? 'past the end and still without an answer, or ending' : all.every(e => Date.parse(e.until) <= nowMs) ? 'ended' : 'will end'}. Each needs your answer: keep or let go.`, ...lines,
...answers(to, all, nowMs)].join('\n');
}

interface Told { told: Record<string, string> }
/** Say to each seat once per write and stage what ends, in one letter, and return the hour's lines for the caller's record. A letter that was not taken is tried again. */
export function noticeExpiries(stateRoot: string, now: Date, mail: ExpiryMail): { lines: ExpiryLine[]; asked: Array<Ending & { mailed: boolean }> } {
  const { reg, error } = loadOpsRegistry();
  if (!reg) {
    if (error && !error.startsWith('ENOENT:')) throw new Error(`ops-values registry: ${error}`);
    return { lines: [], asked: [] };
  }
  const rows = showRows({ stateRoot, now }).rows, all = endings(rows, reg, +now), asked: Array<Ending & { mailed: boolean }> = [];
  const file = join(stateRoot, 'ops-values', 'ending-letters.json');
  let book: Told = { told: {} };
  try { book = JSON.parse(readFileSync(file, 'utf8')) as Told; } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
  const id = (e: Ending, to: string, stage: Stage) => JSON.stringify([e.key, e.rev, to, stage]);
  const soon = ((reg.expiryNoticeHours ?? 0) + (reg.expiryGatherHours ?? 0)) * HOUR;
  for (const to of [...new Set(all.flatMap(e => e.to))].sort()) {
    const mine = all.filter(e => e.to.includes(to)), due = mine.filter(e => e.stage && !book.told[id(e, to, e.stage)]);
    if (!due.length) continue;
    // What ends soon after goes along, so that a seat is not asked every hour.
    const along = mine.filter(e => !e.stage && Date.parse(e.until) - +now <= soon && !book.told[id(e, to, 'early')]), letter = [...due, ...along].sort((a, b) => a.until.localeCompare(b.until) || a.key.localeCompare(b.key));
    const ids = letter.map(e => id(e, to, e.stage ?? 'early')), urgent = due.some(e => e.stage !== 'early');
    const mailed = mail(`ops-value-ending:${to}:${createHash('sha256').update(ids.join()).digest('hex').slice(0, 24)}`, to, endingLetter(to, letter, +now),
      new Date(Math.max(+now + HOUR, Date.parse(letter[0]!.until))).toISOString(), false, urgent);
    if (mailed) {
      for (const one of ids) book.told[one] = now.toISOString();
      const still = new Set(rows.flatMap(r => r.ledger ? [`${r.key}\n${r.ledger.rev}`] : [])); // a new write makes the old answers worthless
      book.told = Object.fromEntries(Object.entries(book.told).filter(([k]) => { const [key, rev] = JSON.parse(k) as [string, number]; return still.has(`${key}\n${rev}`); }));
      mkdirSync(dirname(file), { recursive: true }); const tmp = `${file}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify(book)); renameSync(tmp, file);
    }
    asked.push(...letter.map(e => ({ ...e, mailed })));
  }
  announceAlarms(stateRoot, reg, mail, book.told);
  return { lines: expiryLines(rows, reg, +now), asked };
}

// The cursor advances only past complete lines, and never past a failed delivery. Stable mail
// keys also make replay safe if the process dies between delivery and saving the cursor.
function announceAlarms(root: string, reg: OpsRegistry, mail: ExpiryMail, told: Readonly<Record<string, string>>): void {
  if (!reg.alarmFile) return;
  const file = isAbsolute(reg.alarmFile) ? reg.alarmFile : join(root, reg.alarmFile);
  const stateFile = join(root, 'ops-values', 'alarm-mail.json');
  let state: { offset: number; identity: string } = { offset: 0, identity: '' };
  try { state = JSON.parse(readFileSync(stateFile, 'utf8')); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
  const save = () => { mkdirSync(dirname(stateFile), { recursive: true }); const tmp = `${stateFile}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify(state)); renameSync(tmp, stateFile); };
  let data: Buffer, identity: string;
  try { const st = statSync(file); identity = `${st.dev}:${st.ino}`; data = readFileSync(file); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return; throw e; }
  if (state.identity !== identity || state.offset > data.length) { state.identity = identity; state.offset = 0; }
  for (;;) {
    const end = data.indexOf(10, state.offset); if (end < 0) break;
    const line = data.subarray(state.offset, end).toString('utf8');
    let event: { id?: string; key?: string; cause?: string; before?: unknown; after?: unknown; beforeBy?: string | null; afterBy?: string | null; until?: string | null } | null = null;
    try { event = JSON.parse(line); } catch { /* skip corrupt lines */ }
    if (event && typeof event.id === 'string' && typeof event.key === 'string' && typeof event.beforeBy === 'string' && event.beforeBy && ['expired', 'removed', 'replaced'].includes(event.cause ?? '')) { // «ending-soon» is said by the one letter above
      const said = event.cause === 'expired' && Object.keys(told).some(k => { const [key, , , stage] = JSON.parse(k) as string[]; return key === event!.key && stage === 'ended'; });
      if (!said && event.beforeBy !== event.afterBy) {
        const key = `ops-alarm:${createHash('sha256').update(event.id).digest('hex')}`;
        const body = `[OPS-VALUES] ${event.key}: ${event.cause}; ${text(event.before)} → ${text(event.after)}; new writer: ${text(event.afterBy)}.`;
        try { if (!mail(key, event.beforeBy, body, event.until ?? new Date().toISOString(), true)) break; } catch { break; }
      }
    }
    state.offset = end + 1; save();
  }
}
