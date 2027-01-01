// HARNESS-PROTECTED-ZONES (대표 12-04 15:27 · 15:28) — the harness child's write policy, inverted to a deny-list.
//
// S: the boundary was fail-closed — any command outside a ~60-name read-only table, and any write outside the capsule
//    worktree, was refused. That blocked the 7 verbs (watch · research · decide · make · execute · verify · remember):
//    curl, python3, eln, gh, npm, mkdir, pandoc, ssh, writes to ~/Documents · seat-state · a non-git project folder.
// C: 대표 policy (11-23) is relaxed-by-default: allow, refuse only the destructive. 15:28: cwd moves and varied work are normal.
// Q: what still needs refusing? A: four protected zones + a destructive-op set, declared as data in
//    graphs/policies/harness-protected-zones.yaml. Everything else is allowed; opaque commands are logged.
//
// Faces: observe = debug.log('harness.boundary', 'main-tree-reject' | 'destructive-reject' | 'opaque-allow') ·
//        judge = this file (pure over the YAML policy + git layout) · repair/hand-off = each refusal carries the zone's hint.

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { parse } from 'yaml';
import { findGitDir } from '../git-fs/locate.js';
import { debug } from '../debug/log.js';
import { DEFAULT_SEAT_STATE_SEGMENTS } from '../kit/resource-facts/defaults.js';

export type ProtectedZone =
  | { id: string; kind: 'same-repo-checkout'; hint: string }
  | { id: string; kind: 'path'; paths: string[]; hint: string }
  | { id: string; kind: 'basename'; names: string[]; hint: string };

export interface DestructiveRule {
  id: string;
  hint: string;
  command?: string;
  subcommand?: string;
  flags_any?: string[];
  refspec_prefix_any?: string[];
  actions?: string[];
  api_methods?: string[];
  commands?: string[];
  command_prefixes?: string[];
  dd_device_output?: boolean;
  rm_recursive_on_ancestors_of_home?: boolean;
}

export interface WriterRule {
  command: string;
  operands?: 'all' | 'first' | 'last' | 'all-but-first';
  value_flags?: string[];
}

export interface ProtectedZonesPolicy {
  zones: ProtectedZone[];
  destructive: DestructiveRule[];
  writers: WriterRule[];
  /** Guardian (classifyDestructive) reasons that a harness child need not ask about once the zone judgement is clear. */
  guardian_waived_when_zone_clear: string[];
}

export const protectedZonesPolicyPath = (root = resolve(import.meta.dir, '../..')): string =>
  join(root, 'graphs', 'policies', 'harness-protected-zones.yaml');

/** A missing or broken policy keeps the structural zone (other checkouts of this repo) and says so loudly. */
const STRUCTURAL_ONLY: ProtectedZonesPolicy = {
  zones: [{ id: 'other-live-checkout', kind: 'same-repo-checkout', hint: 'another session is working in that checkout' }],
  destructive: [],
  writers: [],
  guardian_waived_when_zone_clear: [],
};

let cached: { path: string; policy: ProtectedZonesPolicy } | null = null;
let override: ProtectedZonesPolicy | null = null;

/** Test seam — replaces the policy (null = back to the YAML). */
export function __setProtectedZonesPolicyForTesting(policy: ProtectedZonesPolicy | null): void {
  override = policy;
  cached = null;
}

export function parseProtectedZonesPolicy(text: string): ProtectedZonesPolicy {
  const doc = parse(text) as Partial<ProtectedZonesPolicy> | null;
  if (!doc || !Array.isArray(doc.zones)) throw new Error('harness-protected-zones: zones missing');
  return {
    zones: doc.zones,
    destructive: Array.isArray(doc.destructive) ? doc.destructive : [],
    writers: Array.isArray(doc.writers) ? doc.writers : [],
    guardian_waived_when_zone_clear: Array.isArray(doc.guardian_waived_when_zone_clear) ? doc.guardian_waived_when_zone_clear : [],
  };
}

export function loadProtectedZonesPolicy(path = protectedZonesPolicyPath()): ProtectedZonesPolicy {
  if (override) return override;
  if (cached && cached.path === path) return cached.policy;
  let policy = STRUCTURAL_ONLY;
  try {
    policy = parseProtectedZonesPolicy(readFileSync(path, 'utf8'));
  } catch (error) {
    try { debug.log('harness.boundary', 'anomaly.zones-policy-unreadable', { path, error: String(error) }, { level: 'warn' }); } catch { /* fail-soft */ }
  }
  cached = { path, policy };
  return policy;
}

function home(env: NodeJS.ProcessEnv = process.env): string {
  return env.HOME?.trim() || homedir();
}

/** `~` / `$HOME` / `{hq}` (the HQ folder from resource-facts defaults) expansion for a literal path word. */
export function expandHome(raw: string, env: NodeJS.ProcessEnv = process.env): string {
  if (raw === '{hq}') return join(home(env), DEFAULT_SEAT_STATE_SEGMENTS[0]!);
  if (raw.startsWith('{hq}/')) return join(home(env), DEFAULT_SEAT_STATE_SEGMENTS[0]!, raw.slice(5));
  if (raw === '~') return home(env);
  if (raw.startsWith('~/')) return join(home(env), raw.slice(2));
  if (raw === '$HOME' || raw === '${HOME}') return home(env);
  if (raw.startsWith('$HOME/')) return join(home(env), raw.slice(6));
  if (raw.startsWith('${HOME}/')) return join(home(env), raw.slice(8));
  return raw;
}

function globToRegExp(pattern: string): RegExp {
  let out = '';
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!;
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        // `/**` also matches the directory itself
        if (out.endsWith('/')) out = `${out.slice(0, -1)}(?:/.*)?`;
        else out += '.*';
        i++;
      } else {
        out += '[^/]*';
      }
    } else if (ch === '?') {
      out += '[^/]';
    } else {
      out += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${out}$`);
}

function within(target: string, root: string): boolean {
  const rel = relative(resolve(root), resolve(target));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

export interface ZoneHit { id: string; hint: string }

/**
 * Which protected zone (if any) a canonical write target falls in. The capsule's own boundary always wins (allow).
 * `boundary` null = no own tree known: only the data zones apply (the structural zone needs a repository to compare).
 */
export function protectedZoneFor(
  target: string,
  boundary: string | null,
  env: NodeJS.ProcessEnv = process.env,
  policy: ProtectedZonesPolicy = loadProtectedZonesPolicy(),
): ZoneHit | null {
  if (boundary && within(target, boundary)) return null;
  for (const zone of policy.zones) {
    if (zone.kind === 'path') {
      for (const pattern of zone.paths ?? []) {
        const abs = expandHome(pattern, env);
        if (globToRegExp(abs).test(target)) return { id: zone.id, hint: zone.hint };
      }
    } else if (zone.kind === 'basename') {
      const name = basename(target);
      if ((zone.names ?? []).some((n) => globToRegExp(n).test(name))) return { id: zone.id, hint: zone.hint };
    } else if (zone.kind === 'same-repo-checkout') {
      if (!boundary) continue;
      const own = findGitDir(boundary);
      if (!own) continue;
      const located = findGitDir(nearestExisting(target));
      if (located && located.commonGitDir === own.commonGitDir && resolve(located.root) !== resolve(own.root)) {
        return { id: zone.id, hint: zone.hint };
      }
    }
  }
  return null;
}

/** A declared path zone that lives inside `dir` (its literal prefix before the first glob is within `dir`). */
export function zoneBeneath(dir: string, policy: ProtectedZonesPolicy, env: NodeJS.ProcessEnv): ZoneHit | null {
  for (const zone of policy.zones) {
    if (zone.kind !== 'path') continue;
    for (const pattern of zone.paths ?? []) {
      const abs = expandHome(pattern, env);
      const literal = abs.split(/[*?]/, 1)[0]!.replace(/\/[^/]*$/, '') || '/';
      if (literal !== '/' && within(literal, dir)) return { id: zone.id, hint: zone.hint };
    }
  }
  return null;
}

function nearestExisting(p: string): string {
  let cur = resolve(p);
  for (let i = 0; i < 128; i++) {
    if (existsSync(cur)) return cur;
    const parent = resolve(cur, '..');
    if (parent === cur) break;
    cur = parent;
  }
  return cur;
}

// ── command segmentation ─────────────────────────────────────────────────────────────────────────────────────────

export interface CommandSegment {
  argv: string[];
  /** Files this segment's `>` / `>>` / `&>` redirects write (raw words). */
  redirectOut: string[];
}

/**
 * Splits a shell line into simple-command segments: unquoted `| || && ; & newline ( ) $( ` ` all separate.
 * Heredoc bodies are skipped (their text is data, not commands). Not a shell — a conservative reader for the deny-list.
 */
export function commandSegments(command: string): CommandSegment[] {
  const segments: CommandSegment[] = [];
  let argv: string[] = [];
  let redirectOut: string[] = [];
  let word = '';
  let wordStarted = false;
  let quote: '"' | "'" | null = null;
  let pendingRedirect: 'out' | 'in' | 'heredoc' | null = null;
  const heredocs: string[] = [];
  const pushWord = () => {
    if (!wordStarted) return;
    if (pendingRedirect === 'out') redirectOut.push(word);
    else if (pendingRedirect === 'heredoc') heredocs.push(word);
    else if (pendingRedirect !== 'in') argv.push(word);
    pendingRedirect = null;
    word = '';
    wordStarted = false;
  };
  const endSegment = () => {
    pushWord();
    if (argv.length || redirectOut.length) segments.push({ argv, redirectOut });
    argv = [];
    redirectOut = [];
  };
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!;
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === '\\' && quote === '"' && i + 1 < command.length) word += command[++i];
      else word += ch;
      continue;
    }
    if (ch === '\\') {
      if (command[i + 1] === '\n') { i++; continue; }
      if (i + 1 < command.length) { word += command[++i]; wordStarted = true; }
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; wordStarted = true; continue; }
    if (ch === '\n') {
      endSegment();
      // skip heredoc bodies
      while (heredocs.length) {
        const delim = heredocs.shift()!.replace(/^-/, '');
        let end = command.indexOf('\n', i + 1);
        for (;;) {
          const line = command.slice(i + 1, end < 0 ? undefined : end);
          i = end < 0 ? command.length : end;
          if (line.trim() === delim || end < 0) break;
          end = command.indexOf('\n', i + 1);
        }
      }
      continue;
    }
    if (/\s/.test(ch)) { pushWord(); continue; }
    if (ch === '|' || ch === ';' || ch === '&' || ch === '(' || ch === ')' || ch === '`') {
      if (ch === '&' && command[i + 1] === '>') { pushWord(); pendingRedirect = 'out'; i += command[i + 2] === '>' ? 2 : 1; continue; }
      if (ch === '&' && /\d/.test(word) && wordStarted && command[i - 1] === '>') { word += ch; continue; }
      endSegment();
      if ((ch === '|' || ch === '&') && command[i + 1] === ch) i++;
      continue;
    }
    if (ch === '$' && command[i + 1] === '(') { endSegment(); i++; continue; }
    if (ch === '>' || ch === '<') {
      // fd prefix like `2>` — drop the digits we just read as a word
      if (wordStarted && /^\d+$/.test(word)) { word = ''; wordStarted = false; } else pushWord();
      if (ch === '<' && command[i + 1] === '<') {
        pendingRedirect = 'heredoc';
        i++;
        if (command[i + 1] === '<') { i++; pendingRedirect = 'in'; } // here-string
        if (command[i + 1] === '-') i++;
        continue;
      }
      if (ch === '>' && command[i + 1] === '&') {
        // `>&2` / `2>&1` — fd duplication, not a file
        i++;
        while (/\d|-/.test(command[i + 1] ?? '')) i++;
        continue;
      }
      if (ch === '>' && command[i + 1] === '>') i++;
      if (ch === '>' && command[i + 1] === '|') i++;
      pendingRedirect = ch === '>' ? 'out' : 'in';
      continue;
    }
    word += ch;
    wordStarted = true;
  }
  endSegment();
  return segments.map((s) => ({ argv: s.argv, redirectOut: s.redirectOut.filter((t) => t !== '/dev/null' && t !== '/dev/stderr' && t !== '/dev/stdout') }));
}

const PREFIX_RUNNERS = new Set(['env', 'nice', 'nohup', 'stdbuf', 'command', 'time', 'timeout', 'xargs', 'exec', 'builtin', 'caffeinate', 'ionice', 'chrt']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh']);

/** Strips env assignments and command-prefix runners (`env A=1 nice -n 5 timeout 30 x`) → the real argv. */
export function realArgv(argv: readonly string[]): string[] {
  let rest = [...argv];
  for (let guard = 0; guard < 8; guard++) {
    while (rest[0] && /^[A-Za-z_][A-Za-z0-9_]*=/.test(rest[0])) rest.shift();
    const head = basename(rest[0] ?? '');
    if (!PREFIX_RUNNERS.has(head)) break;
    rest.shift();
    while (rest[0] && (rest[0].startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(rest[0]))) {
      const flag = rest.shift()!;
      if (head === 'nice' && flag === '-n') rest.shift();
      if (head === 'timeout' && (flag === '-s' || flag === '-k' || flag === '--signal' || flag === '--kill-after')) rest.shift();
    }
    if (head === 'timeout' && rest[0] && /^\d/.test(rest[0])) rest.shift();
  }
  return rest;
}

function shellPayload(argv: readonly string[]): string | null {
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith('-') && !a.startsWith('--') && a.slice(1).includes('c')) return argv[i + 1] ?? null;
  }
  return null;
}

export interface DestructiveHit { id: string; hint: string }

function isAncestorOrSelfOfHome(target: string, env: NodeJS.ProcessEnv): boolean {
  return within(home(env), target);
}

function matchDestructive(argv: readonly string[], cwd: string, policy: ProtectedZonesPolicy, env: NodeJS.ProcessEnv): DestructiveHit | null {
  const head = basename(argv[0] ?? '');
  for (const rule of policy.destructive) {
    if (rule.commands?.includes(head)) return { id: rule.id, hint: rule.hint };
    if (rule.command_prefixes?.some((p) => head.startsWith(p))) return { id: rule.id, hint: rule.hint };
    if (rule.dd_device_output && head === 'dd' && argv.some((a) => a.startsWith('of=/dev/') && !/^of=\/dev\/(null|stdout|stderr)$/.test(a))) {
      return { id: rule.id, hint: rule.hint };
    }
    if (rule.rm_recursive_on_ancestors_of_home && head === 'rm') {
      const flags = argv.slice(1).filter((a) => a.startsWith('-') && a !== '--');
      const recursive = flags.some((f) => f === '--recursive' || (/^-[a-zA-Z]+$/.test(f) && /[rR]/.test(f)));
      if (recursive) {
        const operands = argv.slice(1).filter((a) => !a.startsWith('-'));
        if (operands.some((o) => isAncestorOrSelfOfHome(resolve(cwd, expandHome(o, env)), env))) return { id: rule.id, hint: rule.hint };
        // a recursive delete of a folder that CONTAINS a declared zone (rm -rf ~/.elanous) is a delete of that zone
        for (const o of operands) {
          const beneath = zoneBeneath(resolve(cwd, expandHome(o, env)), policy, env);
          if (beneath) return beneath;
        }
      }
    }
    if (rule.command && rule.command === head) {
      const rest = argv.slice(1);
      if (head === 'git') {
        let i = 0;
        while (i < rest.length && rest[i]!.startsWith('-')) i += rest[i] === '-C' || rest[i] === '-c' || rest[i] === '--git-dir' || rest[i] === '--work-tree' ? 2 : 1;
        if (rest[i] !== rule.subcommand) continue;
        const after = rest.slice(i + 1);
        if (rule.flags_any?.some((f) => after.some((a) => a === f || a.startsWith(`${f}=`)))) return { id: rule.id, hint: rule.hint };
        const operands = after.filter((a) => !a.startsWith('-'));
        // operands[0] is the remote; later ones are refspecs
        if (rule.refspec_prefix_any?.some((p) => operands.slice(1).some((o) => o.startsWith(p)))) return { id: rule.id, hint: rule.hint };
        continue;
      }
      if (head === 'gh') {
        const words = rest.filter((a) => !a.startsWith('-'));
        const action = `${words[0] ?? ''} ${words[1] ?? ''}`;
        if (rule.actions?.includes(action)) return { id: rule.id, hint: rule.hint };
        if (words[0] === 'api' && rule.api_methods?.length) {
          for (let k = 0; k < rest.length; k++) {
            const a = rest[k]!;
            const m = a === '-X' || a === '--method' ? rest[k + 1] : a.startsWith('--method=') ? a.slice(9) : /^-X./.test(a) ? a.slice(2) : null;
            if (m && rule.api_methods.includes(m.toUpperCase())) return { id: rule.id, hint: rule.hint };
          }
        }
      }
    }
  }
  return null;
}

/** The first destructive operation anywhere in the command (every segment · `sh -c` payloads · `eval`), or null. */
export function destructiveCommandHit(
  command: readonly string[] | string,
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
  policy: ProtectedZonesPolicy = loadProtectedZonesPolicy(),
  depth = 0,
): DestructiveHit | null {
  if (depth > 4) return null;
  const segments = typeof command === 'string' || command.length === 1
    ? commandSegments(typeof command === 'string' ? command : command[0]!)
    : [{ argv: [...command], redirectOut: [] }];
  let segCwd = cwd;
  for (const seg of segments) {
    const argv = realArgv(seg.argv);
    const head = basename(argv[0] ?? '');
    if (head === 'cd' && argv[1]) { segCwd = resolve(segCwd, expandHome(argv[1], env)); continue; }
    // a prefix runner that is itself destructive (sudo …) is caught before stripping: check the raw head too
    const rawHead = basename(seg.argv.find((w) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) ?? '');
    if (rawHead !== head) {
      const rawHit = matchDestructive([rawHead], segCwd, policy, env);
      if (rawHit) return rawHit;
    }
    const hit = matchDestructive(argv, segCwd, policy, env);
    if (hit) return hit;
    if (SHELLS.has(head)) {
      const payload = shellPayload(argv);
      if (payload) {
        const inner = destructiveCommandHit(payload, segCwd, env, policy, depth + 1);
        if (inner) return inner;
      }
    }
    if (head === 'eval' && argv.length > 1) {
      const inner = destructiveCommandHit(argv.slice(1).join(' '), segCwd, env, policy, depth + 1);
      if (inner) return inner;
    }
  }
  return null;
}

const READ_ONLY_GIT = new Set(['status', 'diff', 'log', 'show', 'ls-files', 'rev-parse', 'blame', 'ls-tree', 'cat-file', 'rev-list', 'describe', 'show-ref', 'for-each-ref', 'merge-base', 'ls-remote', 'grep', 'shortlog', 'help', 'version', 'config', 'remote', 'branch', 'tag', 'worktree', 'stash']);

/**
 * Best-effort write targets of a command the shell parser could not decide: redirect targets, the paths a declared
 * writer names, a non-read git command's repository, and — for an opaque program — its cwd (an opaque program
 * running inside another live checkout writes there). Paths are absolute, `~` expanded, `cd` tracked per segment.
 * `readOnly` names commands known not to write (their cwd is not a target).
 */
export function opaqueWriteTargets(
  command: readonly string[] | string,
  cwd: string,
  readOnly: ReadonlySet<string>,
  env: NodeJS.ProcessEnv = process.env,
  policy: ProtectedZonesPolicy = loadProtectedZonesPolicy(),
  depth = 0,
): string[] {
  const segments = typeof command === 'string' || command.length === 1
    ? commandSegments(typeof command === 'string' ? command : command[0]!)
    : [{ argv: [...command], redirectOut: [] }];
  const targets: string[] = [];
  const add = (raw: string, base: string) => {
    if (!raw || /[$`*?]/.test(raw)) return;
    const p = resolve(base, expandHome(raw, env));
    if (!targets.includes(p)) targets.push(p);
  };
  let segCwd = cwd;
  for (const seg of segments) {
    const argv = realArgv(seg.argv);
    for (const r of seg.redirectOut) add(r, segCwd);
    const head = basename(argv[0] ?? '');
    if (!head) continue;
    if (head === 'cd') { if (argv[1] && !/[$`*?]/.test(argv[1])) segCwd = resolve(segCwd, expandHome(argv[1], env)); continue; }
    if (readOnly.has(head)) continue;
    if (SHELLS.has(head)) {
      const payload = shellPayload(argv);
      if (payload && depth < 4) {
        for (const t of opaqueWriteTargets(payload, segCwd, readOnly, env, policy, depth + 1)) if (!targets.includes(t)) targets.push(t);
      } else if (!payload) {
        add('.', segCwd);
      }
      continue;
    }
    if (head === 'find' && argv.some((arg) => ['-delete', '-exec', '-execdir', '-ok', '-okdir'].includes(arg))) {
      const paths: string[] = [];
      for (const arg of argv.slice(1)) {
        if (arg.startsWith('-') || arg === '(' || arg === '!') break;
        paths.push(arg);
      }
      for (const path of paths.length ? paths : ['.']) add(path, segCwd);
      continue;
    }
    if (head === 'git') {
      let repo = segCwd;
      let i = 1;
      for (; i < argv.length && argv[i]!.startsWith('-'); i++) if (argv[i] === '-C' && argv[i + 1]) repo = resolve(repo, expandHome(argv[++i]!, env));
      if (!READ_ONLY_GIT.has(argv[i] ?? '')) add('.', repo);
      continue;
    }
    const writer = policy.writers.find((w) => w.command === head);
    if (writer) {
      const rest = argv.slice(1);
      const operands: string[] = [];
      for (let i = 0; i < rest.length; i++) {
        const a = rest[i]!;
        const eq = a.indexOf('=');
        const flag = a.startsWith('--') && eq > 0 ? a.slice(0, eq) : a;
        if (writer.value_flags?.includes(flag)) {
          const v = flag === a ? rest[++i] : a.slice(eq + 1);
          if (v) add(v, segCwd);
          continue;
        }
        if (!a.startsWith('-')) operands.push(a);
      }
      const picked = writer.operands === 'all' ? operands
        : writer.operands === 'first' ? operands.slice(0, 1)
        : writer.operands === 'last' ? operands.slice(-1)
          : writer.operands === 'all-but-first' ? operands.slice(1) : [];
      for (const o of picked) add(o, segCwd);
      continue;
    }
    // an opaque program (python3, make, bun, a script …): where it runs is where it writes
    add('.', segCwd);
  }
  return targets;
}
