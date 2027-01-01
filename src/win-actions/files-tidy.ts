// «Tidy my Downloads»: a plan, the moves of that plan, and the way back. Only files that lie directly in the chosen folder are moved.
// A folder in it (an unpacked program, a project, an album) is one thing of the person: it is never opened.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { spawnWindowsPowerShell } from '../platform/win-powershell-child.cjs';

type PlannedFile = { path: string; name: string; size: number; mtimeMs: number; modified: string; kind: string; destination: string; duplicate: boolean };
type Plan = { planId: string; root: string; files: PlannedFile[] };
type Stays = 'unfinished download' | 'hidden or system file' | 'shortcut or link' | 'not on this computer yet' | 'could not be read';
type Left = { path: string; reason: string };
type Moved = { from: string; to: string; size: number; mtimeMs: number };
export type TidyInput = { path: string; planId?: string; files?: { path: string }[] };
export interface TidyDeps { home: string; stateDir: string; platform: NodeJS.Platform; attributes(folder: string): Map<string, number>; hashUpTo: number }

// not-policy: a duplicate is only looked for among files of the same size up to this one; reading films would take minutes.
const HASH_UP_TO = 512 * 1024 * 1024;
const KEPT_PLANS = 20;
const KINDS: Record<string, readonly string[]> = {
  Pictures: ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.svg', '.heic'],
  Videos: ['.mp4', '.mov', '.mkv', '.avi', '.webm'],
  Audio: ['.mp3', '.wav', '.flac', '.m4a', '.ogg'],
  Documents: ['.pdf', '.doc', '.docx', '.odt', '.txt', '.rtf', '.xls', '.xlsx', '.ppt', '.pptx', '.csv', '.hwp', '.hwpx'],
  Archives: ['.zip', '.7z', '.rar', '.tar', '.gz'],
};
const UNFINISHED = ['.crdownload', '.part', '.partial', '.download', '.opdownload', '.tmp', '.placeholder'];
const LINKS = ['.lnk', '.url', '.webloc', '.desktop', '.appref-ms'];
const SYSTEM_NAMES = ['desktop.ini', 'thumbs.db'];
// Win32 file attributes: hidden 0x2, system 0x4; offline 0x1000 and recall 0x40000 / 0x400000 = the content is still in the cloud.
const HIDDEN = 0x2 | 0x4, IN_CLOUD = 0x1000 | 0x40000 | 0x400000;

const kindOf = (name: string) => Object.keys(KINDS).find(kind => KINDS[kind]!.includes(extname(name).toLowerCase())) ?? 'Other';
const month = (ms: number) => { const at = new Date(ms); return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}`; };
function grouped<T, K>(items: readonly T[], keyOf: (item: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const item of items) { const key = keyOf(item), group = groups.get(key); if (group) group.push(item); else groups.set(key, [item]); }
  return groups;
}
const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code ?? 'error';
const inside = (root: string, path: string) => path.startsWith(root.endsWith(sep) ? root : root + sep);

/** Names and attributes of the files in a folder; only Windows knows them, and only Windows can be asked. */
function windowsAttributes(folder: string): Map<string, number> {
  // The path goes by the environment and the answer comes as base64: neither depends on the code page of the PC.
  const script = '$ErrorActionPreference="Stop";$n=@(Get-ChildItem -LiteralPath $env:ELANOUS_TIDY_FOLDER -Force -File | ForEach-Object { "$([int]$_.Attributes)|$($_.Name)" }) -join "`n";[Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($n)))';
  const child = spawnWindowsPowerShell((file: string, args: string[], env: NodeJS.ProcessEnv) =>
    spawnSync(file, args, { env: { ...env, ELANOUS_TIDY_FOLDER: folder }, encoding: 'utf8', timeout: 60_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true }), ['-NonInteractive', '-Command', script]);
  if (child.error || child.status !== 0) throw new Error(`Windows did not say which files are hidden, so nothing is planned (${child.error ? codeOf(child.error) : child.status})`);
  const lines = Buffer.from(child.stdout.trim(), 'base64').toString('utf8').split('\n').filter(Boolean);
  return new Map(lines.map(line => [line.slice(line.indexOf('|') + 1), Number(line.slice(0, line.indexOf('|')))]));
}

export const liveTidyDeps = (): TidyDeps => ({
  home: (process.platform === 'win32' ? process.env.USERPROFILE : process.env.HOME) || homedir(), stateDir: join(getElanousConfigDir(), 'files-tidy'), platform: process.platform, hashUpTo: HASH_UP_TO,
  attributes: process.platform === 'win32' ? windowsAttributes : () => new Map(),
});

/** The real place of the folder; refuses everything that is not a plain folder of the person's own. */
function chosenFolder(path: unknown, deps: TidyDeps): string {
  if (typeof path !== 'string' || !path) throw new Error('input.path must name a folder');
  let root: string, home: string;
  try { root = realpathSync.native(resolve(path)); if (!statSync(root).isDirectory()) throw new Error(); } catch { throw new Error('input.path must name a folder that can be opened'); }
  try { home = realpathSync.native(deps.home); } catch { throw new Error('the home folder of this person was not found'); }
  const same = (text: string) => deps.platform === 'win32' ? text.toLowerCase() : text;
  if (!inside(same(home), same(root))) throw new Error('only a folder inside the home folder of this person can be tidied, not the home folder itself, a drive or a system folder');
  const parts = relative(same(home), same(root)).toLowerCase().split(sep);
  if (parts.some(part => part.startsWith('.')) || parts[0] === 'appdata' || (deps.platform === 'darwin' && parts[0] === 'library')) throw new Error('this folder belongs to programs, so it is not tidied');
  if (parts.some(part => part.startsWith('onedrive'))) throw new Error('a OneDrive folder is not tidied: its files may still be in the cloud');
  if (existsSync(join(root, '.git'))) throw new Error('this folder is a project (it has .git), so it is not tidied');
  return root;
}

function hash(path: string): string {
  const sum = createHash('sha256'), piece = Buffer.allocUnsafe(1024 * 1024), file = openSync(path, 'r');
  try { for (let n: number; (n = readSync(file, piece, 0, piece.length, null)) > 0;) sum.update(piece.subarray(0, n)); } finally { closeSync(file); }
  return sum.digest('hex');
}

const planPath = (deps: TidyDeps, planId: string) => join(deps.stateDir, 'plans', `${planId}.json`);
function writeWhole(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.tmp-${process.pid}`;
  writeFileSync(temp, text, { mode: 0o600 });
  renameSync(temp, path);
}

function makePlan(input: TidyInput, deps: TidyDeps, persist = true) {
  const root = chosenFolder(input.path, deps);
  const items = readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  const attributes = deps.attributes(root);
  const names = new Set(items.map(item => item.name.toLowerCase()));
  const folders: string[] = [], stays: { name: string; reason: Stays }[] = [], found: PlannedFile[] = [];
  for (const { name, ...item } of items.map(item => ({ name: item.name, directory: item.isDirectory(), file: item.isFile() }))) {
    const lower = name.toLowerCase(), ext = extname(lower), bits = attributes.get(name) ?? 0;
    if (item.directory) { folders.push(name); continue; }
    const why: Stays | undefined = !item.file || LINKS.includes(ext) ? 'shortcut or link'
      : name.startsWith('.') || name.startsWith('~$') || SYSTEM_NAMES.includes(lower) || bits & HIDDEN ? 'hidden or system file'
      // Firefox keeps the place with an empty file of the final name while «name.part» grows beside it.
      : UNFINISHED.includes(ext) || UNFINISHED.some(end => names.has(lower + end)) ? 'unfinished download'
      : bits & IN_CLOUD ? 'not on this computer yet' : undefined;
    if (why) { stays.push({ name, reason: why }); continue; }
    try {
      const path = join(root, name), { size, mtimeMs, mtime } = lstatSync(path), kind = kindOf(name);
      found.push({ path, name, size, mtimeMs, modified: mtime.toISOString(), kind, destination: join(root, kind, month(mtimeMs), name), duplicate: false });
    } catch { stays.push({ name, reason: 'could not be read' }); }
  }
  const bySize = grouped(found.filter(file => file.size > 0 && file.size <= deps.hashUpTo), file => file.size);
  for (const alike of bySize.values()) {
    if (alike.length < 2) continue;
    const byContent = grouped(alike, file => { try { return hash(file.path); } catch { return file.path; } }); // in use by a program: no duplicate is claimed
    for (const same of byContent.values()) if (same.length > 1) for (const file of same) file.duplicate = true;
  }
  const planId = createHash('sha256').update(JSON.stringify([root, found.map(file => [file.name, file.size, file.mtimeMs, file.destination])])).digest('hex');
  if (persist) {
    writeWhole(planPath(deps, planId), JSON.stringify({ planId, root, files: found } satisfies Plan));
    const dir = join(deps.stateDir, 'plans');
    const old = readdirSync(dir).filter(name => name !== `${planId}.json`).map(name => ({ name, at: statSync(join(dir, name)).mtimeMs })).sort((a, b) => b.at - a.at);
    for (const { name } of old.slice(KEPT_PLANS)) rmSync(join(dir, name), { force: true });
  }
  const groups = [...grouped(found, file => dirname(file.destination))].map(([destination, files]) =>
    ({ kind: files[0]!.kind, month: basename(destination), count: files.length, destination }));
  return { planId, root, count: found.length, groups, files: found, stays: { folders: { count: folders.length, names: folders }, files: stays } };
}

/** One tidy or undo at a time. A lock whose program is gone is taken over: a crash must not end tidying for good. */
function locked<T>(deps: TidyDeps, work: () => T): T {
  mkdirSync(deps.stateDir, { recursive: true, mode: 0o700 });
  const path = join(deps.stateDir, 'running');
  for (let attempt = 0; ; attempt++) {
    try { const file = openSync(path, 'wx', 0o600); writeSync(file, String(process.pid)); closeSync(file); break; } catch (error) {
      if (codeOf(error) !== 'EEXIST') throw error;
      const holder = Number(readFileSync(path, 'utf8'));
      let gone = false;
      if (holder > 0) try { process.kill(holder, 0); } catch (fault) { gone = codeOf(fault) === 'ESRCH'; }
      if (attempt || !gone) throw new Error('files.tidy is already running');
      rmSync(path, { force: true });
    }
  }
  try { return work(); } finally { rmSync(path, { force: true }); }
}

/** Still the very file: a rename keeps size and time, every change by a program sets a new time. */
function unchanged(path: string, file: { size: number; mtimeMs: number }): boolean {
  const now = lstatSync(path);
  return now.isFile() && now.size === file.size && now.mtimeMs === file.mtimeMs;
}
function freePlace(path: string): string {
  const ext = extname(path), stem = path.slice(0, path.length - ext.length);
  let place = path;
  for (let n = 2; existsSync(place); n++) place = `${stem} (${n})${ext}`;
  return place;
}

// One file a tidy, never written over by the next one. First line = the folder, then one line before each move.
const recordsDir = (deps: TidyDeps) => join(deps.stateDir, 'moves');
type Line = { root: string } | { made: string } | { move: Moved } | { not: string };
function readRecord(path: string) {
  const lines = readFileSync(path, 'utf8').split('\n').flatMap(text => { try { return [JSON.parse(text) as Line]; } catch { return []; } }); // a power cut leaves half a line
  const not = new Set(lines.flatMap(line => 'not' in line ? [line.not] : []));
  return { path, root: lines.flatMap(line => 'root' in line ? [line.root] : [])[0], made: lines.flatMap(line => 'made' in line ? [line.made] : []),
    moves: lines.flatMap(line => 'move' in line && !not.has(line.move.to) ? [line.move] : []) };
}
function recordsOf(root: string, deps: TidyDeps) {
  const dir = recordsDir(deps);
  return (existsSync(dir) ? readdirSync(dir) : []).filter(name => name.endsWith('.jsonl')).sort().reverse()
    .map(name => readRecord(join(dir, name))).filter(record => record.root === root);
}

function move(input: TidyInput, deps: TidyDeps) {
  const root = chosenFolder(input.path, deps);
  const { planId } = input;
  if (typeof planId !== 'string' || !/^[a-f0-9]{64}$/u.test(planId)) throw new Error('planId does not name a shown plan');
  return locked(deps, () => {
    let plan: Plan;
    try { plan = JSON.parse(readFileSync(planPath(deps, planId), 'utf8')) as Plan; } catch { throw new Error('this plan is not known here or was already carried out: make a new plan first'); }
    if (plan.root !== root) throw new Error('this plan was made for another folder');
    const skipped: Left[] = [], moved: { from: string; to: string }[] = [];
    // `files` may leave some of the plan out. It can add nothing to it.
    const wanted = input.files === undefined ? undefined : new Set(input.files.map(file => resolve(String(file?.path))));
    for (const path of wanted ?? []) if (!plan.files.some(file => file.path === path)) skipped.push({ path, reason: 'not in the shown plan' });
    const at = Math.max(Date.now(), ...recordsNumbers(deps).map(n => n + 1));
    const record = join(recordsDir(deps), `${String(at).padStart(15, '0')}.jsonl`);
    writeWhole(record, `${JSON.stringify({ root } satisfies Line)}\n`);
    const note = (line: Line) => appendFileSync(record, `${JSON.stringify(line)}\n`);
    for (const file of plan.files) {
      if (wanted && !wanted.has(file.path)) continue;
      let to: string | undefined;
      try {
        if (!unchanged(file.path, file)) { skipped.push({ path: file.path, reason: 'changed since the plan' }); continue; }
        const folder = dirname(file.destination);
        let leadsOut = false;
        for (const dir of [dirname(folder), folder]) {
          if (leadsOut) break;
          if (!existsSync(dir)) { note({ made: dir }); mkdirSync(dir); }
          leadsOut = !inside(root, realpathSync.native(dir));
        }
        if (leadsOut) { skipped.push({ path: file.path, reason: 'the folder it should go to leads to another place' }); continue; }
        to = freePlace(file.destination);
        note({ move: { from: file.path, to, size: file.size, mtimeMs: file.mtimeMs } });
        renameSync(file.path, to);
        moved.push({ from: file.path, to });
      } catch (error) {
        if (to) note({ not: to });
        skipped.push({ path: file.path, reason: codeOf(error) === 'ENOENT' ? 'no longer there' : `could not be moved (${codeOf(error)})` });
      }
    }
    rmSync(planPath(deps, planId), { force: true });
    removeMade(readRecord(record).made); // a file that could not be moved leaves no empty folder
    if (!moved.length) rmSync(record, { force: true });
    return { planId, count: moved.length, moved, skipped };
  });
}
function recordsNumbers(deps: TidyDeps): number[] {
  return existsSync(recordsDir(deps)) ? readdirSync(recordsDir(deps)).map(name => parseInt(name, 10)).filter(Number.isFinite) : [];
}
/** Folders a tidy made go again when they are empty; anything the person put there keeps them. */
function removeMade(made: readonly string[]) {
  for (const dir of [...made].reverse()) try { rmdirSync(dir); } catch { /* not empty, or gone */ }
}

/** Takes back the last tidy of this folder. What could not go back is said; what may still work later (place taken, file open) stays in the record. */
function undo(input: TidyInput, deps: TidyDeps) {
  const root = chosenFolder(input.path, deps);
  return locked(deps, () => {
    const records = recordsOf(root, deps), restored: string[] = [], unsafe: Left[] = [];
    if (!records.length) return { restored, unsafe: [{ path: root, reason: 'there is no tidy to take back' }], earlier: 0 };
    let earlier = records.length;
    for (const record of records) {
      earlier--;
      const later: Moved[] = [];
      for (const entry of record.moves.reverse()) {
        const { from, to } = entry;
        try {
          if (!inside(root, from) || !inside(root, to)) { unsafe.push({ path: to, reason: 'not a move inside this folder' }); continue; }
          if (!existsSync(to)) { if (!existsSync(from) || !unchanged(from, entry)) unsafe.push({ path: to, reason: 'no longer there' }); continue; }
          if (!unchanged(to, entry)) { unsafe.push({ path: to, reason: 'changed since it was moved' }); continue; }
          if (existsSync(from)) { later.push(entry); unsafe.push({ path: to, reason: 'another file has its old place' }); continue; }
          renameSync(to, from);
          restored.push(from);
        } catch (error) { later.push(entry); unsafe.push({ path: to, reason: `could not be moved back (${codeOf(error)})` }); }
      }
      removeMade(record.made);
      if (later.length) writeWhole(record.path, [{ root }, ...record.made.map(made => ({ made })), ...later.reverse().map(move => ({ move }))].map(line => `${JSON.stringify(line)}\n`).join(''));
      else rmSync(record.path, { force: true });
      if (restored.length) break; // one undo = one tidy; a record with nothing left to do does not stand in the way of the one before it
    }
    return { restored, unsafe, earlier };
  });
}

export function inspectTidyFolder(deps: TidyDeps, input: TidyInput) { return makePlan(input, deps, false); }

export function filesTidyWith(deps: TidyDeps, input: TidyInput, action: string) {
  if (action === 'files.tidy-plan') return makePlan(input, deps);
  if (action === 'files.tidy-undo') return undo(input, deps);
  if (action === 'files.tidy') return move(input, deps);
  throw new Error(`unknown action ${action}`);
}
export default async function filesTidy(input: TidyInput, action = 'files.tidy-plan') { return filesTidyWith(liveTidyDeps(), input, action); }
