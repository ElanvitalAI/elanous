// ELS-SLOW-LINE-LATEST-FRAME: pace the full-screen els app to the line its terminal is really on.
// The kernel, sshd and TCP hold ~130 KB that stdout's own back-pressure never shows, so frames queued there reach the person
// many seconds late. Each write therefore ends with a status question (DSR «ESC[5n»); the terminal answers «ESC[0n» only after
// it has drawn everything before it. Until then only the row being typed in may still go out, and the next write is the difference to the newest frame.
// Observe: `els line` (waiting bytes · answer time · key→screen). Judge: answer time against policy. Recover: a terminal that
// never answers, or stops answering, is painted without pacing.
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { policiesDir } from '../kit/ops-values/reader.js';
import { SIDEBAR_COLS } from './attach-view.js';

const ASK = '\u001b[5n';
const ANSWER = '\u001b[0n';
const FIELDS = ['first_answer_ms', 'lost_answer_ms', 'write_target_ms', 'min_write_bytes', 'fast_write_bytes', 'quiet_refresh_ms', 'typing_ms', 'echo_ms', 'esc_ms', 'publish_ms'] as const;
export type SlowLinePolicy = Record<typeof FIELDS[number], number> & { enabled: boolean };
export function loadSlowLinePolicy(raw = parse(readFileSync(join(policiesDir(), 'els-slow-line.yaml'), 'utf8'))): SlowLinePolicy {
  if (raw?.version !== 1 || typeof raw.enabled !== 'boolean') throw new Error('Invalid els slow-line policy');
  const out = { enabled: raw.enabled } as SlowLinePolicy;
  for (const key of FIELDS) {
    if (!Number.isSafeInteger(raw[key]) || !Number.isSafeInteger(raw.limits?.[key])) throw new Error(`Invalid els slow-line policy field ${key}`);
    out[key] = Math.max(1, Math.min(raw[key], raw.limits[key]));
  }
  return out;
}

export interface LineStats {
  readonly answers: boolean; readonly slow: boolean; readonly waitingBytes: number; readonly waitingMs: number; readonly writeBytes: number | null;
  readonly answerMs: { p50: number; p90: number } | null; readonly keyToScreenMs: { p50: number; p90: number; max: number; n: number } | null;
  /** Typed characters whose arrival on screen could not be confirmed (a password, a hidden cursor, a row that also changes by itself). */
  readonly unseenKeys: number;
}
export interface LineDeps {
  readonly policy: SlowLinePolicy;
  readonly now?: () => number;
  readonly setTimer?: (run: () => void, ms: number) => () => void;
  /** slow ↔ fast changed, or an answer was given up on. */
  readonly onChange?: (event: 'slow' | 'fast' | 'answer-lost', stats: LineStats) => void;
}
const quantile = (values: readonly number[], at: number): number => Math.round([...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * at))]!);
const keep = (values: number[], value: number): void => { values.push(value); if (values.length > 200) values.shift(); };

/** A row whose change nobody waits for: only the side list left of the divider, or a few cells (a spinner, a clock). */
function isQuiet(before: string, after: string): boolean {
  const at = after.indexOf('│'), from = before.indexOf('│');
  if (at > 0 && from > 0 && after.slice(at) === before.slice(from) && Bun.stringWidth(Bun.stripANSI(after.slice(0, at))) === SIDEBAR_COLS) return true;
  let head = 0, tail = 0;
  while (head < after.length && before[head] === after[head]) head++;
  while (tail < Math.min(before.length, after.length) - head && before.at(-1 - tail) === after.at(-1 - tail)) tail++;
  return Math.max(before.length, after.length) - head - tail < 5;
}

/** Where a frame leaves the visible cursor, from 0. */
export type Cursor = { readonly row: number; readonly col: number } | undefined;
/** The row as terminal cells: a wide character fills its first cell, the next one is empty text. */
const cells = (row: string): string[] => [...Bun.stripANSI(row)].flatMap((char) => { const width = Bun.stringWidth(char); return width === 0 ? [] : width === 2 ? [char, ''] : [char]; });

export type SlowLine = ReturnType<typeof createSlowLine>;
export function createSlowLine(deps: LineDeps) {
  const { policy } = deps, now = deps.now ?? Date.now;
  const setTimer = deps.setTimer ?? ((run, ms) => { const handle = setTimeout(run, ms); handle.unref?.(); return () => clearTimeout(handle); });
  let flush = (): void => {};
  let cancelWake: (() => void) | undefined, wakeAt = Infinity;
  const asked: { at: number; bytes: number; keys: number[] }[] = []; // writes the terminal has not confirmed, oldest first
  let answers = false, room = Infinity, express = false;
  let bulkAt = -Infinity, lastKey = -Infinity;
  // The start of an answer that may still be coming. `given` characters of it already went to the app, because they looked like a lone Esc.
  let held = '', given = 0, cancelHeld: (() => void) | undefined;
  // Typed characters on their way to the screen: `row` is set once a frame confirms the character (see `confirmKeys`).
  let keysOut: { at: number; char: string; row?: number; col?: number }[] = [], unseen = 0, strayAt = -Infinity, picked: readonly number[] = [];
  const waits: number[] = [], shown: number[] = [], rowSentAt: number[] = [], aloneAt: number[] = [];
  let settled: (() => void) | undefined, cursor: Cursor;
  const waitingBytes = (): number => asked.reduce((sum, one) => sum + one.bytes, 0);
  const dropKeys = (gone: (key: typeof keysOut[number]) => boolean): void => { const left = keysOut.filter((key) => !gone(key)); unseen += keysOut.length - left.length; keysOut = left; };
  const typedNow = (text: string): void => {
    lastKey = now();
    const chars = [...text];
    if (chars.length <= 8 && chars.every((char) => char > ' ' && char !== '\u007f')) for (const char of chars) keysOut.push({ at: lastKey, char });
    else dropKeys((key) => key.row === undefined);                 // Enter, an arrow, a paste: what follows is no plain echo
  };
  /** A typed character counts as shown only when it fills the blank cell the cursor stood on, the cursor moved right by exactly its
   *  width, and the pane's text before it stayed. Any other change there is not the key's doing for sure: the waiting keys are called
   *  not measured, and so are new ones until the place has been still for a while. */
  const confirmKeys = (before: readonly string[] | undefined, after: readonly string[], from: Cursor, to: Cursor): void => {
    dropKeys((key) => key.row === undefined && now() - key.at > policy.lost_answer_ms);
    // Confirmed in a frame that was not sent yet, and gone from the newest one: no write will ever show it.
    dropKeys((key) => key.row !== undefined && cells(after[key.row] ?? '')[key.col!] !== key.char);
    const waiting = keysOut.filter((key) => key.row === undefined);
    const stray = (): void => { strayAt = now(); dropKeys((key) => key.row === undefined); };
    if (!from || !to || !before) { if (from || to || waiting.length) stray(); return; }
    const old = cells(before[from.row] ?? ''), fresh = cells(after[from.row] ?? '');
    const start = old.lastIndexOf('│', from.col - 1) + 1;
    if (old.slice(start, from.col).join('\0') !== fresh.slice(start, from.col).join('\0')) return stray();
    if (from.row === to.row && from.col === to.col) { if ((old[from.col] ?? ' ') !== (fresh[from.col] ?? ' ')) stray(); return; }
    if (from.row !== to.row || now() - strayAt < policy.quiet_refresh_ms) return stray();
    let col = from.col;
    const shownNow: typeof keysOut = [];
    for (const key of waiting) {
      if (col >= to.col) break;
      const width = Bun.stringWidth(key.char);
      if (fresh[col] !== key.char || old.slice(col, col + width).some((cell) => cell !== ' ')) return stray();
      shownNow.push({ ...key, row: from.row, col }); col += width;
    }
    if (col !== to.col) return stray();
    keysOut = [...keysOut.filter((key) => key.row !== undefined), ...shownNow, ...waiting.slice(shownNow.length)];
  };
  /** The row a person types in: the cursor's, or (an app that draws its own cursor) the changed row that was still the longest without a key. */
  const typedRow = (changed: readonly number[], cursorRow: number): number | undefined => cursorRow >= 0 ? cursorRow
    : typing() ? changed.filter((row) => now() - (aloneAt[row] ?? -Infinity) >= policy.quiet_refresh_ms).sort((a, b) => (aloneAt[a] ?? 0) - (aloneAt[b] ?? 0))[0] : undefined;
  const typing = (): boolean => now() - lastKey < policy.typing_ms;
  const stats = (): LineStats => ({ answers, slow: room !== Infinity, waitingBytes: waitingBytes(), waitingMs: asked[0] ? now() - asked[0].at : 0, writeBytes: room === Infinity ? null : room,
    answerMs: waits.length ? { p50: quantile(waits, .5), p90: quantile(waits, .9) } : null,
    keyToScreenMs: shown.length ? { p50: quantile(shown, .5), p90: quantile(shown, .9), max: Math.round(Math.max(...shown)), n: shown.length } : null, unseenKeys: unseen });
  const wake = (ms: number): void => {
    const at = now() + ms;
    if (cancelWake && wakeAt <= at) return;
    cancelWake?.(); wakeAt = at;
    cancelWake = setTimer(() => { cancelWake = undefined; flush(); }, Math.max(1, ms));
  };
  const answered = (): void => {
    const one = asked.shift();
    if (!one) return;
    const ms = now() - one.at, sent = one.bytes, wasSlow = room !== Infinity;
    answers = true;
    keep(waits, ms);
    for (const key of one.keys) keep(shown, now() - key);
    const target = Math.min(...waits) + policy.write_target_ms;
    if (ms > target) room = Math.max(policy.min_write_bytes, Math.floor(Math.min(room, sent) / 2));
    else if (sent >= room * 0.7) { room *= 2; if (room >= policy.fast_write_bytes) room = Infinity; }
    if (wasSlow !== (room !== Infinity)) deps.onChange?.(wasSlow ? 'fast' : 'slow', stats());
    if (!asked.length) settled?.();
    flush();
  };
  return {
    stats,
    publishMs: policy.publish_ms,
    onFlush(run: () => void): void { flush = run; },
    /** Every frame, sent or not: which rows change by themselves? A row that changes only just after a key is where the person types. */
    seen(before: readonly string[] | undefined, after: readonly string[], to: Cursor): void {
      confirmKeys(before, after, cursor, to);
      cursor = to;
      if (now() - lastKey < policy.echo_ms) return;
      for (let row = 0; row < after.length; row++) if (before?.[row] !== after[row]) aloneAt[row] = now();
    },
    /** May a write go out now? If false, a timer or the terminal's answer calls flush. */
    ready(): boolean {
      express = false;
      const first = asked[0];
      if (!first) {
        // Between two bulk writes the line stays free, so a key and its echo have nothing to wait behind.
        const free = room !== Infinity && typing() ? policy.typing_ms - (now() - bulkAt) : 0;
        if (free > 0) wake(free);
        express = free > 0;
        return true;
      }
      const waited = now() - first.at, limit = answers ? policy.lost_answer_ms : policy.first_answer_ms;
      if (waited >= limit) {
        if (answers) { unseen += asked.reduce((sum, one) => sum + one.keys.length, 0); asked.length = 0; answers = false; room = Infinity; deps.onChange?.('answer-lost', stats()); }
        return true;
      }
      wake(limit - waited);
      return express = answers && typing() && waitingBytes() < policy.min_write_bytes * 2;
    },
    /** Which of the changed rows go into this write: the cursor's row, then the rows longest without an update; quiet rows wait.
     *  While someone types the write stays small, so the next key never waits behind a big one. */
    pick(changed: readonly number[], before: readonly string[], after: readonly string[], cursorRow: number): number[] {
      const rows = this.choose(changed, before, after, cursorRow);
      picked = rows;
      return rows;
    },
    choose(changed: readonly number[], before: readonly string[], after: readonly string[], cursorRow: number): number[] {
      if (room === Infinity && !express) return [...changed];
      const quiet = new Set(changed.filter((row) => row !== cursorRow && isQuiet(before[row] ?? '', after[row] ?? '')));
      const typed = typedRow(changed, cursorRow);
      const take = (row: number): number => { rowSentAt[row] = now(); return row; };
      if (express) return changed.filter((row) => row === typed).map(take);
      // A quiet row waits its own few seconds, then stands in line like any other: it is late, never forgotten.
      const rest = (row: number): number => quiet.has(row) && row !== typed ? policy.quiet_refresh_ms - (now() - (rowSentAt[row] ?? -Infinity)) : 0;
      const age = (row: number): number => row === typed ? -1 : rowSentAt[row] ?? 0;
      const queue = changed.filter((row) => rest(row) <= 0).sort((a, b) => age(a) - age(b));
      for (const row of changed) if (rest(row) > 0) wake(rest(row));
      bulkAt = now();
      const out: number[] = [];
      let size = 0;
      const most = typing() ? Math.min(room, policy.min_write_bytes) : room;
      for (const row of queue) {
        size += Buffer.byteLength(after[row] ?? '');
        if (out.length && size > most) break;
        out.push(take(row));
      }
      return out;
    },
    /** Is this only the typed row passing an unanswered write? Then a write without that row is not worth sending. */
    passing: (): boolean => express,
    /** Account for one write and return the question to append to it. A terminal that never answered is asked once. */
    sent(text: string): string {
      const bytes = Buffer.byteLength(text);
      const carried = (key: typeof keysOut[number]): boolean => key.row !== undefined && picked.includes(key.row);
      if (asked.length && !answers) { asked[0]!.bytes += bytes; dropKeys(carried); return ''; }   // no answer tells when this one is drawn
      asked.push({ at: now(), bytes, keys: keysOut.filter(carried).map((key) => key.at) });
      keysOut = keysOut.filter((key) => !carried(key)); picked = [];
      return ASK;
    },
    /** Keys on their way to the app: the terminal's answers are taken out, everything else is returned unchanged. */
    keys(text: string, late: (text: string) => void): string {
      cancelHeld?.(); cancelHeld = undefined;
      const was = held, had = given; held = ''; given = 0;
      const parts = (was + text).split(ANSWER);
      const waiting = asked[0];
      if (asked.length >= parts.length && waiting) {
        // An answer is still due and these bytes may be its start. A lone Esc looks the same, and Esc is the key people cancel with: it is
        // held for esc_ms at most, then goes to the app, and the rest of an answer that comes after all is still taken out. Longer starts
        // are no key, so they wait for their rest as long as the answer itself may take.
        const last = parts.at(-1)!, tail = /\u001b(?:\[0?)?$/.exec(last)?.[0];
        if (tail) {
          held = tail; parts[parts.length - 1] = last.slice(0, -tail.length);
          if (tail === was + text) given = had;
          const left = (answers ? policy.lost_answer_ms : policy.first_answer_ms) - (now() - waiting.at);
          const onlyEsc = tail === '\u001b';
          cancelHeld = setTimer(() => {
            const rest = held.slice(given);
            // «[» typed after an Esc that already went out: hand it over and forget, or the next typed bytes could be eaten.
            if (onlyEsc) given = 1; else { held = ''; given = 0; }
            if (rest) { typedNow(rest); late(rest); }
          }, onlyEsc || given ? policy.esc_ms : Math.max(policy.esc_ms, left));
        }
      }
      // What was held and turned out not to be an answer. An Esc before an ordinary key stays a key of its own, as the terminal sent it.
      if (was && held !== was + text && parts[0]!.startsWith(was)) {
        const own = was.slice(had);
        if (had || (was === '\u001b' && !/^[[O]/.test(parts[0]!.slice(1)))) { parts[0] = parts[0]!.slice(was.length); if (own) { typedNow(own); late(own); } }
      }
      const rest = parts.join('');
      if (rest) typedNow(rest);
      for (let i = 1; i < parts.length; i++) answered();
      return rest;
    },
    /** Before the terminal goes back to the shell: a late answer would be typed into it. */
    settle(ms: number): Promise<void> {
      return !answers || !asked.length ? Promise.resolve() : new Promise((resolve) => { const cancel = setTimer(resolve, ms); settled = () => { cancel(); resolve(); }; });
    },
  };
}

/** The pacer for one attached screen, or undefined (off, or an unreadable policy): els must open either way. */
export function openSlowLine(log: (event: string, data: Record<string, unknown>) => void, load = loadSlowLinePolicy): SlowLine | undefined {
  try {
    const policy = load();
    return policy.enabled ? createSlowLine({ policy, onChange: (event, stats) => log(`line-${event}`, { ...stats }) }) : undefined;
  } catch (error) { log('line-policy-invalid', { error: error instanceof Error ? error.message : String(error) }); return undefined; }
}

/** `els line`: every attached screen of this els keeps its own small file; a dead process's file is dropped on read. */
const lineDir = (root: string): string => join(root, 'els', 'line');
export function publishLine(root: string, line: SlowLine, label: string, onFail: (error: unknown) => void): () => void {
  const file = join(lineDir(root), `${process.pid}.json`);
  let failed = false;
  const save = (): void => {
    try { mkdirSync(lineDir(root), { recursive: true, mode: 0o700 }); writeFileSync(`${file}.tmp`, JSON.stringify({ pid: process.pid, label, at: Date.now(), ...line.stats() }), { mode: 0o600 }); renameSync(`${file}.tmp`, file); } catch (error) { if (!failed) onFail(error); failed = true; } // measuring never stops the screen
  };
  save();
  const timer = setInterval(save, line.publishMs); timer.unref?.();
  return () => { clearInterval(timer); try { rmSync(file, { force: true }); } catch (error) { if (!failed) onFail(error); } }; // nor does it stop the exit
}
export type PublishedLine = LineStats & { pid: number; label: string; at: number };
export function readLines(root: string, alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; } }): PublishedLine[] {
  let names: string[];
  try { names = readdirSync(lineDir(root)).filter((name) => name.endsWith('.json')); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  return names.flatMap((name) => {
    const file = join(lineDir(root), name);
    if (!alive(Number(name.slice(0, -5)))) { rmSync(file, { force: true }); return []; }
    try { return [JSON.parse(readFileSync(file, 'utf8')) as PublishedLine]; } catch { return []; }
  });
}
export function lineText(rows: readonly PublishedLine[]): string {
  if (!rows.length) return 'No els screen is attached.';
  return rows.map((row) => `${row.label} (pid ${row.pid}): ${!row.answers ? 'terminal does not answer · not paced' : row.slow ? 'slow line' : 'fast line'} · waiting ${row.waitingBytes} bytes, ${row.waitingMs} ms` +
    `${row.answerMs ? ` · answer ${row.answerMs.p50} ms (p90 ${row.answerMs.p90})` : ''}` +
    `${row.keyToScreenMs ? ` · key to screen ${row.keyToScreenMs.p50} ms (p90 ${row.keyToScreenMs.p90}, max ${row.keyToScreenMs.max}, ${row.keyToScreenMs.n} characters)` : ' · key to screen not measured'}${row.unseenKeys ? ` · ${row.unseenKeys} characters not confirmed` : ''}`).join('\n');
}
