// CHAT-DELETES-A-FOLDER — `rm -rf <folder>` in the owner's own chat. The guard «recursive rm» refuses it when nobody can be asked (guardian.ts); here somebody
// can. What would go is worked out from the disk, not from the words: the full path, how many files, how large, what git does not have yet. A yes is worth one
// run of one command that names exactly these paths, and nothing once anything in them is different.
// 세 얼굴: 관측 = `acp.approval folder-delete` (no path) / 판단 근거 = `planDelete` / 인계 = the question, or the reason why it stays refused.
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { lstat, mkdtemp, readdir, readFile, realpath, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { classifyDestructive } from '../ask-user-question/guardian.js';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { nexusRootDir } from '../nexus/paths.js';
import { closedPlaceArgv, closedPlaceAvailable, KEY_FOLDERS, KEY_HOME_FOLDERS, type AskWords } from './closed-place.js';

const TARGETS_MAX = 5; // not-policy: more than these a person does not read on a phone
const ENTRIES_MAX = 300_000, WALK_MS = 30_000, GIT_MS = 10_000, GIT_ALL_MS = 30_000, GIT_AT_ONCE = 4; // not-policy: what cannot be counted in this is not asked about

/** Whether the guard of the shell would refuse this for deleting a folder. */
export const deletesFolders = (command: string): boolean => classifyDestructive(command)?.reason === 'recursive rm';

type Refused = { readonly refused: AskWords };
const no = (en: string, ko: string): Refused => ({ refused: { en, ko } });
const REPOS_NAMED = 3; // not-policy: more names than these nobody reads in a question; the rest is a number
const UNCLEAR = no('Write the delete alone and name each folder in full: rm -rf /full/path. No variables, wildcards, pipes or other commands beside it', '지우는 명령만 따로, 폴더 이름을 그대로 적어야 해요: rm -rf /전체/경로. 변수, 별표(*), 파이프, 다른 명령은 함께 쓸 수 없어요');

const userHome = (): string => process.env.HOME || homedir();
const real = async (path: string): Promise<string> => realpath(path).catch(() => path);
const within = (path: string, folder: string): boolean => path === folder || path.startsWith(folder.endsWith(sep) ? folder : folder + sep);

/** The paths of a delete that says everything itself; null for all others. */
export function namedTargets(command: string): string[] | null {
  const words: string[] = [];
  for (let rest = command.trim(); rest;) {
    const word = /^(?:'[^'\n]*'|"[^"\\`$!\n]*"|[\p{L}\p{M}\p{N}_./@%+:,=~-]+)+/u.exec(rest)?.[0];
    if (!word || (word.startsWith('~') && !word.startsWith('~/'))) return null;
    const text = word.replace(/'([^']*)'|"([^"]*)"/gu, (_all, one?: string, two?: string) => one ?? two ?? '');
    words.push(word.startsWith('~/') ? join(userHome(), text.slice(2)) : text);
    rest = rest.slice(word.length);
    if (rest && !/^[ \t]/u.test(rest)) return null;
    rest = rest.trimStart();
  }
  const [program, ...args] = words, end = args.indexOf('--');
  if (program !== 'rm' && program !== '/bin/rm') return null;
  const isOption = (arg: string, at: number): boolean => arg.startsWith('-') && (end < 0 || at < end);
  const options = args.filter(isOption), paths = args.filter((arg, at) => at !== end && !isOption(arg, at));
  if (options.some((option) => !/^(?:-[fiIrRvd]+|--force|--recursive|--verbose)$/u.test(option))) return null;
  return paths.length && paths.every((path) => path && !/\p{C}/u.test(path) && !/(^|\/)\.\.?\/*$/u.test(path)) ? paths : null;
}

/** Places nobody deletes from a chat, as they are on this disk. */
async function protectedPlaces(): Promise<string[]> {
  const home = userHome(), own = (await readdir(home).catch(() => [] as string[])).filter((name) => /^\.(elanous|claude|codex|gemini|grok)/iu.test(name));
  return Promise.all([...[...KEY_HOME_FOLDERS, ...own, ...KEY_FOLDERS].map((name) => join(home, name)), '/Library/Keychains', getElanousConfigDir(), nexusRootDir(),
    ...(process.env.ELANOUS_STATE_DIR ? [process.env.ELANOUS_STATE_DIR] : []), resolve(import.meta.dir, '../..')].map(real));
}
/** The computer's own: these and everything in them. */
const SYSTEM = ['/System', '/Library', '/usr', '/bin', '/sbin', '/etc', '/private/etc', '/private/var/db', '/opt', '/boot', '/dev', '/proc', '/sys', '/lib', '/Applications'];
/** These, and what stands right below them: homes of people, disks, folders the system keeps. */
const TOPS = ['/', '/Users', '/home', '/Volumes', '/mnt', '/media', '/private', '/private/var', '/var'];

export interface DeletePlan { readonly command: string; readonly words: AskWords; /** What stood there when it was looked at. */ readonly print: string; readonly files: number }

interface Seen { files: number; bytes: number; links: number; entries: number; keys: boolean; readonly disk: number; otherDisk: boolean; /** Folders in it with a history of versions. */ readonly repos: string[] }
async function walk(path: string, seen: Seen, print: ReturnType<typeof createHash>, until: number, inHistory = false): Promise<void> {
  if ((seen.entries += 1) > ENTRIES_MAX || Date.now() > until) throw new Error('too-much');
  const at = await lstat(path);
  print.update([path, at.ino, at.mode, at.isDirectory() ? 'd' : at.size, at.mtimeMs, ''].join('\0'));
  if (at.dev !== seen.disk) seen.otherDisk = true;
  if (at.isSymbolicLink()) { seen.links += 1; return; }
  if (!at.isDirectory()) { seen.files += 1; seen.bytes += at.size; return; }
  const names = (await readdir(path)).sort();
  // With `.git` in it, or bare: a repository without files beside it.
  if (!inHistory && basename(path) !== '.git' && (names.includes('.git') || ['HEAD', 'objects', 'refs'].every((name) => names.includes(name)))) seen.repos.push(path);
  for (const name of names) {
    if (KEY_FOLDERS.includes(name.toLowerCase())) seen.keys = true;
    await walk(join(path, name), seen, print, until, inHistory || name === '.git');
  }
}

async function git(folder: string, args: readonly string[], ms = GIT_MS): Promise<string | null> {
  if (!closedPlaceAvailable()) return null; // the settings of a repository can start programs: only where they can do nothing
  const tmp = await realpath(await mkdtemp(join(tmpdir(), 'elanous-git-')));
  try {
    const child = Bun.spawn(closedPlaceArgv(['/usr/bin/env', 'GIT_CONFIG_GLOBAL=/dev/null', 'GIT_CONFIG_NOSYSTEM=1', 'git', '-c', 'core.fsmonitor=false', '--no-optional-locks', '-C', folder, ...args], tmp), { stdout: 'pipe', stderr: 'ignore', timeout: Math.min(ms, GIT_MS) });
    const said = await new Response(child.stdout).text();
    return await child.exited === 0 ? said : null;
  } finally { await rm(tmp, { recursive: true, force: true }); }
}
const there = (path: string): Promise<boolean> => lstat(path).then(() => true, () => false);
/** Of one repository: how many unsaved changes, and how many versions no other place has. null = could not be found out; absent = that does not go. */
interface Losses { readonly changes?: number | null; readonly only?: number | null }
const count = (said: string | null): number | null => (said === null || !/^\d+\n?$/u.test(said) ? null : Number(said));

/** Where the history of a repository lies: `.git` in it, or the place that a file `.git` names (a worktree, a submodule). */
async function historyOf(top: string): Promise<string | null> {
  const mark = join(top, '.git'), at = await lstat(mark).catch(() => null);
  if (!at) return top; // bare
  if (at.isDirectory()) return mark;
  const named = at.isFile() ? /^gitdir: (.+)$/mu.exec(await readFile(mark, 'utf8').catch(() => ''))?.[1] : undefined;
  return named ? real(resolve(top, named)) : null;
}
/** What of the repository `top` goes when `path` is deleted. */
async function losses(top: string, path: string, until: number): Promise<Losses> {
  const history = await historyOf(top), left = (): number => until - Date.now();
  const files = history !== top && !(history !== null && within(path, history));
  const ask = async (args: readonly string[]): Promise<string | null> => (left() > 0 ? git(top, args, left()) : null);
  const changes = files ? await ask(['status', '--porcelain', '-z', '--untracked-files=all', '--no-renames', '--', within(top, path) ? '.' : path]) : undefined;
  // Every version that a branch, a tag, a stash or the work itself leads to, without those that another place has been given.
  const only = history === null ? null : within(history, path) || within(path, history) ? count(await ask(['rev-list', '--count', '--all', '--not', '--remotes'])) : undefined;
  return { ...(changes === undefined ? {} : { changes: changes === null ? null : changes.split('\0').filter(Boolean).length }), ...(only === undefined ? {} : { only }) };
}
const isLost = (one: Losses): boolean => !!one.changes || !!one.only, isUnknown = (one: Losses): boolean => one.changes === null || one.only === null;
function said({ changes, only }: Losses): AskWords {
  const en: string[] = [], ko: string[] = [];
  if (changes !== undefined) { en.push(`unsaved changes: ${changes ?? 'could not be checked'}`); ko.push(`저장 안 한 변경: ${changes === null ? '확인 못 했습니다' : `${changes}개`}`); }
  if (only !== undefined) { en.push(`versions that are nowhere else: ${only ?? 'could not be checked'}`); ko.push(`여기에만 있는 기록: ${only === null ? '확인 못 했습니다' : `${only}개`}`); }
  return { en: en.join(', '), ko: ko.join(', ') };
}

/** What version control says about the target itself, and about each repository somewhere inside it. */
async function versions(path: string, folder: boolean, repos: readonly string[]): Promise<{ readonly own: AskWords; readonly inside: AskWords | null }> {
  const until = Date.now() + GIT_ALL_MS;
  let top: string | null = folder ? path : dirname(path);
  while (top !== null && !repos.includes(top) && !await there(join(top, '.git'))) top = top === dirname(top) ? null : dirname(top);
  const mine = top === null ? null : said(await losses(top, path, until));
  const own = mine ? { en: `It is under version control (${mine.en})`, ko: `버전 관리(Git) 중이에요 (${mine.ko})` }
    : repos.length ? { en: 'The folder itself is not under version control', ko: '폴더 자체는 버전 관리(Git)를 하지 않아요' } : { en: 'It is not under version control', ko: '버전 관리(Git)를 하지 않는 곳이에요' };
  const inner = repos.filter((one) => one !== top), found: { readonly name: string; readonly losses: Losses }[] = [];
  if (!inner.length) return { own, inside: null };
  let next = 0;
  await Promise.all(Array.from({ length: GIT_AT_ONCE }, async () => { for (let at = next++; at < inner.length; at = next++) found.push({ name: inner[at]!.slice(path.length + 1), losses: await losses(inner[at]!, path, until) }); }));
  found.sort((a, b) => Number(isLost(b.losses)) - Number(isLost(a.losses)) || (a.name < b.name ? -1 : 1));
  const named = found.filter((one) => isLost(one.losses) || isUnknown(one.losses)), shown = named.slice(0, REPOS_NAMED), more = named.length - shown.length;
  const en = [`Repositories inside it: ${inner.length}`], ko = [`안에 Git 저장소가 ${inner.length}개 있어요`];
  if (shown.length) {
    en.push(`Look at ${shown.map((one) => `${one.name} (${said(one.losses).en})`).join('; ')}${more ? `; and ${more} more like these` : ''}`);
    ko.push(`살펴볼 곳: ${shown.map((one) => `${one.name} (${said(one.losses).ko})`).join('; ')}${more ? ` 외 ${more}개` : ''}`);
  }
  const safe = inner.length - named.length;
  if (safe) { en.push(`With nothing that would be lost: ${safe}`); ko.push(`사라질 기록이 없는 곳: ${safe}개`); }
  return { own, inside: { en: en.join('. '), ko: ko.join('. ') } };
}
const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];
function size(bytes: number): string {
  let n = bytes, unit = 0;
  while (n >= 1_000 && unit < UNITS.length - 1) { n /= 1_000; unit += 1; }
  return `${unit ? n.toFixed(1) : n} ${UNITS[unit]}`;
}

/** What this delete would take away now, or why nobody is asked about it. */
export async function planDelete(command: string, cwd: string): Promise<DeletePlan | Refused> {
  const named = namedTargets(command);
  if (!named) return UNCLEAR;
  if (named.length > TARGETS_MAX) return no(`At most ${TARGETS_MAX} at once, so that a person can read what goes`, `한 번에 ${TARGETS_MAX}개까지만 지울 수 있어요`);
  const print = createHash('sha256'), en: string[] = [], ko: string[] = [], targets: string[] = [], until = Date.now() + WALK_MS;
  const here = await real(cwd), home = await real(userHome()), places = await protectedPlaces();
  let files = 0;
  for (const name of named) {
    const asked = resolve(here, name), at = await lstat(asked).catch(() => null);
    if (!at) return no(`There is no ${name}`, `${name}: 그런 폴더가 없어요`);
    if (at.isSymbolicLink()) return no(`${asked} is a link to another place`, `${asked}: 다른 곳으로 가는 링크예요`);
    const path = await real(asked);
    // macOS writes /var, /tmp and /etc for places in /private; every other link on the way leads somewhere the words do not say.
    if (![asked, `/private${asked}`].some((one) => one.normalize('NFC') === path.normalize('NFC'))) return no(`${name} is really ${path}. Name that place`, `${name}: 실제 위치는 ${path} 이에요. 그 이름으로 적어 주세요`);
    const above = dirname(path);
    if (TOPS.includes(path) || (TOPS.includes(above)) || SYSTEM.some((one) => within(path, one)) || within(home, path) || at.dev !== (await lstat(above)).dev) {
      return no(`${path} is a disk, a home folder or a part of the system. That is never deleted from a chat`, `${path}: 디스크, 홈 폴더, 시스템의 일부라 채팅에서는 지우지 않아요`);
    }
    if (places.some((one) => within(path, one) || within(one, path))) return no(`${path} holds Elanous itself, its data, keys or sign-ins. That is never deleted from a chat`, `${path}: 엘라누스나 그 자료, 열쇠, 로그인 정보가 있어 채팅에서는 지우지 않아요`);
    if (targets.some((one) => within(path, one) || within(one, path))) return no('One of the folders is inside another', '한 폴더가 다른 폴더 안에 있어요');
    const seen: Seen = { files: 0, bytes: 0, links: 0, entries: 0, keys: KEY_FOLDERS.includes(basename(path).toLowerCase()), disk: at.dev, otherDisk: false, repos: [] };
    try { await walk(path, seen, print, until); } catch (error) {
      return error instanceof Error && error.message === 'too-much' ? no(`${path} is too large to look through`, `${path}: 너무 커서 다 살펴보지 못했어요`) : no(`${path} could not be looked through completely`, `${path}: 끝까지 살펴보지 못했어요`);
    }
    if (seen.keys) return no(`${path} holds a place for keys. That is never deleted from a chat`, `${path}: 열쇠를 두는 폴더가 들어 있어 채팅에서는 지우지 않아요`);
    if (seen.otherDisk) return no(`Another disk is mounted inside ${path}`, `${path}: 안에 다른 디스크가 연결되어 있어요`);
    const { own, inside } = await versions(path, at.isDirectory(), seen.repos), many = size(seen.bytes);
    const under = inside ? { en: `${own.en}. ${inside.en}`, ko: `${own.ko}. ${inside.ko}` } : own;
    en.push(at.isDirectory() ? `the folder ${path} (files: ${seen.files}, ${many}${seen.links ? `, links: ${seen.links}` : ''}). ${under.en}.` : `the file ${path} (${many}). ${under.en}.`);
    ko.push(at.isDirectory() ? `폴더 ${path} (파일 ${seen.files}개, ${many}${seen.links ? `, 링크 ${seen.links}개` : ''}). ${under.ko}.` : `파일 ${path} (${many}). ${under.ko}.`);
    print.update(`${own.en}\n`); targets.push(path); files += seen.files;
  }
  const inQuotes = (path: string): string => `'${path.replace(/'/gu, `'\\''`)}'`;
  return { command: `rm -rf -- ${targets.map(inQuotes).join(' ')}`, files, print: print.digest('hex'), words: { en: `This deletes ${en.join(' And ')} It cannot be undone.`, ko: `되돌릴 수 없어요. 지울 것: ${ko.join(' 그리고 ')}` } };
}

/** The yes to one command, for one run of it. `dispatchBash` takes it. */
const agreed = new AsyncLocalStorage<{ readonly command: string; left: number }>();
export const withAgreedDelete = <T>(command: string, run: () => Promise<T>): Promise<T> => agreed.run({ command, left: 1 }, run);
export function takeAgreedDelete(command: string): boolean {
  const yes = agreed.getStore();
  if (!yes || yes.left < 1 || yes.command !== command) return false;
  yes.left = 0;
  return true;
}
