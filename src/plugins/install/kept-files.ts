// What a person made inside a studio's own folder. Removing the studio keeps the folder (`plugins/.removed`); this file
// knows which files in it are the person's, and copies them back after a reinstall. Nothing here deletes or overwrites.
// Observation: `keptFiles` names the folder and the count. Judgement: a file the package did not ship is the person's.
// Repair: a copy that cannot be made is counted as left in the folder, and the folder stays as it is.
import { chmodSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const LIST = 'kept.json';
/** Folders that tools fill by themselves. */
const TOOL_FOLDER = /^(?:\..*|node_modules|__pycache__)$/u;
/** A file that a studio could run or register. It stays in the kept folder: only an install with its scan brings such files in. */
const RUNS = /(?:\.(?:[cm]?[jt]sx?|py|sh|zsh|bash|ps1|bat|cmd|exe|dll|so|dylib|node|wasm|ya?ml)|(?:^|\/)(?:SKILL\.md|plugin\.json))$/iu;

export interface KeptFolder { readonly name: string; readonly folder: string; readonly files: number }
interface Item { readonly dir: string; readonly made: readonly string[] }
interface Kept { readonly name: string; readonly at: string; readonly items: readonly Item[]; readonly broughtBack?: string }

function walk(root: string, visit: (path: string, mark: string) => void, below = ''): void {
  for (const entry of readdirSync(join(root, below), { withFileTypes: true })) {
    const path = below ? `${below}/${entry.name}` : entry.name;
    if (entry.isDirectory()) { if (!TOOL_FOLDER.test(entry.name)) walk(root, visit, path); }
    else if (entry.isFile()) { const { size, mtimeMs } = lstatSync(join(root, path)); visit(path, `${size}:${Math.trunc(mtimeMs)}`); }
  }
}

const shippedPath = (root: string, item: { market: string; name: string; version: string }): string =>
  join(root, 'plugins', '.shipped', `${item.market}@${item.name}@${item.version}.json`);

function write(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(value), { mode: 0o600 });
  renameSync(temp, path);
}

/** Note what the package brought, right after the install. */
export function noteShipped(root: string, item: { market: string; name: string; version: string; path: string }): void {
  const files: Record<string, string> = {};
  walk(item.path, (path, mark) => { files[path] = mark; });
  write(shippedPath(root, item), files);
}

/** After a removal: write next to the kept folders which files the person made. An install without a note is not guessed at. */
export function noteKept(root: string, name: string, batch: string, moved: readonly { market: string; version: string; dir: string }[], now: string): void {
  const items = moved.flatMap(({ market, version, dir }): Item[] => {
    const note = shippedPath(root, { market, name, version });
    if (!existsSync(note)) return [];
    const shipped = JSON.parse(readFileSync(note, 'utf8')) as Record<string, string>, made: string[] = [];
    walk(join(batch, dir), (path, mark) => { if (shipped[path] !== mark) made.push(path); });
    return made.length ? [{ dir, made }] : [];
  });
  if (items.length) write(join(batch, LIST), { name, at: now, items } satisfies Kept);
}

function batches(root: string): { batch: string; kept: Kept }[] {
  const archive = join(root, 'plugins', '.removed');
  if (!existsSync(archive)) return [];
  return readdirSync(archive, { withFileTypes: true }).flatMap((entry) => {
    const batch = join(archive, entry.name);
    if (!entry.isDirectory() || !existsSync(join(batch, LIST))) return [];
    try {
      const kept = JSON.parse(readFileSync(join(batch, LIST), 'utf8')) as Kept;
      return kept.broughtBack ? [] : [{ batch, kept }];
    } catch { return []; } // an unreadable list offers nothing; the folder itself is untouched
  }).sort((a, b) => b.kept.at.localeCompare(a.kept.at));
}

/** Folders with a person's files that were not brought back yet, newest first. */
export function keptFiles(root: string): KeptFolder[] {
  return batches(root).map(({ batch, kept }) => ({ name: kept.name, folder: batch, files: kept.items.reduce((sum, item) => sum + item.made.length, 0) }));
}

export interface BroughtBack { readonly copied: number; /** Still only in the kept folder: a file of that name is there, or it is one that runs. */ readonly left: number }

/** Copy a person's files into the installed studio. The kept folder stays whole; a file that is there is never touched. */
export function copyBack(root: string, name: string, installed: string, safe: (path: string) => void, now: string): BroughtBack {
  let copied = 0, left = 0;
  for (const { batch, kept } of batches(root).filter((row) => row.kept.name === name)) {
    let failed = false;
    for (const item of kept.items) for (const path of item.made) {
      const from = join(batch, item.dir, path), to = join(installed, path);
      if (RUNS.test(path) || path.split('/').includes('..')) { left++; continue; }
      try {
        safe(from); safe(to);
        if (!lstatSync(from).isFile()) { left++; continue; }
        mkdirSync(dirname(to), { recursive: true });
        copyFileSync(from, to, constants.COPYFILE_EXCL);
        chmodSync(to, 0o600);
        copied++;
      } catch (error) { left++; failed ||= (error as NodeJS.ErrnoException).code !== 'EEXIST'; }
    }
    // Offered again only when a copy failed for another reason than «already there».
    if (!failed) write(join(batch, LIST), { ...kept, broughtBack: now } satisfies Kept);
  }
  return { copied, left };
}
