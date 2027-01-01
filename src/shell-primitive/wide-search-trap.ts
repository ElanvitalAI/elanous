// WIDE-SEARCH-TRAP (12-25 incident · WIDE-SEARCH-STOPPED-AT-THE-DOOR):
// A hand ran 7 HQ-wide searches in 80 minutes looking for one hold number; the hand disconnected, leaving searches burning
// 100% CPU for up to 37 minutes. Refuse HQ-wide, state-dir-wide, and home-wide searches at the shell door before spawn,
// and point to the narrow alternative (narrow subdir, git grep, git ls-files, 내부 문서 `_index`).
// Only at headquarters: the same door serves the chat on a person's own computer, where «find this file on my computer» searches the home folder.
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, posix } from 'node:path';

export interface WideSearchTrap {
  readonly program: string;
  readonly target: string;
  readonly reason: string;
  readonly suggestion: string;
}

const SEARCH_BINS = new Set(['grep', 'egrep', 'fgrep', 'ugrep', 'rg', 'find']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh']);
const WRAPPERS = new Set(['sudo', 'doas', 'exec', 'command', 'nohup', 'time', 'nice', 'ionice', 'env', 'builtin', 'timeout', 'gtimeout']);
const WRAPPER_VALUE_FLAGS: Readonly<Record<string, ReadonlySet<string>>> = {
  sudo: new Set(['-u', '-g', '-h', '-p', '-U', '-C', '-D', '-R', '-T', '--user', '--group', '--host', '--prompt', '--chdir', '--chroot', '--command-timeout', '--other-user', '--close-from']),
  doas: new Set(['-u', '-C']),
  exec: new Set(['-a']),
  nice: new Set(['-n', '--adjustment']),
  env: new Set(['-u', '-C', '-S', '--unset', '--chdir', '--split-string']),
  timeout: new Set(['-k', '-s', '--kill-after', '--signal']),
  gtimeout: new Set(['-k', '-s', '--kill-after', '--signal']),
};

const GREP_VALUE_LONG_FLAGS = new Set([
  '--regexp', '--file', '--max-count', '--after-context', '--before-context', '--context',
  '--include', '--exclude', '--exclude-dir', '--exclude-from', '--label', '--binary-files',
  '--color', '--colour', '--devices', '--directories', '--glob', '--iglob', '--type',
  '--type-not', '--type-add', '--threads', '--max-columns', '--encoding', '--replace',
  '--max-depth', '--maxdepth', '--path-separator', '--sort', '--sortr', '--engine', '--pre', '--pre-glob', '--hostname-bin',
]);

export const DEFAULT_WIDE_ROOTS: readonly string[] = ['/elanous-hq', '/.elanous', '/seat-state'];
const HOME_DIR_RE = /^\/(?:Users|home)\/[^/]+$/u;
const WIDE_ENV_RE = /^\$(?:\{?(?:HOME|ELANOUS_STATE_DIR|ELANOUS_HQ(?:_ROOT)?)\}?)$/u;

/** Quote-aware split of a shell command into simple-command argv (separators ; & | newline ( ) ` { }). Best effort. */
export function splitShellSegments(command: string): string[][] { return splitPipedSegments(command).map(seg => seg.argv); }

/** The same, and whether each command reads a pipe or a redirected file on its standard input. */
function splitPipedSegments(command: string): { argv: string[]; reads: boolean }[] {
  const out: { argv: string[]; reads: boolean }[] = [];
  let piped = false;
  let argv: string[] = [];
  let word = '';
  let inWord = false;
  let quote: string | null = null;
  const endWord = (): void => { if (inWord) argv.push(word); word = ''; inWord = false; };
  const endSegment = (): void => { endWord(); if (argv.length) { out.push({ argv, reads: piped }); piped = false; } argv = []; };
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i]!;
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === '\\' && quote === '"' && i + 1 < command.length) { word += command[i + 1]!; i += 1; }
      else word += ch;
      continue;
    }
    if (ch === '\\' && i + 1 < command.length) { word += command[i + 1]!; inWord = true; i += 1; continue; }
    if (ch === '"' || ch === "'") { quote = ch; inWord = true; continue; }
    if (ch === '|') { endSegment(); piped = command[i + 1] !== '|' && command[i - 1] !== '|'; continue; }
    if (';&\n()`{}'.includes(ch)) { endSegment(); continue; }
    if (ch === ' ' || ch === '\t' || ch === '\r') { endWord(); continue; }
    word += ch;
    inWord = true;
  }
  endSegment();
  // Strip shell redirections (`2>/dev/null`, `> out`, `&>log`) so they are not treated as search targets.
  return out.map(({ argv: seg, reads }) => {
    const kept: string[] = [];
    let stdin = reads;
    for (let k = 0; k < seg.length; k += 1) {
      const w = seg[k]!;
      if (/^0?<(?![&(])/u.test(w)) stdin = true;
      if (/^(?:\d*|&)(?:>>?|<<?|<&|>&|<<<)$/u.test(w)) { k += 1; continue; }
      if (/^(?:\d*|&)(?:>>?|<<?|<&|>&)/u.test(w)) continue;
      kept.push(w);
    }
    return { argv: kept, reads: stdin };
  }).filter(seg => seg.argv.length > 0);
}

/** Strip leading `VAR=val` assignments and wrapper commands (`env`, `timeout`, `sudo`, ...). */
export function unwrapCommandPrefix(argv: readonly string[]): string[] {
  let i = 0;
  while (i < argv.length) {
    const word = argv[i]!;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/u.test(word)) { i += 1; continue; }
    const base = basename(word);
    if (!WRAPPERS.has(base)) break;
    i += 1;
    const valueFlags = WRAPPER_VALUE_FLAGS[base];
    while (i < argv.length && argv[i]!.startsWith('-') && argv[i] !== '--') {
      const flag = argv[i]!;
      i += 1;
      if (base === 'env' && (flag === '-S' || flag === '--split-string') && i < argv.length) {
        return unwrapCommandPrefix([...splitShellSegments(argv[i]!)[0] ?? [], ...argv.slice(i + 1)]);
      }
      if (base === 'env' && flag.startsWith('--split-string=')) {
        return unwrapCommandPrefix([...splitShellSegments(flag.slice('--split-string='.length))[0] ?? [], ...argv.slice(i)]);
      }
      if (valueFlags?.has(flag)) i += 1;
    }
    if (argv[i] === '--') i += 1;
    if ((base === 'timeout' || base === 'gtimeout') && i < argv.length) i += 1; // duration argument
  }
  return argv.slice(i);
}

/** If `argv` is `sh|bash|zsh|dash|ksh ... -c <body>`, return `<body>`. */
export function extractShellBody(argv: readonly string[]): string | undefined {
  if (!argv[0] || !SHELLS.has(basename(argv[0]))) return undefined;
  let i = 1;
  while (i < argv.length) {
    const flag = argv[i]!;
    if (flag === '--') { i += 1; break; }
    if (!flag.startsWith('-')) return undefined;
    if (flag === '-o' || flag === '+o') { i += 2; continue; }
    if (/^-[^-]*c[^-]*$/u.test(flag)) return argv[i + 1];
    i += 1;
  }
  return undefined;
}

/** Extract search target paths from `bin` and its `args` (pure). */
export function extractSearchTargets(bin: string, args: readonly string[]): { targets: string[]; implicitDot: boolean } {
  if (bin === 'find') {
    const targets: string[] = [];
    let afterDoubleDash = false;
    for (let k = 0; k < args.length; k += 1) {
      const arg = args[k]!;
      if (!afterDoubleDash && targets.length === 0) {
        if (arg === '--') { afterDoubleDash = true; continue; }
        if (arg === '-D') { k += 1; continue; }
        if (arg === '-H' || arg === '-L' || arg === '-P' || /^-O\d*$/u.test(arg)) continue;
      }
      if (arg === '!' || arg === '(' || arg.startsWith('-')) break;
      targets.push(arg);
    }
    return { targets, implicitDot: targets.length === 0 };
  }

  const shortValueFlags = bin === 'rg'
    ? new Set(['e', 'f', 'm', 'A', 'B', 'C', 'g', 't', 'T', 'j', 'M', 'E', 'r', 'd'])
    : new Set(['e', 'f', 'm', 'A', 'B', 'C', 'd', 'D']);
  let hasExplicitPattern = false;
  let isRecursive = bin === 'rg' || bin === 'ugrep';
  let afterDoubleDash = false;
  const positionals: string[] = [];
  for (let k = 0; k < args.length; k += 1) {
    const arg = args[k]!;
    if (!afterDoubleDash && arg === '--') { afterDoubleDash = true; continue; }
    if (!afterDoubleDash && arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      const flag = eq >= 0 ? arg.slice(0, eq) : arg;
      if (flag === '--regexp' || flag === '--file' || (bin === 'rg' && flag === '--files')) hasExplicitPattern = true;
      if (flag === '--recursive' || arg === '--directories=recurse') isRecursive = true;
      if (eq < 0 && GREP_VALUE_LONG_FLAGS.has(flag)) {
        if ((flag === '--directories' || flag === '--devices') && args[k + 1] === 'recurse') isRecursive = true;
        k += 1;
      }
      continue;
    }
    if (!afterDoubleDash && arg.startsWith('-') && arg.length > 1) {
      let takesNext = false;
      for (let c = 1; c < arg.length; c += 1) {
        const ch = arg[c]!;
        if (ch === 'e' || ch === 'f') hasExplicitPattern = true;
        if (ch === 'r' || ch === 'R') isRecursive = true;
        if (shortValueFlags.has(ch)) {
          if ((ch === 'd' || ch === 'D') && c === arg.length - 1 && args[k + 1] === 'recurse') isRecursive = true;
          takesNext = c === arg.length - 1;
          break;
        }
      }
      if (takesNext) k += 1;
      continue;
    }
    positionals.push(arg);
  }
  const targets = hasExplicitPattern ? positionals : positionals.slice(1);
  return { targets, implicitDot: targets.length === 0 && isRecursive };
}

function normalizePath(p: string): string {
  return p === '/' ? '/' : p.replace(/\/+$/u, '');
}

function matchesWideRoot(clean: string, wideRoots: readonly string[]): boolean {
  if (!clean) return false;
  if (clean === '~' || clean === '/' || WIDE_ENV_RE.test(clean) || HOME_DIR_RE.test(clean)) return true;
  const home = process.env.HOME?.trim() || homedir();
  if (home && clean === normalizePath(home)) return true;
  const stateDir = process.env.ELANOUS_STATE_DIR?.trim();
  if (stateDir && clean === normalizePath(stateDir)) return true;
  const normalizedRoots = new Set(wideRoots.map(normalizePath));
  if (normalizedRoots.has(clean)) return true;
  const rootBasenames = new Set(wideRoots.map(r => normalizePath(r).split('/').pop()!).filter(Boolean));
  const last = clean.split('/').pop() ?? '';
  return Boolean(last && rootBasenames.has(last) && (clean === last || clean.endsWith(`/${last}`)));
}

/** True if `target` (optionally resolved against `cwd`) points at HQ root, state root, home dir, or `/`. */
export function isWideSearchTarget(
  target: string,
  cwd?: string,
  wideRoots: readonly string[] = DEFAULT_WIDE_ROOTS,
): boolean {
  const clean = normalizePath(target);
  if (matchesWideRoot(clean, wideRoots)) return true;
  if (!cwd) return false;
  const isRelative = !clean.startsWith('/') && !clean.startsWith('~') && !clean.startsWith('$');
  if (!isRelative) return false;
  const resolved = normalizePath(posix.resolve(normalizePath(cwd), clean));
  return matchesWideRoot(resolved, wideRoots);
}

const SHALLOW_LEVELS = 2; // not-policy: a look at the top two levels ends at once, on any disk
/** `find -maxdepth 1|2`, `rg --max-depth 1|2`, `rg -d 1|2`: the top of a folder, not a search through it. */
function isShallow(program: string, args: readonly string[]): boolean {
  const flags = program === 'find' ? ['-maxdepth'] : program === 'rg' ? ['--max-depth', '--maxdepth', '-d'] : [];
  const given = args.flatMap((arg, k) => flags.includes(arg) ? [args[k + 1]] : flags.some(f => f.startsWith('--') && arg.startsWith(`${f}=`)) ? [arg.slice(arg.indexOf('=') + 1)] : /^-d\d+$/u.test(arg) && program === 'rg' ? [arg.slice(2)] : []);
  const last = given.at(-1);
  return last !== undefined && /^\d+$/u.test(last) && Number(last) <= SHALLOW_LEVELS;
}

/** Headquarters: the machine with its folder, or the one the ledger names. A role that cannot be read is not headquarters. */
export function atHeadquarters(): boolean {
  if (existsSync(`${normalizePath(process.env.HOME?.trim() || homedir())}${DEFAULT_WIDE_ROOTS[0]}`)) return true;
  try { return (require('../kit/heavy-offload/live.js') as typeof import('../kit/heavy-offload/live.js')).onHq(); } catch { return false; }
}

function buildSuggestion(program: string, target: string): string {
  if (program === 'find') {
    return `use \`git ls-files <subdir>\` or \`find <narrow-subdir> ...\` (or check \`docs/_index.md\`) instead of scanning ${target}`;
  }
  return `use \`rg <pattern> <narrow-subdir>\` (e.g. \`src/\` or \`docs/\`), \`git grep <pattern>\`, or \`docs/_index.md\` instead of scanning ${target}`;
}

function checkSegment(argv: readonly string[], cwd: string | undefined, depth: number, reads = false): WideSearchTrap | null {
  const words = unwrapCommandPrefix(argv);
  if (!words[0]) return null;
  const body = extractShellBody(words);
  if (body !== undefined) return depth > 4 ? null : checkCommand(body, cwd, depth + 1);
  const program = basename(words[0]);
  if (!SEARCH_BINS.has(program)) return null;
  if (isShallow(program, words.slice(1))) return null;
  const { targets, implicitDot } = extractSearchTargets(program, words.slice(1));
  // `… | rg word` without a path searches what it is given, not the folder.
  const candidates = implicitDot && cwd && !(reads && program === 'rg') ? ['.'] : targets;
  for (const target of candidates) {
    if (isWideSearchTarget(target, cwd, DEFAULT_WIDE_ROOTS)) {
      const displayTarget = target === '.' && cwd ? cwd : target;
      return {
        program,
        target: displayTarget,
        reason: `${program} targets wide directory ${displayTarget}`,
        suggestion: buildSuggestion(program, displayTarget),
      };
    }
  }
  return null;
}

function resolveCdTarget(raw: string, cwd: string | undefined): string {
  const clean = normalizePath(raw);
  if (clean === '~' || clean === '$HOME' || clean === '${HOME}') return process.env.HOME?.trim() || homedir();
  if (clean.startsWith('~/')) return posix.join(process.env.HOME?.trim() || homedir(), clean.slice(2));
  if (clean.startsWith('/')) return clean;
  return cwd ? posix.resolve(normalizePath(cwd), clean) : clean;
}

function checkCommand(command: string, initialCwd: string | undefined, depth: number): WideSearchTrap | null {
  let cwd = initialCwd;
  for (const { argv: seg, reads } of splitPipedSegments(command)) {
    const words = unwrapCommandPrefix(seg);
    if (words[0] === 'cd' && words[1]) {
      cwd = resolveCdTarget(words[1], cwd);
      continue;
    }
    const trap = checkSegment(seg, cwd, depth, reads);
    if (trap) return trap;
  }
  return null;
}

/** At headquarters: reject HQ-wide, state-dir-wide, and home-wide search commands before execution. Null when narrow, shallow, or on any other machine. */
export function wideSearchTrap(command: string, cwd?: string): WideSearchTrap | null {
  if (!/\b(?:grep|egrep|fgrep|ugrep|rg|find)\b/u.test(command)) return null;
  const trap = checkCommand(command, cwd, 0);
  return trap && atHeadquarters() ? trap : null;
}

/** Argv variant for RunShell / relaxHold. */
export function wideSearchTrapArgv(argv: readonly string[], cwd?: string): WideSearchTrap | null {
  if (!argv[0]) return null;
  const trap = checkSegment(argv, cwd, 0);
  return trap && atHeadquarters() ? trap : null;
}

/** The user-facing refusal message with the alternative command. */
export function wideSearchRefusal(trap: WideSearchTrap, surface: 'Bash' | 'RunShell' | 'PowerShell' = 'Bash'): string {
  return `${surface} refused (WIDE-SEARCH-TRAP): ${trap.reason}. ${trap.suggestion}.`;
}
