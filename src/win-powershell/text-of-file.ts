// WIN-POWERSHELL-TOOL-ASKS-LIKE-BASH — in which signs a text file of the person is written, before PowerShell reads it.
//
// 5.1 takes a text without a mark for the PC's own code page and 7 takes it for UTF-8; an old Korean PC holds both kinds, often in one folder. So the
// bytes decide: a mark at the beginning, else valid UTF-8, else the code page of this PC. The file is only read, never written again.
import { execFile } from 'node:child_process';
import { open, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import type { ReadsFiles, onlyLooks } from './reading.js';

const PIECE = 256 * 1024; // not-policy: how much is looked at in one go, so that nothing else in this program waits for it
const MOST_BYTES = 32 * 1024 * 1024; // not-policy: for one command together. A long text that is UTF-8 as far as was looked is taken for UTF-8
const MOST_MS = 500; // not-policy: for one command together. What is beyond is read as PowerShell reads it by itself, and the answer says so
const MOST_FILES = 2_000; // not-policy: more files in one command are read as they were before
const MARKS: readonly (readonly [string, string])[] = [['fffe0000', 'UTF32'], ['efbbbf', 'UTF8'], ['fffe', 'Unicode'], ['feff', 'BigEndianUnicode']];

/** What one command may still look at. */
export interface Reach { bytes: number; readonly until: number }
export const reach = (bytes = MOST_BYTES, ms = MOST_MS): Reach => ({ bytes, until: performance.now() + ms });
/** A name Windows gives to a device or a pipe: to open it can wait for ever. */
const DEVICE = /^(?:[\\/]{2}[.?][\\/])|^(?:[\\/]{2}[^\\/]+[\\/]pipe(?:[\\/]|$))|(?:^|[\\/])(?:con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])\s*(?:[.:][^\\/]*)?$/iu;

/** The name PowerShell has for it; `page` = the code page of this PC. Null: there is no such text file, PowerShell says so itself.
 *  `beyond`: it was not looked at far enough to know. */
export async function writtenIn(file: string, left: Reach = reach()): Promise<string | null> {
  if (DEVICE.test(file)) return null;
  if (left.bytes <= 0) return 'beyond';
  try { const kind = await inTime(() => signsOf(file, left), left); return kind === undefined ? 'beyond' : kind; } catch { return null; }
}

/** What `ask` says while this command may still look; undefined when the time is over first. */
async function inTime<T>(ask: () => T | Promise<T>, left: Reach): Promise<T | undefined> {
  const rest = left.until - performance.now();
  if (rest <= 0) return undefined;
  // wait-reason: a disk, a file on another computer or the registry that does not answer keeps nobody waiting: the look is over when the time is.
  let late: ReturnType<typeof setTimeout> | undefined;
  // wait-reason: the end of the time this command may look.
  const over = new Promise<undefined>((done) => { late = setTimeout(() => done(undefined), rest); });
  try { return await Promise.race([ask(), over]); } finally { clearTimeout(late); }
}

async function signsOf(file: string, left: Reach): Promise<string | null> {
  if (!(await stat(file)).isFile()) return null;
  const from = await open(file, 'r');
  try {
    const piece = Buffer.allocUnsafe(PIECE), utf8 = new TextDecoder('utf-8', { fatal: true });
    for (let at = 0; ;) {
      if (performance.now() >= left.until) return 'beyond';
      const { bytesRead: got } = left.bytes > 0 ? await from.read(piece, 0, Math.min(PIECE, left.bytes), at) : { bytesRead: 0 }, whole = left.bytes > 0;
      left.bytes -= got;
      if (at === 0) { const start = piece.subarray(0, Math.min(got, 4)).toString('hex'), mark = MARKS.find(([bytes]) => start.startsWith(bytes)); if (mark) return mark[1]; }
      try { utf8.decode(piece.subarray(0, got), { stream: got > 0 || !whole }); } catch { return 'page'; }
      if (!got) return whole || at >= 4 * PIECE ? 'UTF8' : 'beyond';
      at += got;
    }
  } finally { await from.close(); }
}

let known: Promise<number | null> | undefined;
/** The code page Windows itself uses for old texts (949 on a Korean PC). Null: it could not be asked. */
function pageOfThisPc(): Promise<number | null> {
  return known ??= new Promise((done) => {
    execFile(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe'), ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Nls\\CodePage', '/v', 'ACP'], { encoding: 'utf8', timeout: 3_000, windowsHide: true },
      (error, said) => done(error ? null : Number(/ACP\s+REG_SZ\s+(\d+)/u.exec(said)?.[1]) || null));
  });
}

/** One name behind the written paths. `star`: nothing was found for it, so it stays as it was written and PowerShell says so itself. */
interface Found { readonly path: string; readonly star?: true }
/** The files behind the written paths. A star stands in the last part alone (reading.ts); `literal` has none. */
async function filesOf(reads: ReadsFiles, cwd: string, list: (folder: string) => Promise<string[]>): Promise<Found[]> {
  return (await Promise.all(reads.paths.map(async (path): Promise<Found[]> => {
    const full = resolve(cwd, path.replace(/^~(?=[\\/])/u, () => homedir()));
    if (reads.literal || !/[*?]/u.test(path)) return [{ path: full }];
    const like = new RegExp(`^${basename(full).replace(/[.+^${}()|\\]/gu, '\\$&').replace(/\*/gu, '.*').replace(/\?/gu, '.')}$`, 'isu');
    const names = await list(dirname(full)).catch(() => []), found = names.filter((name) => like.test(name)).sort();
    return found.length ? found.map((name) => ({ path: join(dirname(full), name) })) : [{ path, star: true }];
  }))).flat();
}

// PowerShell ends a text in single quotes at five signs, not at one: ' ‘ ’ ‚ ‛. A name from the disk may hold any of them.
const quote = (path: string): string => `'${path.replace(/['‘’‚‛]/gu, '$&$&')}'`;
/** A name with such a sign, a control sign or a line break is never put into a command at all; the doubling above is the second lock. */
const strange = (path: string): boolean => /['‘’‚‛\p{C}\p{Zl}\p{Zp}]/u.test(path);

/** The looking script with the right signs for every file it reads, and what is said about them in the answer. */
export async function asWritten(look: NonNullable<ReturnType<typeof onlyLooks>>, cwd: string, version: string, ask: () => number | null | Promise<number | null> = pageOfThisPc, left = reach(), inFolder: (folder: string) => Promise<string[]> = readdir): Promise<{ readonly script: string; readonly said: readonly string[] }> {
  const said = new Map<string, string[]>();
  let page: number | null = null, asked = false;
  const nameFor = (kind: string): { name: string; words: string } => {
    if (kind !== 'page') return { name: kind, words: kind === 'UTF8' ? 'UTF-8' : kind };
    if (page === 65001) return { name: 'UTF8', words: 'UTF-8, though not all of it is UTF-8' };
    return { name: version.startsWith('5') ? 'Default' : page === null ? 'ansi' : String(page), words: `code page ${page ?? ''} of this computer, not UTF-8`.replace('  ', ' ') };
  };
  const beyond: string[] = [], unnamed: string[] = [];
  const inSigns = async ({ text, reads }: (typeof look.lines)[number][number]): Promise<string> => {
    if (!reads) return text;
    const files = await inTime(() => filesOf(reads, cwd, inFolder), left), runs: { kind: string; star?: true; files: string[] }[] = [];
    if (!files) { beyond.push(...reads.paths); return text; }
    if (files.length > MOST_FILES) { beyond.push(`${reads.paths.join(', ')} (${files.length} files)`); return text; }
    const here: [string, string][] = [], far: string[] = [];
    for (const { path, star } of files) {
      const kind = star ? null : await writtenIn(path, left), before = runs.at(-1);
      // No text file has this name: it stays in the command, where it is written, and PowerShell says what is wrong with it.
      if (kind === null) { if (before && before.star === star) before.files.push(path); else runs.push({ kind: '', ...star ? { star } : {}, files: [path] }); continue; }
      if (kind === 'page' && !asked) { page = await inTime(ask, left) ?? null; asked = true; }
      if (kind === 'beyond') far.push(basename(path)); else here.push([nameFor(kind).words, basename(path)]);
      if (before && !before.star && (before.kind === kind || !before.kind)) { before.kind = kind; before.files.push(path); } else runs.push({ kind, files: [path] });
    }
    const kinds = new Set(runs.map(({ kind }) => kind).filter(Boolean)), signs = (kind: string): string => !kind || kind === 'beyond' ? '' : ` -Encoding ${nameFor(kind).name}`;
    // Only two kinds in one command bring names of the disk into it: then none of them may hold a sign that PowerShell could read.
    const odd = kinds.size > 1 ? files.filter(({ path, star }) => !star && strange(path)) : [];
    if (odd.length) { unnamed.push(...odd.map(({ path }) => basename(path))); return text; }
    beyond.push(...far);
    for (const [words, name] of here) said.set(words, [...said.get(words) ?? [], name]);
    if (kinds.size < 2) return `${text}${signs([...kinds][0] ?? '')}`;
    // One command for each run of files, in the same order.
    return `& { ${runs.map((run) => `${reads.without} ${run.star ? '-Path' : '-LiteralPath'} ${run.files.map(quote).join(',')}${signs(run.kind)}`).join('; ')} }`;
  };
  const lines: string[] = [];
  for (const line of look.lines) { const parts: string[] = []; for (const part of line) parts.push(await inSigns(part)); lines.push(parts.join(' | ')); }
  const list = (names: readonly string[]): string => `${names.slice(0, 5).join(', ')}${names.length > 5 ? ` and ${names.length - 5} more` : ''}`;
  return { script: lines.join('\n'), said: [...[...said].map(([words, names]) => `[read as ${words}: ${list(names)}]`),
    ...unnamed.length ? [`[not looked at first, because of a sign in the name or its folder; all files of that command are read as PowerShell reads them by itself, and old Korean text may look broken: ${list(unnamed.map((name) => name.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, '?')))}]`] : [],
    ...beyond.length ? [`[too much to look at first, so read as PowerShell reads it by itself; old Korean text may look broken: ${list(beyond)}]`] : []] };
}
