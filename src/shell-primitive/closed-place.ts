// HARMLESS-COMMANDS-DO-NOT-ASK — a command of the person's own chat that is not on the look-only list first runs in a closed
// place: it reads (not where keys and sign-ins are), writes only into a folder of its own, has no network and cannot reach
// another program. If it finishes there, nobody is asked. What the text of the command says is never what makes it safe:
// the computer refuses the rest, and then the person is asked in words that say what it wanted to do.
// The closed place is macOS sandbox-exec; a computer without it asks as before.
// 세 얼굴: 관측 = `acp.approval closed-ran|closed-blocked` (no command text) / 판단 근거 = the profile below / 인계 = the question.
import type { Named } from './new-files.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { toolTempRules } from './new-files.js';
import { handFileRules } from './hand-files.js';

/** Set while a command runs in the closed place; `dispatchBash` (the one door of every shell tool) reads it. */
export interface ClosedPlace { readonly tmp: string; readonly open: readonly string[]; used: boolean; readonly folders: readonly string[]; readonly named?: Named; /** Nothing of the person's outside this folder is read (its real path). */ readonly only?: string; newFiles: string[] }
export const closedPlace = new AsyncLocalStorage<ClosedPlace>();

const SANDBOX = '/usr/bin/sandbox-exec';
export const closedPlaceAvailable = (): boolean => process.platform === 'darwin' && existsSync(SANDBOX);

const quoted = (path: string): string => `"${path.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
/** `HOME` as it is now: `os.homedir()` of Bun keeps the value the process started with. */
const userHome = (): string => process.env.HOME || homedir();
const real = (path: string): string => { try { return realpathSync(path); } catch { return path; } };

// What the closed place may not read, as patterns both sandbox-exec and this file understand. What is read there goes to the
// AI's company, so «it cannot be sent from here» is not enough. The same patterns pick the words of the question.
const anyCase = (word: string): string => word.replace(/[a-z]/g, (c) => `[${c}${c.toUpperCase()}]`);
/** A file named like a key or a sign-in. Source code named so («token.ts») stays readable. */
const NAMED = [
  `[/._-](${['api[_-]?key', 'apikey', 'token', 'tok', 'auth', 'session', 'cookie', 'credential', 'secret', 'password', 'passwd', 'bot[_-]?key'].map(anyCase).join('|')})[sS]?([._-][^/]*)?$`,
  `/[^/]*(${['api[_-]?key', 'token', 'credential', 'secret', 'bot[_-]?key'].map(anyCase).join('|')})[^/]*(/|$)`,
];
const SOURCE = '\\.(ts|tsx|js|jsx|mjs|cjs|py|pyc|pyi|md|css|swift|so|dylib|node|h|c|rs|go)$';
/** Folders for keys, wherever they are. */
export const KEY_FOLDERS: readonly string[] = ['.ssh', '.gnupg', '.aws', '.kube', '.docker', '.azure', '.oci', '.password-store', '.terraform.d'];
/** Kept wherever it is, whatever it ends in. */
const ALWAYS = [
  '/\\.(ssh|gnupg|aws|kube|docker|azure|oci|password-store|terraform\\.d)(/|$)',
  '/\\.(netrc|npmrc|pypirc|pgpass|git-credentials|zshrc|zshenv|zprofile|zlogin|profile|envrc)$',
  '/\\.(bash[^/]*|[^/]*_history)$',
  '/\\.env($|\\.)',
  `\\.(${['pem', 'key', 'p12', 'pfx', 'kdbx', 'tok', 'ovpn', 'mobileprovision'].map(anyCase).join('|')})$`,
  '\\.keychain[^/]*$',
  '/(id_rsa|id_ed25519|id_ecdsa)[^/]*$',
  '/\\.(elanous|claude|codex|gemini|grok)[^/]*(/|$)',
];
export const KEY_HOME_FOLDERS: readonly string[] = ['.cache', '.config', '.mozilla', '.local/share/keyrings', 'Library/Keychains', 'Library/Cookies', 'Library/LaunchAgents',
  'Library/Application Support', 'Library/Containers', 'Library/Group Containers', 'Library/Safari', 'Library/Messages', 'Library/Mail'];
/** The computer's own programs and libraries: names there are not anybody's keys. */
const SYSTEM = ['/System', '/usr/lib', '/usr/share', '/Library/Developer', '/private/etc/ssl', '/opt/homebrew/Cellar'];

// Apple's shells and `diff` keep their own short-lived files outside TMPDIR whatever they are told: a here-document or
// here-string (bash, sh: /var/tmp) and a `<(…)` given to diff (/tmp). Only files named as these are may be written; the
// folder's own «data» is what a shell looks at to see that it may write there, and it creates nothing.
const SHELL_OWN = ['^/private/var/tmp/sh-thd-[0-9]+$', '^/private/tmp/diff\\.[A-Za-z0-9]+$'];
const SHELL_OWN_FOLDERS = ['/private/var/tmp', '/private/tmp'];

// ATTACHMENTS-LEAVE-TMP — a file a person handed over lay in /tmp, where a command could read it. It now lies in the state folder,
// which is kept shut. In the owner's own turn the files of that very chat are opened again, one by one by their full name:
// `open` is that list. Nothing else of the folder is, and a file named like a key stays shut.
/** The patterns of `ALWAYS` without the one that shuts the state folder itself. */
const KEY_FILES = ALWAYS.filter((pattern) => !pattern.includes('elanous'));
const keyNamed = (path: string): boolean => KEY_FILES.some((pattern) => new RegExp(pattern).test(path))
  || (NAMED.some((pattern) => new RegExp(pattern).test(path)) && !new RegExp(SOURCE).test(path));

/** Whether a path is one of the places of keys and sign-ins. */
export function keptPlace(path: string, home = userHome(), own = process.env.ELANOUS_CONFIG_DIR, open: readonly string[] = []): boolean {
  if (open.includes(path)) return keyNamed(path);
  if ([...KEY_HOME_FOLDERS.map((folder) => join(home, folder)), '/Library/Keychains', ...(own ? [own] : [])].some((folder) => path === folder || path.startsWith(`${folder}/`))) return true;
  if (ALWAYS.some((pattern) => new RegExp(pattern).test(path))) return true;
  return NAMED.some((pattern) => new RegExp(pattern).test(path)) && !new RegExp(SOURCE).test(path);
}

/** What a program needs to start: the computer's own files. */
const TO_START = ['/usr/bin', '/usr/sbin', '/usr/lib', '/usr/libexec', '/usr/share', '/bin', '/sbin', '/System', '/Library/Apple', '/Library/Developer', '/dev',
  '/private/var/db/dyld', '/private/var/db/timezone', '/private/var/select', '/private/etc/localtime', '/private/etc/ssl',
  ...['/opt/homebrew', '/usr/local'].flatMap((base) => ['bin', 'lib', 'opt', 'Cellar'].map((folder) => join(base, folder)))];
const foldersAbove = (path: string): string[] => { const above = dirname(path); return above === path ? [path] : [path, ...foldersAbove(above)]; };
/** The last rules of the profile: outside `only`, the computer's own files and its scratch folder nothing is read, not even whether it is there.
 *  A folder above may be passed through, not listed. */
const onlyRules = (only: string, tmp: string): string[] => [
  // Both words: a rule above allows `file-read-data` by name for source files anywhere, and that one is stronger than `file-read*`.
  `(deny file-read* file-read-data (require-not (require-any ${[only, tmp, ...TO_START].map((path) => `(subpath ${quoted(path)})`).join(' ')})))`,
  `(allow file-read-metadata ${[...new Set([only, tmp, ...TO_START, '/etc', '/var', '/tmp'].flatMap(foldersAbove))].map((path) => `(literal ${quoted(path)})`).join(' ')})`,
  '(allow file-read-data (literal "/"))', // no program starts without it; it shows the names at the top of the disk, no more
];

export function closedPlaceProfile(tmp: string, home = real(userHome()), own = process.env.ELANOUS_CONFIG_DIR, newFiles: readonly string[] = [], open: readonly string[] = [], only?: string): string {
  const rule = (patterns: readonly string[]): string => patterns.map((pattern) => `(regex #"${pattern}")`).join(' ');
  const folders = (paths: readonly string[]): string => paths.map((path) => `(subpath ${quoted(path)})`).join(' ');
  return [
    '(version 1)',
    '(deny default)',
    '(import "system.sb")',
    '(deny network*)',
    '(deny process-info*)',
    '(allow process-info* (target self))',
    '(allow process-exec)',
    '(allow process-fork)',
    '(allow signal (target same-sandbox))',
    '(allow sysctl-read)',
    '(allow file-read*)',
    // Order matters: the last rule that fits wins.
    `(deny file-read-data ${rule(NAMED)})`,
    `(allow file-read-data (regex #"${SOURCE}") ${folders(SYSTEM)})`,
    `(deny file-read-data ${rule(ALWAYS)} ${folders([...KEY_HOME_FOLDERS.map((folder) => join(home, folder)), '/Library/Keychains', ...(own ? [real(own)] : [])])})`,
    ...open.filter((path) => !keyNamed(path)).map((path) => `(allow file-read-data (literal ${quoted(path)}))`),
    `(allow file-write* (subpath ${quoted(tmp)}))`,
    `(allow file-write* ${rule(SHELL_OWN)})`,
    `(allow file-write-data (literal "/dev/null") ${SHELL_OWN_FOLDERS.map((path) => `(literal ${quoted(path)})`).join(' ')})`,
    ...newFiles.map((path) => `(allow file-write* (literal ${quoted(path)}))`),
    ...(newFiles.length ? toolTempRules() : []),
    ...handFileRules(),
    ...(only ? onlyRules(only, tmp) : []),
  ].join('\n');
}

/** The argv of the command in the closed place. The environment starts empty: the server's own holds keys. */
export function closedPlaceArgv(command: readonly string[], tmp: string, newFiles: readonly string[] = [], open: readonly string[] = closedPlace.getStore()?.open ?? []): string[] {
  return ['/usr/bin/env', '-i', `PATH=${process.env.PATH ?? '/usr/bin:/bin'}`, `HOME=${userHome()}`, `TMPDIR=${tmp}`,
    `LANG=${process.env.LANG ?? 'en_US.UTF-8'}`, 'PYTHONDONTWRITEBYTECODE=1', `TMPPREFIX=${join(tmp, 'zsh')}`, SANDBOX, '-p', closedPlaceProfile(tmp, undefined, undefined, newFiles, open, closedPlace.getStore()?.only), ...command];
}

export interface AskWords { readonly en: string; readonly ko: string }
const WORDS = {
  keys: { en: 'It wants to look where keys and sign-ins are kept', ko: '열쇠나 로그인 정보가 있는 곳을 보려고 해요' },
  programs: { en: 'It wants to control another program or a setting of this computer', ko: '다른 프로그램이나 컴퓨터 설정을 건드리려고 해요' },
  network: { en: 'It wants to send or fetch over the internet', ko: '인터넷으로 보내거나 받으려고 해요' },
  behind: { en: 'It wants to start something that keeps running', ko: '뒤에서 계속 도는 일을 시작하려고 해요' },
  files: { en: 'It wants to change something on this computer', ko: '파일을 바꾸려고 해요' },
} as const;

/** The words of a command or an error message, read as paths. */
const paths = (text: string): string[] => [
  // A path with spaces stands between quotes in a command, and before the reason in an error line.
  ...Array.from(text.matchAll(/'([^'\n]+)'|"([^"\n]+)"/g), (found) => (found[1] ?? found[2])!),
  ...Array.from(text.matchAll(/(?:^|: )((?:\/|~\/)[^:\n]+): (?:Operation not permitted|Permission denied)/gm), (found) => found[1]!),
  ...(text.match(/[^\s'"`()<>|;&=,]+/g) ?? []).map((word) => word.replace(/:+$/, '')),
].map((word) => word.startsWith('~') ? join(userHome(), word.slice(1)) : word.startsWith('/') ? word : `/${word}`);
const touchesKept = (text: string, open: readonly string[] = []): boolean => paths(text).some((path) => (path.includes('.') || path.lastIndexOf('/') > 0) && keptPlace(path, undefined, undefined, open));
// These write their result to a file and say a refusal in words of their own.
const MAKES_A_FILE = /(^|\s)(--out|--output|-o)(\s|=)|(^|[\s;|&(/])(sips|ffmpeg|convert|magick|zip|tar)\s/;
// These reach other programs: tried in the closed place they would only fail in their own words, so they are asked about at once.
const PROGRAMS = /(^|[\s;|&(/])(osascript|open|launchctl|security|shortcuts|crontab|sudo|pbcopy|say|screencapture|defaults)(?=$|[\s;|&)])/;
const NETWORK_WORDS = /\b(curl|wget|ssh|scp|rsync|nc|ping|https?:\/\/|socket|urllib|requests|fetch)\b|git\s+(push|pull|fetch|clone)/i;
const REFUSED = /Operation not permitted|Permission denied|Read-only file system|PermissionError|\[Errno 1\]/;
const NO_NETWORK = /nodename nor servname|Could not resolve|Network is (unreachable|down)|name resolution|\bENOTFOUND\b|getaddrinfo/i; // `\b`: «ModuleNotFoundError» and «FileNotFoundError» are no network

/** What to ask before the command is even tried: it reaches another program or leaves something running. */
export function askAtOnce(command: string, background: boolean): AskWords | null {
  if (background) return WORDS.behind;
  return PROGRAMS.test(command) ? WORDS.programs : null;
}

/** `retry`: the person cannot be told what would change, so the AI hears the refusal first and these words wait for a second try. */
export interface Refusal extends AskWords { /** The file it was not let write. */ readonly path?: string; readonly keys?: boolean; readonly retry?: boolean }

export const OUTSIDE_CLOSED_PLACE: AskWords = { en: 'It wants to run this without the closed place', ko: '이 명령을 제한 없이 실행하려고 해요' };

/** A file that is not there yet in a folder for passing files: a program's scratch, not a change of the person's things. */
const scratch = (path: string): boolean => /^(\/private)?\/(var\/folders\/[^/]+\/[^/]+\/T|tmp|var\/tmp)\//.test(path) && !existsSync(path);

/** The one scratch of the system's own tools that may be refused without a word: the compiler finder's cache. */
const TOOL_CACHE = /couldn't create cache file '(\/private)?\/var\/folders\/[^/']+\/[^/']+\/T\/xcrun_db-[A-Za-z0-9]+'/;

/** The files the refusals name, best first. A name without a folder is taken only when it is one word or the command says it. */
function refusedFiles(command: string, refusedLines: string): string[] {
  const found: string[] = [];
  const out = /(?:--out|--output|-o)[\s=]+(?:'([^']+)'|"([^"]+)"|([^\s;|&]+))/.exec(command);
  const given = out?.[1] ?? out?.[2] ?? out?.[3];
  if (given) found.push(given);
  for (const line of refusedLines.split('\n')) {
    const path = /['"]((?:\/|~\/)[^'"\n]+)['"]/.exec(line)?.[1]
      ?? /((?:\/|~\/)[^:\n]+): (?:Operation not permitted|Permission denied)/.exec(line)?.[1]
      ?? /(?:Operation not permitted|Permission denied): '([^'\n]+)'/.exec(line)?.[1];
    if (path) { found.push(path); continue; }
    const word = /(?:^|: )(?:rename .+ to )?([^:\n]+): (?:Operation not permitted|Permission denied)/.exec(line)?.[1];
    if (word && (!word.includes(' ') || command.includes(word))) found.push(word);
  }
  return found;
}

/** Why the closed place stopped the command, or null when it ran to its end there (also when it failed on its own). */
export function closedPlaceRefusal(command: string, result: { exitCode?: number | null; stdout?: string; stderr?: string }, open: readonly string[] = []): Refusal | null {
  const failed = result.exitCode !== 0;
  const said = `${result.stderr ?? ''}\n${failed ? result.stdout ?? '' : ''}`;
  const refused = REFUSED.test(said) || /\[Errno 1\]/.test(result.stdout ?? '');
  const offline = NO_NETWORK.test(said);
  if (!refused && !offline && !(failed && (NETWORK_WORDS.test(command) || MAKES_A_FILE.test(command)))) return null;
  const refusedLines = said.split('\n').filter((line) => REFUSED.test(line)).join('\n');
  if (touchesKept(refusedLines, open) || (refused && touchesKept(command, open))) return { ...WORDS.keys, keys: true };
  if (offline || NETWORK_WORDS.test(command)) return WORDS.network;
  // Only that cache was refused: the tool did its work without it, and there is nothing to ask or to repeat.
  const lines = refusedLines.split('\n').filter(Boolean);
  if (lines.length && lines.every((line) => TOOL_CACHE.test(line))) return null;
  const files = refusedFiles(command, lines.filter((line) => !TOOL_CACHE.test(line)).join('\n'));
  const kept = files.find((file) => !scratch(file));
  const path = kept ?? files[0];
  const words = path ? { en: `${WORDS.files.en}: ${path}`, ko: `${WORDS.files.ko}: ${path}` } : OUTSIDE_CLOSED_PLACE;
  return kept ? { ...words, path: kept } : { ...words, retry: true };
}

const SEARCHES = /^\s*(?:cd\s+[^;&|]+&&\s*)?(?:git\s+(?:-C\s+\S+\s+)?grep|rg)\s/u;
/** How `git grep` and `rg` say that they passed over one file. */
const PASSED = /^(?:error: (?:failed to (?:stat|open)|unable to open) '([^']+)'|rg: (.+)): Operation not permitted(?: \(os error 1\))?$/u;

/** A search through a folder that found something and only passed over files named like keys on its way: their names, else null. It read
 *  none of them. A command that names such a place itself, that found nothing, or that was refused anything else is not one. */
export function passedOver(command: string, result: { stdout?: string; stderr?: string }): string[] | null {
  if (!SEARCHES.test(command) || !result.stdout?.trim() || touchesKept(command)) return null;
  const names = new Set<string>();
  for (const line of (result.stderr ?? '').split('\n').filter((one) => REFUSED.test(one))) {
    const found = PASSED.exec(line.trim()), path = found?.[1] ?? found?.[2];
    if (!path || !keptPlace(path.startsWith('/') ? path : `/${path.replace(/^\.\//u, '')}`)) return null;
    names.add(path.split('/').pop()!);
  }
  return names.size ? [...names] : null;
}
export const passedOverNote = (names: readonly string[]): string => `Skipped, not searched, because they are named like keys or sign-ins: ${names.slice(0, 20).join(', ')}${names.length > 20 ? ` and ${names.length - 20} more` : ''}. Do not say that something is not there if it could be in one of them. `; // not-policy: a line for the AI

const DELETES = /\b(rm|rmdir|unlink|shred|rmtree)\b|\bos\.remove\b|\bfs\.rm|--delete\b|\s-delete\b/iu;
/** `rm … || true` and `curl … >/dev/null 2>&1` end well although the closed place refused them: said outright, or the person hears that it was done. */
function notHappened(command: string): string {
  const what = [...(DELETES.test(command) ? ['delete'] : []), ...(NETWORK_WORDS.test(command) ? ['send or fetch'] : [])];
  return what.length ? ` This ${what.join(' and this ')} did NOT happen (except inside $TMPDIR), whatever the output says. Run exactly the same command again and the person is asked.` : '';
}

/** What the model is told about a run nobody was asked about. */
export const closedPlaceNote = (made: readonly string[], command = ''): string => (made.length
  ? `This ran for real on the person's computer and made: ${made.join(', ')}. The person has been told. Nothing else was written or sent.`
  : 'Ran in a closed place: nothing was sent, and nothing was written outside its own temporary folder except the short-lived files a shell or diff make for themselves (/var/tmp/sh-thd-*, /tmp/diff.*). If it was meant to change or send something, run the same command again and the person will be asked.') + notHappened(command);

/** For the AI alone, the first time the closed place refused something nobody can name. */
export const CLOSED_PLACE_ELSEWHERE = 'Ran in a closed place: something here tried to write outside its own $TMPDIR (/tmp counts as outside) and was refused, so that file was NOT written, even if the command ended well. $TMPDIR is emptied after each call. Work in $TMPDIR within one call or another way; if the file has to stay or something outside has to change, run the same command again and the person will be asked.';

/** Runs `run` in the closed place. `entered` is false when the command did not pass the shell door (nothing to report then). */
export async function inClosedPlace<T>(run: () => Promise<T>, folders: readonly string[] = [], named?: Named, open: readonly string[] = [], only?: string): Promise<{ result: T; entered: boolean; newFiles: string[] }> {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'elanous-closed-')));
  const place: ClosedPlace = { tmp, open, used: false, folders, ...(named ? { named } : {}), ...(only ? { only } : {}), newFiles: [] };
  try {
    const result = await closedPlace.run(place, run);
    return { result, entered: place.used, newFiles: place.newFiles };
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}
