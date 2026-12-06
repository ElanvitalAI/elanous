// MASS-KILL-TRAP (12-06 15:15 KST incident · 대표 «이런 사태가 발생되지 않게»): eln OP ran
//   pkill -f "rest.sh" -n 2>/dev/null
// meaning «kill the newest rest.sh». On macOS (BSD pkill) getopt stops at the first pattern, so the trailing `-n` became a
// SECOND pattern: every process whose argv contains «-n» got SIGTERM — 14 els holders (`--generation-nonce`), so the MK·UX·TC
// seat panes, hands and every SUP loop view died at once, plus nexus and the running rail wrapper (its lock stayed behind).
// Only the caller's own ancestors (the OP pane) survived, because pkill never matches its ancestors.
// Same class as the 11-20 «macOS pattern trap». The answer is not a prompt nobody is there to answer: a pattern kill that can
// reach the pane infrastructure is refused outright, with the safe form in the message (find the PID, kill that PID).
// Everything else — exact-PID `kill`, a narrow `pkill -f my-script.sh` — runs as before.
import { readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { inferHqRoot } from '../instance/work-root.js';

export interface MassKillTrap { readonly program: string; readonly reason: string }

const WRAPPERS = new Set(['sudo', 'doas', 'exec', 'command', 'nohup', 'time', 'nice', 'env', 'builtin', 'timeout', 'gtimeout']);
// Wrapper options that take a value (the value is not the wrapped program).
const WRAPPER_VALUE_FLAGS: Readonly<Record<string, ReadonlySet<string>>> = {
  sudo: new Set(['-u', '-g', '-h', '-p', '-U', '-C', '-D', '-R', '-T', '--user', '--group', '--host', '--prompt', '--chdir', '--chroot', '--command-timeout', '--other-user', '--close-from']),
  doas: new Set(['-u', '-C']),
  exec: new Set(['-a']),
  nice: new Set(['-n', '--adjustment']),
  env: new Set(['-u', '-C', '-S', '--unset', '--chdir', '--split-string']),
  timeout: new Set(['-k', '-s', '--kill-after', '--signal']),
  gtimeout: new Set(['-k', '-s', '--kill-after', '--signal']),
};
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh']);
// BSD/procps pkill options that take a value (the value is not a pattern).
const PKILL_VALUE_FLAGS = new Set(['-F', '-G', '-g', '-J', '-M', '-N', '-P', '-s', '-t', '-U', '-u', '-c', '--signal', '--parent', '--pgroup', '--session', '--terminal', '--euid', '--uid', '--group', '--pidfile', '--ns', '--nslist']);

// What a pane's process looks like from `ps -o command` — the holder carries the pane child's argv after `--`, so a pattern
// that names a seat's command, path or title also names its holder. A pattern that matches any of these kills panes.
// Seat-generic: one holder probe per seat name — the shipped seat set ⊕ every directory under ~/elanous-hq/{seats,hands}.
const DEFAULT_SEATS = ['OP', 'OPC', 'OPT', 'TC', 'MK', 'UX', 'COS', 'DSP', 'BRD', 'CLAUDE-OP', ...Array.from({ length: 40 }, (_, k) => `HAND-${String(k + 1).padStart(2, '0')}`)];
function seatNames(): string[] {
  const names = new Set(DEFAULT_SEATS);
  const home = process.env.HOME || homedir();
  for (const dir of ['seats', 'hands']) {
    try { for (const name of readdirSync(join(inferHqRoot(undefined, home), dir))) if (!name.startsWith('.')) names.add(name); } catch { /* absent */ }
  }
  return [...names];
}
/** The live holders' real command lines, rebuilt from their meta files (els/holders/<pane>.json: cwd · title · command) —
 *  whatever path or title a pane runs under. Best effort: unreadable metas are skipped. */
function liveHolderArgv(stateRoot: string): string[] {
  const dir = join(stateRoot, 'els', 'holders');
  let names: string[];
  try { names = readdirSync(dir).filter(name => name.endsWith('.json') && !name.endsWith('.snap.json')); } catch { return []; }
  const out: string[] = [];
  for (const name of names.slice(0, 500)) {
    try {
      const meta = JSON.parse(readFileSync(join(dir, name), 'utf8')) as { paneId?: unknown; cwd?: unknown; title?: unknown; command?: unknown };
      const command = Array.isArray(meta.command) ? meta.command.filter((part): part is string => typeof part === 'string') : [];
      out.push(`holder-main.ts --state-root ${stateRoot} --pane ${String(meta.paneId ?? '')} --cwd ${String(meta.cwd ?? '')} --title ${String(meta.title ?? '')} --generation-nonce 0 -- ${command.join(' ')}`);
    } catch { /* skip */ }
  }
  return out;
}

function infraArgv(): string[] {
  const home = process.env.HOME || homedir();
  const hq = inferHqRoot(undefined, home);
  const state = process.env.ELANOUS_STATE_ROOT || elanousStateRoot();
  // The install as this process sees it (…/node_modules/elanous) — the same tree the holders run from.
  const pkg = resolve(import.meta.dir, '..', '..');
  const bun = process.execPath;
  const holder = (seat: string, kind: string): string => `${bun} ${pkg}/src/els/holder-main.ts --state-root ${state} --pane p0123abcd --cwd ${join(hq, kind, seat)} --title ${seat} --generation-nonce 0 -- env ELANOUS_TRACK=${seat} eln`;
  return [
    ...seatNames().flatMap(seat => [holder(seat, 'seats'), holder(seat, 'hands')]),
    `${bun} ${pkg}/bin/elanous.mjs side serve`,
    `${bun} ${pkg}/bin/elanous.mjs nexus`,
    `${bun} ${pkg}/src/els/holder-main.ts --state-root ${state} --pane p0123abcd --cwd ${pkg} --title GUARDIAN --generation-nonce 0 -- ${bun} ${pkg}/bin/elanous.mjs loop view guardian --state-root ${state}`,
    `${bun} ${pkg}/src/els/holder-main.ts --state-root ${state} --pane p0123abcd --cwd ${hq} --title shell --generation-nonce 0 -- ${process.env.SHELL || 'zsh'}`,
    ...liveHolderArgv(state),
  ];
}
// Process names (pkill without -f · killall) of the same infrastructure.
const INFRA_NAMES: readonly string[] = ['bun', 'node', 'eln', 'elanous', 'zsh', 'bash', 'sh', 'codex', 'claude', 'launchd'];

const SAFE_FORM = 'kill by exact PID instead: `pgrep -fl <pattern>` to see what matches, then `kill <pid>`';

/** Quote-aware split of a shell command into simple-command argv (separators ; & | newline ( ) ` { }). Best effort. */
function segments(command: string): string[][] {
  const out: string[][] = [];
  let argv: string[] = [];
  let word = '';
  let inWord = false;
  let quote: string | null = null;
  const endWord = (): void => { if (inWord) argv.push(word); word = ''; inWord = false; };
  const endSegment = (): void => { endWord(); if (argv.length) out.push(argv); argv = []; };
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
    if (';&|\n()`{}'.includes(ch)) { endSegment(); continue; }
    if (ch === ' ' || ch === '\t' || ch === '\r') { endWord(); continue; }
    word += ch;
    inWord = true;
  }
  endSegment();
  // Redirections (`2>/dev/null`, `> out`, `&>log`) are not arguments.
  return out.map(argv => {
    const kept: string[] = [];
    for (let k = 0; k < argv.length; k += 1) {
      const w = argv[k]!;
      if (/^(?:\d*|&)[<>]+&?$/u.test(w)) { k += 1; continue; }
      if (/^(?:\d*|&)[<>]/u.test(w)) continue;
      kept.push(w);
    }
    return kept;
  }).filter(argv => argv.length > 0);
}

function unwrap(argv: readonly string[]): string[] {
  let rest = [...argv];
  for (;;) {
    while (rest.length > 1 && /^[A-Za-z_]\w*=/u.test(rest[0]!)) rest.shift();
    const program = rest[0] ? basename(rest[0]) : '';
    if (!WRAPPERS.has(program) || rest.length < 2) return rest;
    rest = rest.slice(1);
    // wrapper flags with their values (`sudo -u bob`, `timeout -k 1 5`), assignments, then `timeout`'s duration
    const valued = WRAPPER_VALUE_FLAGS[program] ?? new Set<string>();
    while (rest.length > 1 && (rest[0]!.startsWith('-') || /^[A-Za-z_]\w*=/u.test(rest[0]!))) {
      const flag = rest.shift()!;
      if (valued.has(flag) && rest.length > 1) rest.shift();
    }
    if (program.endsWith('timeout') && rest.length > 1 && /^\d+(?:\.\d+)?[smhd]?$/u.test(rest[0]!)) rest.shift();
  }
}

function shellBody(argv: readonly string[]): string | undefined {
  if (!argv[0] || !SHELLS.has(basename(argv[0]))) return undefined;
  const flag = argv.findIndex((token, index) => index > 0 && /^-[A-Za-z]*c[A-Za-z]*$/u.test(token));
  return flag > 0 ? argv[flag + 1] ?? '' : undefined;
}

function compiles(pattern: string): RegExp | null {
  try { return new RegExp(pattern, 'u'); } catch { try { return new RegExp(pattern); } catch { return null; } }
}

function pkillTrap(program: string, args: readonly string[]): MassKillTrap | null {
  let full = false;
  let exact = false;
  const patterns: string[] = [];
  let i = 0;
  // Leading options, BSD getopt style: stops at the first non-option word.
  for (; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === '--') { i += 1; break; }
    if (!arg.startsWith('-') || arg === '-') break;
    if (PKILL_VALUE_FLAGS.has(arg)) { i += 1; continue; }
    if (arg === '--full') { full = true; continue; }
    if (arg === '--exact') { exact = true; continue; }
    if (/^-[A-Za-z]+$/u.test(arg)) { if (arg.includes('f')) full = true; if (arg.includes('x')) exact = true; }
    // -9 · -TERM · -SIGKILL · -l · -n · -o … : no value
  }
  for (; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg.startsWith('-') && arg !== '-') {
      return { program, reason: `\`${program} … ${arg}\`: an option after the pattern is read as ANOTHER pattern by macOS (BSD) ${program} — «${arg}» matches every process whose command line contains it (els pane holders carry --generation-nonce: the 12-06 15:15 outage)` };
    }
    patterns.push(arg);
  }
  if (patterns.length === 0) return null;
  for (const pattern of patterns) {
    if (pattern.replace(/[.*+?^${}()|[\]\\]/gu, '').length < 3) return { program, reason: `\`${program}\` pattern «${pattern}» is too broad (under 3 literal characters)` };
    const re = compiles(exact ? `^(?:${pattern})$` : pattern);
    if (!re) continue;
    const pool = full ? infraArgv() : INFRA_NAMES;
    const hit = pool.find(text => re.test(text));
    if (hit) return { program, reason: `\`${program}${full ? ' -f' : ''}\` pattern «${pattern}» also matches the els pane / server / nexus processes (${full ? 'command line' : `name «${hit}»`}) — every seat, hand and loop view whose holder matches would die` };
  }
  return null;
}

function killallTrap(args: readonly string[]): MassKillTrap | null {
  const names = args.filter(arg => !arg.startsWith('-'));
  const hit = names.find(name => INFRA_NAMES.includes(basename(name)));
  return hit ? { program: 'killall', reason: `\`killall ${hit}\` kills every ${hit} process — els pane holders and seats included` } : null;
}

function segmentTrap(argv: readonly string[], depth: number): MassKillTrap | null {
  // `env -S '<command line>'` / `--split-string=…` runs that string as argv — judge it as a command of its own.
  for (let k = 0; k < argv.length - 1; k += 1) {
    if (basename(argv[k] ?? '') !== 'env') continue;
    for (let m = k + 1; m < argv.length; m += 1) {
      const flag = argv[m]!;
      const value = flag === '-S' || flag === '--split-string' ? argv[m + 1] : flag.startsWith('--split-string=') ? flag.slice('--split-string='.length) : flag.startsWith('-S') && flag.length > 2 ? flag.slice(2) : undefined;
      if (value !== undefined && depth <= 4) { const trap = commandTrap([value, ...argv.slice(m + 2)].join(' '), depth + 1); if (trap) return trap; }
      if (!flag.startsWith('-')) break;
    }
  }
  const words = unwrap(argv);
  if (!words[0]) return null;
  const body = shellBody(words);
  if (body !== undefined) return depth > 4 ? null : commandTrap(body, depth + 1);
  const program = basename(words[0]);
  if (program === 'pkill') return pkillTrap(program, words.slice(1));
  if (program === 'killall') return killallTrap(words.slice(1));
  // `pgrep … | xargs kill` carries the same trap: the pgrep pattern decides what dies.
  return null;
}

function commandTrap(command: string, depth: number): MassKillTrap | null {
  const parts = segments(command);
  const killsMatches = parts.some(p => { const w = unwrap(p); return basename(w[0] ?? '') === 'xargs' && w.slice(1).some(x => basename(x) === 'kill'); });
  for (const argv of parts) {
    const words = unwrap(argv);
    if (killsMatches && basename(words[0] ?? '') === 'pgrep') {
      const trap = pkillTrap('pgrep', words.slice(1));
      if (trap) return { program: 'pgrep | xargs kill', reason: trap.reason };
    }
    const trap = segmentTrap(argv, depth);
    if (trap) return trap;
  }
  return null;
}

/** Why this shell command is a pattern kill that can take down els panes, or null when it may run. */
export function massKillTrap(command: string): MassKillTrap | null {
  if (!/\b(?:pkill|killall|pgrep)\b/u.test(command)) return null;
  return commandTrap(command, 0);
}

/** The refusal line a Bash tool returns for a trapped command. */
export function massKillRefusal(trap: MassKillTrap): string {
  return `Bash refused (MASS-KILL-TRAP): ${trap.reason}. ${SAFE_FORM}.`;
}
