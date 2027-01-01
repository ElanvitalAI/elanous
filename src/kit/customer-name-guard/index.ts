// kit/customer-name-guard — no customer name lands on main (CUSTOMER-NAME-SCRUB).
// S: a squash landing used the branch's commit messages, and two lines naming a customer are now in main's history for good (no
//    history rewrite). More customer-related PRs wait in the queue.
// C: the names themselves must not be in git (the list is a customer list), and only the land train sees every car before merge.
// Q: can main's message never carry a branch's commit text, and the train hold just the car whose PR title · added diff lines name a
//    customer — from a list kept outside git — and say why without repeating the name?
// A: the denylist is a plain file outside the repo (`<stateRoot>/land-graph/customer-names.txt` · source of truth = the customer
//    artifacts bucket · `#` comments) · `scanForNames` matches case-insensitively (Latin names on word boundaries, Hangul names keep
//    their particles) and reports «customer #k» (the list index), never the name · `cachedNameGuard` = the land veto port, one scan
//    per head (cache on disk) · vetoFor → «customer-name: …» → the car waits; the fix = rename the title / a new commit that drops the
//    added line (no history rewrite). Main's squash message is written by the train (squash-message.ts), never the branch commits.
// 세 얼굴: 관측 = the hold reason on the car (where · customer #k) ⊕ the cache file per head / 판단 근거 = the out-of-git list ⊕ what
//          lands (title · added lines · the train-written message) / 수복과 인계 = the author renames the title or pushes a new commit
//          (never a force push); a list that is missing or unreadable is answered by its last good copy, and without a copy holds nothing
//          (never a stop of every car). A mark beside the list says that one was read here once: with the mark, and neither list nor copy, the
//          list is «lost» (lost.ts tells the OP seat once a day), landings go on and nothing goes public. No mark = this install has no list.
//          What could not be read is «not found out», never «clean»: it is counted by day in not-found-out.json.
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type NameHit = { readonly where: 'title' | 'diff'; readonly label: string };

export function parseDenylist(text: string): string[] {
  return text.split(/\r?\n/u).map(l => l.trim()).filter(l => l && !l.startsWith('#'));
}

/** The short forms of each listed name, from a line `# short: ab, ab2` right under it. An older version reads that line as a remark. They
 *  are for the public copy only: inside the house a short form is an everyday word, and it holds no landing. */
export function shortForms(text: string): string[][] {
  const forms: string[][] = [];
  for (const line of text.split(/\r?\n/u).map(l => l.trim()).filter(Boolean)) {
    if (!line.startsWith('#')) { forms.push([]); continue; }
    const said = /^#\s*short:(.*)$/iu.exec(line);
    if (said) forms.at(-1)?.push(...said[1]!.split(',').map(form => form.trim()).filter(Boolean));
  }
  return forms;
}

type Note = (event: string, data: Record<string, string>) => void;
// This folder also runs by itself, out of a git archive: callers inside the program hand in the log.
const toStderr: Note = (event, data) => console.error(`customer-name-guard ${event} ${JSON.stringify(data)}`);
const told = new Set<string>();
/** The listed names. A list that was read and names somebody leaves a copy beside it (owner only); the copy answers while the list is
 *  missing or unreadable, and says so once per process and reason. null = neither can be read. An empty list is an answer: nobody. */
export function readNames(listPath: string, note: Note = toStderr): string[] | null {
  const text = readList(listPath, note);
  return text === null ? null : parseDenylist(text);
}

function readList(listPath: string, note: Note): string | null {
  const copy = `${listPath}.last-good`;
  try {
    const text = readFileSync(listPath, 'utf8'), names = parseDenylist(text);
    // not UTF-8: the names would be other names
    if (text.includes('\uFFFD')) throw Object.assign(new Error('not UTF-8'), { code: 'not-utf8' });
    if (names.length) { keepCopy(copy, text, note); keepCopy(markOf(listPath), MARK, note); }
    return text;
  } catch (e) {
    const why = String((e as NodeJS.ErrnoException).code ?? 'unreadable');
    let kept: string | null = null;
    try { kept = readFileSync(copy, 'utf8'); } catch { /* no copy yet */ }
    const names = kept === null ? null : parseDenylist(kept);
    const said = `${listPath} ${why} ${names !== null}`;
    if (names?.length) keepCopy(markOf(listPath), MARK, note);
    if (!told.has(said)) { told.add(said); note(names ? 'last-good-copy-used' : 'names-not-readable', { why }); }
    return kept;
  }
}

const MARK = 'A list of customer names was read here once.\n';
const markOf = (listPath: string): string => `${listPath}.was-read`;
/** What is known about the list: read (itself or its copy) · lost (there was one, or one that nobody can read) · none (this install has no list). */
export function nameList(listPath: string, note: Note = toStderr): { state: 'read'; names: string[]; short: string[][] } | { state: 'lost' | 'none' } {
  const text = readList(listPath, note);
  if (text !== null) return { state: 'read', names: parseDenylist(text), short: shortForms(text) };
  return { state: [listPath, `${listPath}.last-good`, markOf(listPath)].some(there) ? 'lost' : 'none' };
}
/** Only «no such file» is absence. A place that cannot be looked at may hold a list. */
function there(path: string): boolean {
  try { statSync(path); return true; } catch (e) { return !['ENOENT', 'ENOTDIR'].includes(String((e as NodeJS.ErrnoException).code)); }
}

/** Counts, by day, the pull requests whose title or lines could not be read: one line in the log for each, and the landing goes on. */
export function notFoundOut(cacheDir: string, car: { number: number; head: string }, what: 'title' | 'lines', note: Note = toStderr, now = new Date()): void {
  const path = join(cacheDir, '..', 'not-found-out.json'), day = now.toISOString().slice(0, 10), key = `${car.number}-${car.head.slice(0, 12)} ${what}`; // not-policy: a date and the short form of a commit
  try {
    let days: Record<string, string[]> = {};
    try { days = (JSON.parse(readFileSync(path, 'utf8')) as { days: Record<string, string[]> }).days ?? {}; } catch { /* the first one */ }
    if (days[day]?.includes(key)) return;
    note('not-found-out', { pr: String(car.number), what });
    days[day] = [...days[day] ?? [], key];
    const kept = Object.fromEntries(Object.entries(days).sort(([a], [b]) => a.localeCompare(b)).slice(-14)); // not-policy: two weeks can be compared
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(`${path}.${process.pid}`, JSON.stringify({ days: kept })); renameSync(`${path}.${process.pid}`, path);
  } catch (e) { note('not-counted', { pr: String(car.number), why: String((e as NodeJS.ErrnoException).code ?? 'error') }); }
}

function keepCopy(copy: string, text: string, note: Note): void {
  try { if (readFileSync(copy, 'utf8') === text) return; } catch { /* first copy */ }
  const tmp = `${copy}.${process.pid}`;
  try { writeFileSync(tmp, text, { mode: 0o600, flag: 'wx' }); renameSync(tmp, copy); }
  catch (e) { rmSync(tmp, { force: true }); note('last-good-copy-not-written', { why: String((e as NodeJS.ErrnoException).code ?? 'error') }); }
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
function matcher(name: string, flags = 'iu'): RegExp {
  const body = name.normalize('NFC').split(/\s+/u).map(escape).join('\\s+');
  const latinEnd = /[\p{Script=Latin}\p{N}]$/u.test(name.normalize('NFC'));
  return new RegExp(`(?<![\\p{L}\\p{N}])${body}${latinEnd ? '(?![\\p{L}\\p{N}])' : ''}`, flags);
}

/** A short form counts exactly as it is written in the list: in the other case the same letters are often the name of a variable. */
export function holdsShortForm(text: string, form: string): boolean {
  return matcher(form, 'u').test(text.normalize('NFC'));
}

/** Where each listed name appears (first place per name: PR title → added lines). Labels are list indexes. Branch commit messages
 *  are not scanned: the train writes main's squash message itself (squash-message.ts), so they never land. */
export function scanForNames(text: { title: string; added: readonly string[] }, names: readonly string[]): NameHit[] {
  const hits: NameHit[] = [];
  const added = text.added.filter(l => l.startsWith('+') && !l.startsWith('+++')).join('\n').normalize('NFC'), title = text.title.normalize('NFC'); // a Mac may write é or 가 in parts
  names.forEach((name, i) => {
    const re = matcher(name);
    const where = re.test(title) ? 'title' : re.test(added) ? 'diff' : null;
    if (where) hits.push({ where, label: `customer #${i + 1}` });
  });
  return hits;
}

/** The text with every listed name replaced by its label (`customer #k`): for text that leaves HQ. */
export function maskNames(text: string, names: readonly string[]): string {
  const whole = text.normalize('NFC');
  if (!names.some(name => matcher(name).test(whole))) return text;
  return names.reduce((out, name, i) => out.replace(matcher(name, 'giu'), `[customer #${i + 1}]`), whole);
}
/** The same for the short forms of each name, exactly as they are written in the list. */
export function maskShortForms(text: string, short: readonly (readonly string[])[]): string {
  return short.reduce((out, forms, i) => forms.reduce((said, form) => holdsShortForm(said, form) ? said.normalize('NFC').replace(matcher(form, 'gu'), `[customer #${i + 1}]`) : said, out), text);
}

type Car = { number: number; head: string; title: string };
/** The land veto port: null = clean (or no names to be had) · else the hold reason. `read` = the car's added diff lines, scanned once per
 *  head; the title is read every time, so a corrected title lets the car go. */
export function cachedNameGuard(o: { listPath: string; cacheDir: string; read: (pr: Car) => { added: readonly string[] } | null; note?: Note }) {
  return (pr: Car): string | null => {
    const names = readNames(o.listPath, o.note);
    if (!names?.length) return null;
    const titled = scanForNames({ title: pr.title, added: [] }, names);
    const file = join(o.cacheDir, `${pr.number}-${pr.head}.json`);
    let hits: NameHit[] | null = null;
    try { hits = JSON.parse(readFileSync(file, 'utf8')) as NameHit[]; } catch { /* not scanned yet */ }
    if (hits?.some(h => h.where === 'title')) hits = null; // an older scan: the title hid what the lines say
    if (!hits) {
      let body: ReturnType<typeof o.read> = null;
      try { body = o.read(pr); } catch { /* not found out: what the title says stands */ }
      if (!body) notFoundOut(o.cacheDir, pr, 'lines', o.note);
      // unreadable head: the next tick scans again (never cached)
      hits = body ? scanForNames({ title: '', added: body.added }, names) : [];
      if (body) try { mkdirSync(o.cacheDir, { recursive: true }); writeFileSync(file, JSON.stringify(hits)); } catch { /* cache is an optimisation */ }
    }
    const all = [...titled, ...hits.filter(h => !titled.some(t => t.label === h.label))];
    return all.length ? `customer-name: ${all.map(h => `${h.where} ${h.label}`).join(' · ')} — rename the PR title / drop the name from the added lines (a new commit · no history rewrite)` : null;
  };
}
