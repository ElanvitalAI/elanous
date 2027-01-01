// NEW-FILES-DO-NOT-ASK — making a file that was not there loses nothing. In the closed place a command may create exactly the
// new files it names, in the chat's own work folder or a folder the person named: each as one literal path, so nothing that
// exists can be written, and never a place from which something starts by itself.
// 세 얼굴: 관측 = `acp.approval new-file` / 판단 근거 = the rules below / 인계 = the question, when the computer refuses.
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, realpathSync, rmdirSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';

/** The person's kinds: a file of one of these is made without a question, and its bare name may also be meant in a folder
 *  the person named (`p.with_name("small.png")`). Every other file asks, unless the person wrote that very name. */
const PERSONS_KINDS = /\.(png|jpe?g|heic|gif|webp|tiff?|pdf|txt|md|csv|json|xlsx?|docx?|pptx?|html|zip|mp4|mov|mp3|wav)$/i;
// In a code project the tools take up what lies there, so only the person's kinds are made without a question — and of
// those no json, no html, and no instructions a program reads (AGENTS.md, a name in capitals).
const PROJECT_MARKS = ['.git', 'package.json', 'pyproject.toml', 'Cargo.toml'];
const inProject = (folder: string, home: string): boolean => {
  for (let at = folder; at !== home; at = dirname(at)) {
    if (PROJECT_MARKS.some((mark) => existsSync(join(at, mark)))) return true;
    if (at === dirname(at)) break;
  }
  return false;
};
const plainInProject = (name: string): boolean => !/\.html$/i.test(name)
  && !(/\.md$/i.test(name) && (!/[a-z]|[^\x00-\x7f]/.test(name.slice(0, -3)) || /^(agents|claude|gemini|readme|skill)\.md$/i.test(name)));
/** A file made without anybody naming it. JSON is not one: programs read many of its names by themselves. */
const plain = (name: string): boolean => PERSONS_KINDS.test(name) && !/\.json$/i.test(name);
/** What the person's own line says: its words, for a file's very name, and the folders it names. */
export interface Named { readonly line: string; readonly folders: readonly string[] }
export const namedByPerson = (line: string): Named => ({ line, folders: namedFolders(line) });
const wrote = (line: string, name: string): boolean =>
  new RegExp(`(^|[^\\w.-])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\w.-]|\\.(?![\\w-]))`).test(line);
const AT_MOST = 12; // not-policy: a command that names more new files than this is asked about
const userHome = (): string => process.env.HOME || homedir();
/** Kinds the computer or the shell starts by itself or on a double click, and names Python loads by itself. */
const STARTS = /\.(plist|command|terminal|workflow|service|desktop|scpt|app|pkg|dmg)$|^(sitecustomize|usercustomize|conftest)\.py$/i;
const START_FOLDERS = /^(LaunchAgents|LaunchDaemons|Applications|Library|bin|sbin)$|\.(app|bundle|workflow)$/i;
const NAMES: readonly [RegExp, string][] = [
  [/다운로드|\bdownloads?\b/i, 'Downloads'], [/바탕\s?화면|데스크\s?톱 폴더|데스크\s?탑 폴더|\bdesktop\b/i, 'Desktop'],
  [/문서 폴더|\bdocuments\b/i, 'Documents'], [/사진 폴더|\bpictures folder\b/i, 'Pictures'],
];

const real = (path: string): string | null => { try { return realpathSync(path); } catch { return null; } };
const expanded = (path: string): string => (path === '~' || path.startsWith('~/') ? join(userHome(), path.slice(1)) : path);

/** The folders the person named in their line: a path written out, or «다운로드», «바탕화면» and the like. */
export function namedFolders(line: string): string[] {
  const written = (line.match(/(?:~|\/)[^\s'"`,()]+/g) ?? []).map(expanded)
    // A file that was named stands for the folder it is in.
    .flatMap((path) => { try { return [statSync(path).isDirectory() ? path : dirname(path)]; } catch { return []; } });
  return [...written, ...NAMES.filter(([words]) => words.test(line)).map(([, folder]) => join(userHome(), folder))];
}

/** Whether `path` may be made without a question: not there yet, inside one of the folders, and nothing starts from it. */
export function mayBeMade(path: string, folders: readonly string[], folder = false, willBe: ReadonlySet<string> = new Set(), named?: Named): string | null {
  try { lstatSync(path); return null; } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return null; }
  // A folder the same command makes counts as there.
  const above = dirname(path), over = real(dirname(above)), coming = over ? join(over, basename(above)) : null;
  const parent = real(above) ?? (coming && willBe.has(coming) ? coming : null);
  if (!parent || basename(path).startsWith('.') || STARTS.test(basename(path)) || (folder && START_FOLDERS.test(basename(path)))) return null;
  const home = real(userHome()) ?? userHome();
  for (const allowed of folders) {
    const root = real(allowed);
    // A whole home or the whole disk is not a work folder.
    if (!root || root === home || root === sep || home.startsWith(`${root}${sep}`)) continue;
    if (parent !== root && !parent.startsWith(`${root}${sep}`)) continue;
    const under = parent === root ? [] : parent.slice(root.length + 1).split(sep);
    const fromHome = root.startsWith(`${home}${sep}`) ? root.slice(home.length + 1).split(sep) : [];
    if ([...fromHome, ...under].some((part) => part.startsWith('.') || START_FOLDERS.test(part))) return null;
    const name = basename(path);
    // A new folder in a project is asked about too; so is a file there that is not plainly the person's.
    if (inProject(parent, home) && (folder || !plain(name) || !plainInProject(name))) return null;
    // Only `mkdir` asks for a folder: what `>` and `cp` write is a file, and follows the file's rule.
    if (!folder && !plain(name) && !(named && wrote(named.line, name) && named.folders.some((one) => real(one) === parent))) return null;
    return join(parent, name);
  }
  return null;
}

/** The new files a command names. */
/** macOS tools (`sips`) put their work in the person's temporary folder first, under a new random name. */
let macTemp: string | null | undefined;
export function toolTempRules(): string[] {
  if (macTemp === undefined) {
    try { macTemp = realpathSync(execFileSync('/usr/bin/getconf', ['DARWIN_USER_TEMP_DIR'], { encoding: 'utf8' }).trim()); } catch { macTemp = null; }
  }
  if (!macTemp) return [];
  // The temporary file is a random UUID, or that name hidden with more after it (`sips` on a larger picture).
  const uuid = /^\.?[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}(-[^/]*)?$/;
  const there = readdirSync(macTemp).filter((name) => uuid.test(name));
  return [
    `(allow file-write* (regex #"^${macTemp.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/[.]?[0-9A-F]+-[0-9A-F]+-[0-9A-F]+-[0-9A-F]+-[0-9A-F]+(-[^/]*)?$"))`,
    // Never one that is there already: it is some other program's.
    ...there.map((name) => `(deny file-write* (literal "${join(macTemp!, name)}"))`),
  ];
}

export function newFilesNamed(command: string, cwd: string, folders: readonly string[], named?: Named): string[] {
  const roots = [cwd, ...folders];
  // `p="…/Downloads"; sips … --out "$p/small.png"`: plain values the command itself sets are read into its names. What
  // this reads wrong only fails to be allowed: the computer allows the literal path and nothing else.
  const set = new Map<string, string>([['HOME', userHome()]]);
  for (const found of command.matchAll(/(?:^|[;&|\n]\s*|\bexport\s+)([A-Za-z_]\w*)=(?:'([^'\n]*)'|"([^"\n]*)"|([^\s;&|]*))/g)) set.set(found[1]!, found[2] ?? found[3] ?? found[4] ?? '');
  const text = command.replace(/\$\{?([A-Za-z_]\w*)\}?/g, (whole, name: string) => set.get(name) ?? whole);
  const words = [
    ...Array.from(text.matchAll(/'([^'\n]+)'|"([^"\n]+)"/g), (found) => (found[1] ?? found[2])!),
    ...(text.match(/[^\s'"`()<>|;&=,]+/g) ?? []),
  ].filter((word) => !word.startsWith('-'));
  // Only a new folder needs no kind in its name: what `mkdir` is given.
  const places = Array.from(text.matchAll(/(?:^|[;&|]\s*)mkdir\s+(?:-p\s+)?('[^'\n]+'|"[^"\n]+"|[^\s;&|]+)/g), (found) => found[1]!.replace(/^['"]|['"]$/g, ''));
  const willBe = new Set<string>();
  const made: string[] = [];
  const take = (word: string, folder: boolean): void => {
    const path = mayBeMade(resolve(cwd, expanded(word)), roots, folder, willBe, named);
    if (path) { made.push(path); if (folder) willBe.add(path); }
  };
  for (const word of places) take(word, true);
  // Written-out paths first, then names that may sit in a named folder, then the rest in the work folder.
  for (const word of words.filter((one) => one.includes('/'))) take(word, false);
  for (const word of words.filter((one) => !one.includes('/') && PERSONS_KINDS.test(one))) {
    for (const root of roots) take(join(root, word), false);
  }
  for (const word of words.filter((one) => !one.includes('/'))) take(word, false);
  const paths = [...new Set(made)].slice(0, AT_MOST);
  folderOnly.set(paths, willBe);
  return paths;
}

/** The places that were opened for a folder only, of each list `newFilesNamed` gave. */
const folderOnly = new WeakMap<readonly string[], ReadonlySet<string>>();

/** What of them is there now as a plain file of its own. A link or a second name of another file is taken away again. */
export function madeFiles(paths: readonly string[]): { made: string[]; strange: boolean } {
  const made: string[] = [];
  let strange = false;
  for (const path of paths) {
    let found;
    try { found = lstatSync(path); } catch { continue; }
    if (found.isDirectory() || (found.isFile() && found.nlink === 1 && !folderOnly.get(paths)?.has(path))) made.push(path);
    else { strange = true; try { rmSync(path, { force: true }); } catch { /* a folder stays */ } }
  }
  return { made, strange };
}

export const takeAway = (paths: readonly string[]): void => {
  for (const path of paths) try { if (lstatSync(path).isDirectory()) rmdirSync(path); else rmSync(path, { force: true }); } catch { /* not empty: it holds something that is not ours */ }
};
