// SAVED-WORK-STAYS-WHOLE: the roll-up of the store that holds the saved work of every server.
//
// S: each fetch leaves one pack; many packs make every fetch slow, so small ones are put together and the old ones go.
// C: `git repack -l` leaves out what the borrowed repository (HQ's own) also holds, and then deletes the pack that had it. When HQ's repository lets such an object
//    go, a name of the store points to nothing, and git then refuses every fetch from every server (12-29 01:44: three names, 14 hours, no saved work taken in).
// A: this one joins the packs itself. Everything the old packs hold is in the new one, borrowed or not; that is compared object by object before the old ones step aside,
//    the names are read once more after it, and only then do the old ones go. While they step aside no fetch runs (one lock); joining, the long part, stops nobody.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { acquireLockSync } from '../../storage/file-lock.js';

const ENDINGS = ['.idx', '.pack', '.rev', '.bitmap', '.promisor'];
const MAX = 1024 * 1024 * 1024; // not-policy: room for one answer of git
export const storeLock = (store: string): string => join(store, 'packs.lock');
const git = (store: string, args: readonly string[], input?: string) => spawnSync('git', ['--git-dir', store, ...args], { encoding: 'utf8', maxBuffer: MAX, ...(input === undefined ? {} : { input }), env: { ...process.env, GIT_NO_LAZY_FETCH: '1' } });

/** The small packs, as many as together outweigh the next one twice; one that a fetch still holds (.keep) is left alone. */
export function packsToJoin(packs: readonly { readonly name: string; readonly bytes: number }[]): string[] {
  const by = [...packs].sort((a, b) => a.bytes - b.bytes);
  let sum = 0, end = 0;
  by.forEach((p, i) => { if (i && p.bytes < 2 * sum) end = i + 1; sum += p.bytes; });
  return by.slice(0, end).map(p => p.name);
}

/** The names of the store whose object cannot be read. null = git gave no answer. */
export function brokenNames(store: string, under?: string): { ref: string; head: string }[] | null {
  const names = git(store, ['for-each-ref', '--format=%(objectname) %(refname)', ...(under ? [under] : [])]);
  if (names.status !== 0) return null;
  if (!names.stdout.trim()) return [];
  const read = git(store, ['cat-file', '--batch-check=%(objecttype) %(rest)'], names.stdout);
  if (read.status !== 0) return null;
  const heads = new Map(names.stdout.trim().split('\n').map(l => [l.slice(41), l.slice(0, 40)] as const));
  const answers = read.stdout.trimEnd().split('\n');
  if (answers.length !== heads.size) return null;
  return [...heads].flatMap(([ref, head], i) => / missing$/.test(answers[i]!) ? [{ ref, head }] : []);
}

/** The sorted object names of a pack, straight from its index (version 2, SHA-1). */
function objectsOf(idx: string): Buffer | null {
  const b = readFileSync(idx);
  if (b.length < 1032 || b.readUInt32BE(0) !== 0xff744f63 || b.readUInt32BE(4) !== 2) return null;
  return b.subarray(1032, 1032 + 20 * b.readUInt32BE(1028));
}
function holdsAll(all: Buffer, some: Buffer): boolean {
  let at = 0;
  for (let i = 0; i < some.length; i += 20) {   // both are sorted: each name is looked for behind the one before it
    let low = at, high = all.length / 20;
    while (low < high) { const mid = (low + high) >>> 1; if (some.compare(all, mid * 20, mid * 20 + 20, i, i + 20) > 0) low = mid + 1; else high = mid; }
    if (low * 20 >= all.length || some.compare(all, low * 20, low * 20 + 20, i, i + 20) !== 0) return false;
    at = low;
  }
  return true;
}

// ── the one lock ────────────────────────────────────────────────────────────────────────────────────────────────────
// Fetches may run beside each other (a server that is being taken back waits for nobody); the short moment in which packs step aside is alone.
const FETCHING = 'fetching-';
let turn = 0;
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code !== 'ESRCH'; } };
export const packsStepAside = (store: string): boolean => {
  try { return alive(Number.parseInt(readFileSync(storeLock(store), 'utf8'), 10)); } catch { return false; }
};
export function fetchMark(store: string): () => void {
  const mark = join(store, `${FETCHING}${process.pid}-${++turn}`);
  try { writeFileSync(mark, ''); } catch { /* a store that cannot be written says so in the fetch */ }
  return () => rmSync(mark, { force: true });
}
const fetching = (store: string): boolean => readdirSync(store).some(f => {
  if (!f.startsWith(FETCHING)) return false;
  if (alive(Number.parseInt(f.slice(FETCHING.length), 10))) return true;
  rmSync(join(store, f), { force: true });
  return false;
});
/** Runs `step` while no fetch runs. false = the fetches never left a gap. */
function alone(store: string, step: () => void, waitMs: number): boolean {
  for (const end = Date.now() + waitMs; ;) {
    const free = acquireLockSync(storeLock(store), { breakDeadHolder: true });
    try { if (!fetching(store)) { step(); return true; } } finally { free(); }
    if (Date.now() >= end) return false;
    Bun.sleepSync(250); // wait-reason: a fetch ends by itself within its own time limit
  }
}

const GAP_MS = 10 * 60_000; // not-policy: the new pack is ready; the next roll-up starts over when no gap came
const DEAD_MS = 60 * 60_000; // not-policy: a fetch of this store is ended after seconds; an hour later nobody writes its files
/** What a fetch that was cut off left: its unfinished files, and its mark on a finished pack (which would keep that pack out of every roll-up). */
export function clearCutFetches(store: string, now = Date.now()): number {
  const dir = join(store, 'objects', 'pack');
  let gone = 0;
  for (const f of readdirSync(dir)) {
    const at = join(dir, f), mark = f.endsWith('.keep');
    if (!mark && !/^tmp_(pack|idx|rev)_/.test(f)) continue;
    try {
      if (now - statSync(at).mtimeMs < DEAD_MS) continue;
      if (mark) { const pid = /^fetch-pack (\d+) on /.exec(readFileSync(at, 'utf8'))?.[1]; if (!pid || alive(Number(pid))) continue; }   // a mark set by hand stays
      rmSync(at, { force: true }); gone++;
    } catch { /* its owner took it away */ }
  }
  return gone;
}
/** A fetch that was cut off while it wrote a name leaves `<name>.lock`; git then refuses that name for ever. */
export function clearOldNameLocks(store: string, prefix: string, now = Date.now()): number {
  const root = join(store, prefix);
  if (!existsSync(root)) return 0;
  return readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(f => f.endsWith('.lock')).filter(f => {
    try { if (now - statSync(join(root, f)).mtimeMs < DEAD_MS) return false; rmSync(join(root, f)); return true; } catch { return false; }
  }).length;
}

/** Small fetches leave single object files. They go into one pack, and leave only when that pack is seen to hold them: `git prune-packed` would also drop one that
 *  only HQ's repository has in a pack. */
function packSingles(store: string, dir: string): string | null {
  const objects = join(store, 'objects');
  const singles = readdirSync(objects).filter(d => /^[0-9a-f]{2}$/.test(d)).flatMap(d => readdirSync(join(objects, d)).filter(f => /^[0-9a-f]{38}$/.test(f)).map(f => d + f)).sort();
  if (!singles.length) return null;
  const made = git(store, ['pack-objects', '-q', join(dir, 'pack')], `${singles.join('\n')}\n`), id = made.stdout.trim();
  if (made.status !== 0 || !/^[0-9a-f]{40}$/.test(id)) return `single objects: ${made.stderr.trim().slice(-200) || `exit ${made.status}`}`;
  const has = objectsOf(join(dir, `pack-${id}.idx`));
  if (!has || !holdsAll(has, Buffer.from(singles.join(''), 'hex'))) return 'the pack of the single objects does not hold all of them';
  for (const o of singles) rmSync(join(objects, o.slice(0, 2), o.slice(2)), { force: true });
  return null;
}

/** A pack that git still writes has another name (`.tmp-<pid>-pack-…`), and is gone a moment later. */
const FINISHED = /^pack-[0-9a-f]{40,64}\.pack$/;
export function joinPacks(store: string, gapMs = GAP_MS): { joined: number } | { left: string } {
  const dir = join(store, 'objects', 'pack'), aside = join(store, 'packs-aside');
  // One that died in the middle left its old packs here: they are put back before anything else.
  if (existsSync(aside)) { for (const f of readdirSync(aside)) if (existsSync(join(dir, f))) rmSync(join(aside, f), { force: true }); else renameSync(join(aside, f), join(dir, f)); }
  clearCutFetches(store);
  const singles = packSingles(store, dir);
  if (singles) return { left: singles };
  const files = new Set(readdirSync(dir));
  const free = [...files].filter(f => FINISHED.test(f) && files.has(f.replace(/\.pack$/, '.idx')) && !files.has(f.replace(/\.pack$/, '.keep'))).map(name => ({ name, bytes: statSync(join(dir, name)).size }));
  const old = packsToJoin(free);
  if (old.length < 2) return { joined: 0 };
  const made = git(store, ['-c', 'pack.threads=2', 'pack-objects', '-q', '--stdin-packs', '--delta-base-offset', join(dir, 'pack')], `${old.join('\n')}\n`);
  const id = made.stdout.trim();
  if (made.status !== 0 || !/^[0-9a-f]{40,64}$/.test(id)) return { left: `pack-objects: ${made.stderr.trim().slice(-200) || `exit ${made.status}`}` };
  const fresh = `pack-${id}`, going = old.map(f => f.slice(0, -'.pack'.length)).filter(f => f !== fresh);
  const has = objectsOf(join(dir, `${fresh}.idx`));
  if (!has) return { left: 'the new pack cannot be read' };
  for (const f of going) {
    const held = objectsOf(join(dir, `${f}.idx`));
    if (!held || !holdsAll(has, held)) return { left: `the new pack does not hold all of ${f}` };
  }
  const before = brokenNames(store);
  if (!before) return { left: 'the names cannot be read' };
  const stepped = alone(store, () => {
    mkdirSync(aside, { recursive: true });
    // the index over all packs names the old ones, so it goes first
    for (const f of readdirSync(dir)) if (f.startsWith('multi-pack-index')) rmSync(join(dir, f), { force: true });
    for (const f of going) if (!existsSync(join(dir, `${f}.keep`))) for (const e of ENDINGS) if (existsSync(join(dir, f + e))) renameSync(join(dir, f + e), join(aside, f + e));
  }, gapMs);
  if (!stepped) return { left: 'no moment without a fetch' };
  const after = brokenNames(store), known = new Set(before.map(x => x.ref));
  if (!after || after.some(x => !known.has(x.ref))) {
    for (const f of readdirSync(aside)) renameSync(join(aside, f), join(dir, f));
    return { left: 'a name was not readable without the old packs: they are back' };
  }
  rmSync(aside, { recursive: true, force: true });
  git(store, ['multi-pack-index', 'write']);
  return { joined: going.length };
}

// ── the names in one file ───────────────────────────────────────────────────────────────────────────────────────────
// NAMES-IN-ONE-FILE: each name was a small file of its own and git never put them together (12-31: 49,285 files; a look over all of them took 10 to 30 s of
// waiting). `git pack-refs` writes them into one file. The full list with every commit is written first and compared after; a name that differs is put back
// from it and reported. Nothing is removed, no name changes.
const LISTS = /^names-before-.*\.txt$/, LISTS_KEPT = 3; // not-policy: the ways back that stay beside the store
const MS_HOUR = 3_600_000; // not-policy: an hour in ms
/** From 02:30 to 07:00 in Seoul headquarters cuts and publishes a version. */
export const quietTime = (now: Date): boolean => { const h = (now.getTime() / MS_HOUR + 9) % 24; return h >= 2.5 && h < 7; }; // not-policy: the hours of the cut and the release
/** Another program that must not wait for this: a land, an install, a release. null = the list of programs could not be read, and that is no «nothing runs». */
export function busyWith(list = () => spawnSync('ps', ['-axo', 'command='], { encoding: 'utf8', maxBuffer: MAX })): string | null {
  const r = list();
  if (r.status !== 0 || !r.stdout.trim()) return null;
  return /\b(pr land|land train|self[- ]update|release run|release install)\b/u.exec(r.stdout)?.[1] ?? '';
}
/** How many names are still a file of their own. */
export function looseNames(store: string): number {
  const root = join(store, 'refs');
  return existsSync(root) ? readdirSync(root, { recursive: true, withFileTypes: true }).filter(f => f.isFile() && !f.name.endsWith('.lock')).length : 0;
}
const namesOf = (store: string): Map<string, string> | null => {
  const r = git(store, ['for-each-ref', '--format=%(objectname) %(refname)']);
  return r.status === 0 ? new Map(r.stdout.trim().split('\n').filter(Boolean).map(l => [l.slice(41), l.slice(0, 40)] as const)) : null;
};
export interface PackedNames { names: number; loose: { before: number; after: number }; ms: number; list: string; /** put back from the list */ restored: string[]; /** still not as before */ wrong: string[] }
export function packNames(store: string, o: { waitMs?: number; now?: Date; busy?: () => string | null; /** the packing itself */ pack?: (store: string) => { status: number | null; stderr: string } } = {}): PackedNames | { left: string } {
  const now = o.now ?? new Date();
  if (quietTime(now)) return { left: 'a version is cut and published from 02:30 to 07:00' };
  const busy = (o.busy ?? busyWith)();
  if (busy !== '') return { left: busy === null ? 'the list of running programs could not be read' : `«${busy}» runs` };
  let r: PackedNames | { left: string } = { left: 'no moment without a fetch' };
  alone(store, () => {
    const before = namesOf(store);
    if (!before) { r = { left: 'the names cannot be read' }; return; }
    const list = `names-before-${now.toISOString().replace(/[:.]/gu, '-')}.txt`, at = join(store, list), text = [...before].map(([ref, id]) => `${id} ${ref}\n`).join('');
    writeFileSync(`${at}.part`, text, { flush: true }); renameSync(`${at}.part`, at);
    if (readFileSync(at, 'utf8') !== text) { r = { left: 'the list of names was not written whole' }; return; }
    const loose = looseNames(store), start = Date.now();
    const made = (o.pack ?? (s => git(s, ['pack-refs', '--all'])))(store), ms = Date.now() - start;
    const differs = (): string[] | null => { const after = namesOf(store); return after && [...new Set([...before.keys(), ...after.keys()])].filter(ref => before.get(ref) !== after.get(ref)).sort(); };
    // A name with nothing in it can hide the whole list from git: what differs is then read from the list, name by name.
    const wrong = differs() ?? [...before.keys()].filter(ref => git(store, ['rev-parse', '--verify', '-q', ref]).stdout.trim() !== before.get(ref));
    if (wrong.length) git(store, ['update-ref', '--stdin'], wrong.filter(ref => before.has(ref)).map(ref => `update ${ref} ${before.get(ref)}\n`).join(''));
    const still = wrong.length ? differs() ?? wrong : [];
    r = made.status !== 0 && !wrong.length ? { left: `pack-refs: ${made.stderr.trim().slice(-200) || `exit ${made.status}`}` }
      : { names: before.size, loose: { before: loose, after: looseNames(store) }, ms, list, restored: wrong.filter(ref => !still.includes(ref)), wrong: still };
    for (const old of readdirSync(store).filter(f => LISTS.test(f)).sort().slice(0, -LISTS_KEPT)) rmSync(join(store, old), { force: true });
  }, o.waitMs ?? GAP_MS);
  return r;
}

if (import.meta.main && process.argv[2] === '--names') {
  // One round by hand, also on a copy of the store: `eln node-script src/kit/fleet-conductor/checkpoint-roll-up.ts --names <store>`
  const r = packNames(process.argv[3]!);
  console.log(JSON.stringify(r)); if ('left' in r || r.wrong.length) process.exitCode = 1;
} else if (import.meta.main) {
  const [store, mark, namesFrom] = process.argv.slice(2);
  try {
    const r = joinPacks(store!);
    if ('left' in r) { process.stderr.write(`${r.left}\n`); process.exitCode = 1; }
    if (Number(namesFrom) > 0 && looseNames(store!) >= Number(namesFrom)) writeFileSync(join(store!, 'names.json'), `${JSON.stringify({ at: new Date().toISOString(), ...packNames(store!) })}\n`);
  } finally { rmSync(mark!, { force: true }); }
}
