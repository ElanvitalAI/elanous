/** HQ-GIT-FETCH-OFFLOAD (0.4.9 P0 · 대표 12-09 00:3x) — the HQ stops being the fleet's git server and stops recomputing
 *  answers it already had. ONE policy reader for graphs/policies/hq-git-offload.yaml.
 *  ① mirror seed: the script a gate host runs to fetch gate SHAs from the forge into its own mirror (HQ pushes only the rest).
 *  ② git memo: a pure git read (whitelisted shape, every revision a SHA) answered from a small on-disk cache. */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { debug } from '../../debug/log.js';
import { gitCommonDir, gitReadCacheDir, gitReadTtlMs, sharedReadWithSource } from '../git-read-cache/index.js';

export interface MemoCommandSpec { flags: string[]; require?: string[]; require_any?: string[]; full_sha_only?: boolean }
export interface HqGitOffloadPolicy {
  spot_source?: { bundle_advisory_bytes: number };
  mirror_seed: { enabled: boolean; fetch_timeout_ms: number; forge_url: string | null };
  git_memo: { enabled: boolean; max_output_bytes: number; sweep_every_writes: number; commands: Record<string, MemoCommandSpec> };
}

const POLICY_DIR = resolve(import.meta.dir, '../../../graphs/policies');
const SHA40 = /^[0-9a-f]{40}$/;

/** Forge URL from git-hygiene.yaml (fetch.forge_host · repos.repo_root.forge_repo) — the one place the forge is named. */
export function forgeUrlFromHygiene(text: string): string | null {
  try {
    const p = parse(text) as { fetch?: { forge_host?: string }; repos?: Record<string, { forge_repo?: string }> };
    const host = p.fetch?.forge_host; const repo = p.repos?.repo_root?.forge_repo;
    if (!host || !repo || !/^[\w.-]+$/.test(host) || !/^[\w.-]+\/[\w.-]+$/.test(repo)) return null;
    return `https://${host}/${repo}.git`;
  } catch { return null; }
}

export function parseHqGitOffloadPolicy(text: string, hygieneText: string | null): HqGitOffloadPolicy {
  const p = (parse(text) ?? {}) as { git_memo?: Partial<HqGitOffloadPolicy['git_memo']>; mirror_seed?: Partial<HqGitOffloadPolicy['mirror_seed']>; spot_source?: Partial<NonNullable<HqGitOffloadPolicy['spot_source']>> };
  const pos = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : d);
  const m: Partial<HqGitOffloadPolicy['git_memo']> = p.git_memo ?? {};
  const commands: Record<string, MemoCommandSpec> = {};
  for (const [name, spec] of Object.entries(m.commands ?? {})) {
    if (!/^[a-z-]+$/.test(name) || !spec || !Array.isArray(spec.flags)) continue;
    commands[name] = {
      flags: spec.flags.filter((f: unknown): f is string => typeof f === 'string' && f.startsWith('-')),
      ...(Array.isArray(spec.require) ? { require: spec.require } : {}),
      ...(Array.isArray(spec.require_any) ? { require_any: spec.require_any } : {}),
      ...(spec.full_sha_only === true ? { full_sha_only: true } : {}),
    };
  }
  return {
    ...(typeof p.spot_source?.bundle_advisory_bytes === 'number' && Number.isSafeInteger(p.spot_source.bundle_advisory_bytes) && p.spot_source.bundle_advisory_bytes > 0
      ? { spot_source: { bundle_advisory_bytes: p.spot_source.bundle_advisory_bytes } } : {}),
    mirror_seed: {
      enabled: p.mirror_seed?.enabled === true,
      fetch_timeout_ms: pos(p.mirror_seed?.fetch_timeout_ms, 300_000),
      forge_url: hygieneText ? forgeUrlFromHygiene(hygieneText) : null,
    },
    git_memo: {
      enabled: m.enabled === true,
      max_output_bytes: pos(m.max_output_bytes, 1 << 20),
      sweep_every_writes: pos(m.sweep_every_writes, 200),
      commands,
    },
  };
}

let cached: HqGitOffloadPolicy | null | undefined;
/** Missing/broken policy = both features off (the old behaviour) — never a throw on the hot path. */
export function loadHqGitOffloadPolicy(): HqGitOffloadPolicy | null {
  if (cached !== undefined) return cached;
  try {
    const hygienePath = join(POLICY_DIR, 'git-hygiene.yaml');
    cached = parseHqGitOffloadPolicy(readFileSync(join(POLICY_DIR, 'hq-git-offload.yaml'), 'utf8'),
      existsSync(hygienePath) ? readFileSync(hygienePath, 'utf8') : null);
  } catch { cached = null; }
  return cached;
}
export function resetHqGitOffloadPolicyCache(): void { cached = undefined; }

// ── ① mirror seed ──────────────────────────────────────────────────────────────────────────────────────────────────

export const SEEDED_MARK = '__GATE_SEEDED=';

/** Host-side script: every SHA already in the mirror (or fetchable from the forge) gets its gate ref written locally and is
 *  printed as `__GATE_SEEDED=<sha>`. A forge fetch failure is not an error — the HQ pushes whatever was not printed. */
export function mirrorSeedScript(p: { mirror: string; shas: readonly string[]; forgeUrl: string; refPrefix?: string }): string {
  for (const sha of p.shas) if (!SHA40.test(sha)) throw new Error(`invalid sha ${sha}`);
  if (!/^https:\/\/[\w.-]+\/[\w.-]+\/[\w.-]+\.git$/.test(p.forgeUrl)) throw new Error('invalid forge url');
  const prefix = p.refPrefix ?? 'refs/elanous/gate/';
  if (!/^refs\/[\w/.-]+\/$/.test(prefix)) throw new Error('invalid ref prefix');
  const mirror = p.mirror.startsWith('~/') ? `"$HOME"/'${p.mirror.slice(2).replace(/'/g, '')}'` : `'${p.mirror.replace(/'/g, '')}'`;
  const list = p.shas.join(' ');
  return [
    `M=${mirror}`,
    'git --git-dir "$M" rev-parse --is-bare-repository >/dev/null 2>&1 || exit 0',
    'missing=""',
    `for s in ${list}; do git --git-dir "$M" cat-file -e "$s^{commit}" 2>/dev/null || missing="$missing $s"; done`,
    // One fetch for the batch; when any SHA is unknown to the forge (an HQ-only commit) the batch fails → one fetch per SHA.
    `f() { GIT_TERMINAL_PROMPT=0 git --git-dir "$M" fetch --quiet --no-tags --no-write-fetch-head '${p.forgeUrl}' "$@" >/dev/null 2>&1; }`,
    'if [ -n "$missing" ]; then f $missing || for s in $missing; do f "$s"; done; fi',
    `for s in ${list}; do if git --git-dir "$M" cat-file -e "$s^{commit}" 2>/dev/null && git --git-dir "$M" update-ref "${prefix}$s" "$s" 2>/dev/null; then echo "${SEEDED_MARK}$s"; fi; done`,
    'exit 0',
    '',
  ].join('\n');
}

export function parseSeeded(stdout: string): Set<string> {
  const out = new Set<string>();
  for (const line of stdout.split('\n')) {
    const t = line.trim();
    if (t.startsWith(SEEDED_MARK)) { const s = t.slice(SEEDED_MARK.length); if (SHA40.test(s)) out.add(s); }
  }
  return out;
}

// ── ② git memo ─────────────────────────────────────────────────────────────────────────────────────────────────────

export interface GitAnswer { status: number | null; stdout: string; stderr: string }
type Resolve = (cwd: string, revs: string[]) => string[] | null;

const REV_TOKEN = /^\^?[\w./@~^{}][\w./@~^{}-]*$/;
const SHA_COMMIT_PART = /^([0-9a-f]{40})(?:\^\{(?:commit|tree)\}|\^(?:[1-9]\d*)?)?$/;
const SHA_REV_PARSE_PART = /^([0-9a-f]{40})(?:\^\{(?:commit|tree)\}|\^(?:[1-9]\d*)?)$/;
const baseCommitOf = (part: string): string | null => SHA_COMMIT_PART.exec(part)?.[1] ?? null;
const flagMatches = (allowed: string, actual: string): boolean =>
  allowed === '--format=%(trailers*)' ? /^--format=%\(trailers[^)]*\)$/.test(actual) : allowed === actual;

/** The revisions of a cacheable read, or null when the shape is not one the policy lists. */
export function pureShape(args: readonly string[], commands: Record<string, MemoCommandSpec>): { cmd: string; flags: string[]; positionals: string[] } | null {
  const [cmd, ...rest] = args;
  const spec = cmd ? commands[cmd] : undefined;
  if (!spec || !cmd) return null;
  const flags: string[] = []; const positionals: string[] = [];
  for (const a of rest) {
    if (a === '--') return null; // pathspecs: not cached
    if (a.startsWith('-')) { if (!spec.flags.some((allowed) => flagMatches(allowed, a))) return null; flags.push(a); continue; }
    if (!REV_TOKEN.test(a) || a.includes(':')) return null;
    positionals.push(a);
  }
  if (!positionals.length) return null;
  if ((spec.require ?? []).some((req) => !flags.some((f) => flagMatches(req, f)))) return null;
  if (spec.require_any?.length && !spec.require_any.some((req) => flags.some((f) => flagMatches(req, f)))) return null;
  // `git diff <one rev>` compares the WORKING TREE — not a pure read. Only <a> <b> or <a>..<b> / <a>...<b>.
  if (cmd === 'diff' && !(positionals.length === 2 || (positionals.length === 1 && positionals[0]!.includes('..')))) return null;
  if (cmd === 'merge-tree' && (positionals.length !== 2 || positionals.some((p) => p.startsWith('^') || p.includes('..')))) return null;
  if (cmd === 'diff-tree' && !(positionals.length === 1 || positionals.length === 2)) return null;
  if (cmd === 'rev-parse' && positionals.some((p) => !SHA_REV_PARSE_PART.test(p))) return null;
  const hasRange = positionals.some((p) => p.includes('..')) || (positionals.some((p) => !p.startsWith('^')) && positionals.some((p) => p.startsWith('^')));
  if (cmd === 'log' && !hasRange) return null;
  if (cmd === 'rev-list' && !flags.includes('--count') && !hasRange) return null;
  if (spec.full_sha_only || (cmd === 'rev-list' && !flags.includes('--count'))) {
    for (const p of positionals) {
      const x = splitRev(p);
      if (!x || x.parts.some((part) => !SHA_COMMIT_PART.test(part))) return null;
    }
  }
  return { cmd, flags, positionals };
}

/** `A...B` / `A..B` / `^A` / `A` → its separator and parts. An empty side (`..B` = HEAD..B) is null — not cacheable. */
function splitRev(positional: string): { neg: string; sep: string; parts: string[] } | null {
  const neg = positional.startsWith('^') ? '^' : '';
  const body = positional.slice(neg.length);
  const sep = body.includes('...') ? '...' : body.includes('..') ? '..' : '';
  const parts = sep ? body.split(sep) : [body];
  return parts.length >= 1 && parts.every(Boolean) ? { neg, sep, parts } : null;
}

const gitResolve: Resolve = (cwd, revs) => {
  const r = spawnSync('git', ['-C', cwd, 'rev-parse', ...revs.map((x) => `${x}^{commit}`)], { encoding: 'utf8', timeout: 20_000, env: { ...process.env, GIT_NO_LAZY_FETCH: '1' } }); // «is it here?» must not download it
  if (r.status !== 0) return null;
  const out = String(r.stdout).split('\n').map((l) => l.trim()).filter(Boolean);
  return out.length === revs.length && out.every((s) => SHA40.test(s)) ? out : null;
};

// GIT-MEMO-FREE-PIN: pinning started one git for EVERY remembered read, hit or miss (12-23: ~125 a minute from the land train alone).
// What a pin needs is on disk: the ref files say where a branch is, and a commit git has shown once stays until the file that holds it goes.
/** `packs` only ever grows inside one epoch: a fetch adds a pack, a gc / prune / repack takes one away and starts a new epoch. */
interface Shown { sig: string; packs: Set<string>; epoch: number; commits: Map<string, { epoch: number; loose: boolean }>; diskSig: string }
interface PackedRefsCache { sig: string; text: string; hasReplace: boolean }
const shown = new Map<string, Shown>();
const packedRefsCache = new Map<string, PackedRefsCache>();
/** SHOWN-TO-ALL (12-25: 65 of the 203 git processes of one look at 35 PRs only asked whether a commit is here, for answers that were already remembered):
 *  what git showed one process is written down for the next. The packs of that moment stand beside it: a process that misses one of them starts anew. */
const SHOWN_MAX = 20_000, SHOWN_EVERY = 64; // not-policy: some 1 MB on disk · how many new ones are written down at once
const shownFile = (common: string): string => join(gitReadCacheDir(), `shown-${createHash('sha1').update(common).digest('hex').slice(0, 12)}.json`);
function readShown(common: string, s: Shown): void {
  try {
    const kept = JSON.parse(readFileSync(shownFile(common), 'utf8')) as { packs: string[]; commits: Record<string, 0 | 1> };
    s.packs = new Set(kept.packs);
    for (const [sha, loose] of Object.entries(kept.commits)) if (SHA40.test(sha)) s.commits.set(sha, { epoch: 0, loose: loose === 1 });
  } catch { s.packs = new Set(); s.commits.clear(); /* nothing written down yet: git is asked as before */ }
}
const unwritten = new Map<string, number>();
function writeShown(common: string): void {
  if (!unwritten.get(common)) return;
  unwritten.set(common, 0);
  try {
    const s = shownIn(common, safeCacheDir());   // looked at anew: a pack that came while git answered has to stand beside what it holds
    if (!s) return;
    const file = shownFile(common), tmp = `${file}.${process.pid}.tmp`;
    const commits = [...s.commits].filter(([, c]) => c.epoch === s.epoch).slice(-SHOWN_MAX).map(([sha, c]) => [sha, c.loose ? 1 : 0]);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(tmp, JSON.stringify({ packs: [...s.packs], commits: Object.fromEntries(commits) })); renameSync(tmp, file);
  } catch { /* the next process asks git */ }
}
let atExit = false;
function noteShown(common: string, n: number): void {
  if (!atExit) { atExit = true; process.once('exit', () => { for (const c of shown.keys()) writeShown(c); }); }
  unwritten.set(common, (unwritten.get(common) ?? 0) + n);
  if (unwritten.get(common)! >= SHOWN_EVERY) writeShown(common);
}
const loosePath = (common: string, sha: string): string => join(common, 'objects', sha.slice(0, 2), sha.slice(2));
let seenWriteSeq = 0;

function safeCacheDir(dir?: string): string | null {
  if (dir) return dir;
  try { return gitReadCacheDir(); } catch { return null; }
}

const seenFilePath = (cacheDir: string, common: string): string =>
  join(cacheDir, 'seen', `${createHash('sha256').update(resolve(common)).digest('hex')}.json`);

function readPackedRefs(common: string): PackedRefsCache {
  const file = join(common, 'packed-refs');
  let sig = '-';
  try { const st = statSync(file, { bigint: true }); sig = `${st.ino}:${st.size}:${st.mtimeNs}`; } catch { /* no packed refs */ }
  const prev = packedRefsCache.get(common);
  if (prev && prev.sig === sig) return prev;
  const text = sig === '-' ? '' : readFileSync(file, 'utf8');
  const next: PackedRefsCache = { sig, text, hasReplace: text.includes(' refs/replace/') };
  packedRefsCache.set(common, next);
  return next;
}

export function resetHqGitOffloadMemo(): void {
  shown.clear();
  packedRefsCache.clear();
}

function readSeenDisk(file: string): { packs: string[]; commits: Record<string, boolean> } | null {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { packs?: unknown; commits?: unknown };
    if (!raw || !Array.isArray(raw.packs) || typeof raw.commits !== 'object' || !raw.commits) return null;
    const packs = raw.packs.filter((p): p is string => typeof p === 'string');
    if (packs.length !== raw.packs.length) return null;
    return { packs, commits: raw.commits as Record<string, boolean> };
  } catch { return null; }
}

function shownIn(common: string, cacheDir: string | null): Shown | null {
  // Objects borrowed from another repository can go without a trace here.
  if (existsSync(join(common, 'objects', 'info', 'alternates'))) return null;
  const st = statSync(join(common, 'objects', 'pack'), { bigint: true });
  const sig = `${st.ino}:${st.mtimeNs}`;
  let s = shown.get(common);
  if (!s) { shown.set(common, s = { sig: '', packs: new Set(), epoch: 0, commits: new Map(), diskSig: '' }); readShown(common, s); }
  if (s.sig !== sig) {
    const now = new Set(readdirSync(join(common, 'objects', 'pack')).filter((f) => f.endsWith('.pack')));
    if (s.sig !== '') {
      for (const f of s.packs) if (!now.has(f)) { s.epoch++; s.commits.clear(); break; }
    }
    s.sig = sig; s.packs = now;
  }
  if (cacheDir) {
    const file = seenFilePath(cacheDir, common);
    let diskSig = '-';
    try { const fst = statSync(file, { bigint: true }); diskSig = `${fst.ino}:${fst.size}:${fst.mtimeNs}`; } catch { /* absent */ }
    if (diskSig !== '-' && s.diskSig !== diskSig) {
      const saved = readSeenDisk(file);
      if (saved) {
        if (saved.packs.every((p) => s!.packs.has(p))) {
          for (const [sha, loose] of Object.entries(saved.commits)) {
            if (SHA40.test(sha) && typeof loose === 'boolean' && !s.commits.has(sha)) s.commits.set(sha, { epoch: s.epoch, loose });
          }
        } else {
          s.epoch++; s.commits.clear();
        }
      }
      s.diskSig = diskSig;
    }
  }
  return s;
}

function persistSeen(common: string, s: Shown, cacheDir: string | null): void {
  if (!cacheDir) return;
  try {
    const file = seenFilePath(cacheDir, common);
    mkdirSync(dirname(file), { recursive: true });
    const merged: Record<string, boolean> = {};
    const existing = readSeenDisk(file);
    if (existing && existing.packs.every((p) => s.packs.has(p))) {
      for (const [sha, loose] of Object.entries(existing.commits)) {
        if (SHA40.test(sha) && typeof loose === 'boolean') merged[sha] = loose;
      }
    }
    for (const [sha, entry] of s.commits) {
      if (entry.epoch === s.epoch) merged[sha] = entry.loose;
    }
    const tmp = `${file}.${process.pid}.${seenWriteSeq++}.tmp`;
    writeFileSync(tmp, JSON.stringify({ packs: [...s.packs], commits: merged }));
    renameSync(tmp, file);
    try { const fst = statSync(file, { bigint: true }); s.diskSig = `${fst.ino}:${fst.size}:${fst.mtimeNs}`; } catch { /* ignore */ }
  } catch { /* fail-open: in-memory cache still works */ }
}

/** A full sha, or a remote branch read from the ref files (`origin/x` only while no other ref answers to that name) · null = ask git. */
function shaOnDisk(common: string, rev: string): string | null {
  if (SHA40.test(rev)) return rev;
  const m = /^(refs\/remotes\/|(?=origin\/))([\w][\w./-]*)$/u.exec(rev);
  if (!m || existsSync(join(common, 'reftable'))) return null;
  const packedText = readPackedRefs(common).text;
  const packed = (ref: string): string | null => {
    const at = packedText.indexOf(` ${ref}\n`);
    return at < 40 ? null : packedText.slice(at - 40, at);
  };
  if (!m[1] && [rev, `refs/${rev}`, `refs/tags/${rev}`, `refs/heads/${rev}`].some((r) => existsSync(join(common, r)) || packed(r) !== null)) return null;
  const ref = m[1] ? rev : `refs/remotes/${rev}`;
  let sha: string | null;
  try { sha = readFileSync(join(common, ref), 'utf8').trim(); } catch { sha = packed(ref); }
  return sha && SHA40.test(sha) ? sha : null;
}

const defaultResolveWithDir = (cwd: string, revs: string[], dir?: string): string[] | null => {
  const cacheDir = safeCacheDir(dir);
  let common: string | null = null; let s: Shown | null = null;
  try { common = gitCommonDir(cwd); s = common ? shownIn(common, cacheDir) : null; } catch { s = null; }
  if (!common || !s) return gitResolve(cwd, revs);
  let shas: (string | null)[];
  try { shas = revs.map((r) => shaOnDisk(common!, r)); } catch { return gitResolve(cwd, revs); }
  const there = (sha: string): boolean => {
    const c = s!.commits.get(sha);
    return !!c && c.epoch === s!.epoch && (!c.loose || existsSync(loosePath(common!, sha)));
  };
  if (shas.every((x) => x !== null && there(x))) return shas as string[];
  // The files were read before git answers: a pack that goes in between is seen at the next call.
  const out = gitResolve(cwd, revs);
  if (out) {
    for (const sha of out) s.commits.set(sha, { epoch: s.epoch, loose: existsSync(loosePath(common, sha)) });
    persistSeen(common, s, cacheDir);
  }
  if (out?.length) noteShown(common, out.length);
  return out;
};
const defaultResolve: Resolve = (cwd, revs) => defaultResolveWithDir(cwd, revs);

/** JUDGE-GIT-FALLS-THROUGH-THE-STORE: «is this commit here», answered from what git has shown before and nothing else: no git is started.
 *  `true` = remembered as here (and, for a loose object, its file still stands). `false` = not remembered: the caller asks git; a «not here» is never kept. */
export function commitRememberedHere(cwd: string, sha: string, dir?: string): boolean {
  if (!SHA40.test(sha) || repoEnvOverridden()) return false;
  try {
    const common = gitCommonDir(cwd), s = common ? shownIn(common, safeCacheDir(dir)) : null;
    const c = s?.commits.get(sha);
    const here = !!common && !!s && !!c && c.epoch === s.epoch && (!c.loose || existsSync(loosePath(common, sha)));
    if (here) memoStats.hit++;
    return here;
  } catch { return false; }
}
/** Git itself just said that this commit is here (exit 0): written down for the next question, of this process and of the others. */
export function rememberCommitHere(cwd: string, sha: string, dir?: string): void {
  if (!SHA40.test(sha) || repoEnvOverridden()) return;
  try {
    const cacheDir = safeCacheDir(dir), common = gitCommonDir(cwd), s = common ? shownIn(common, cacheDir) : null;
    if (!common || !s) return;
    s.commits.set(sha, { epoch: s.epoch, loose: existsSync(loosePath(common, sha)) });
    persistSeen(common, s, cacheDir);
    noteShown(common, 1);
  } catch { /* the next question asks git */ }
}

/** Everything besides the SHAs that can change a history / diff answer, as one token · null = do not cache:
 *  history boundary (`<common>/shallow` content) · replace refs present (they rewrite ancestry → never cached) · the repo,
 *  global and attributes config files (diff.renames · attributes — by size+mtime). GIT_CONFIG_* env = never cached. */
type ContextToken = (cwd: string) => string | null;
const statSig = (path: string): string => { try { const st = statSync(path); return `${st.size}:${st.mtimeMs}`; } catch { return '-'; } };
const defaultContext: ContextToken = (cwd) => {
  const common = gitCommonDir(cwd);
  if (!common) return null;
  try { if (readdirSync(join(common, 'refs', 'replace')).length) return null; } catch { /* no loose replace refs */ }
  try { if (readPackedRefs(common).hasReplace) return null; } catch { /* no packed refs */ }
  if (existsSync(join(common, 'info', 'grafts'))) return null; // grafts rewrite ancestry too → never cached
  let boundary = 'full';
  try { boundary = createHash('sha1').update(readFileSync(join(common, 'shallow'))).digest('hex'); }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return null; }
  const home = process.env.HOME ?? '';
  const files = [join(common, 'config'), join(common, 'info', 'attributes'), join(cwd, '.gitattributes'),
    join(home, '.gitconfig'), join(process.env.XDG_CONFIG_HOME || join(home, '.config'), 'git', 'config'), join(process.env.XDG_CONFIG_HOME || join(home, '.config'), 'git', 'attributes')];
  // `[include]` / `[includeIf]` pull in files we do not track → never cached there.
  for (const f of [files[0]!, files[3]!, files[4]!]) { try { if (/^\s*\[include/im.test(readFileSync(f, 'utf8'))) return null; } catch { /* absent */ } }
  return createHash('sha1').update(JSON.stringify([boundary, files.map(statSig)])).digest('hex');
};

const PATH_LEVEL_DIFF = new Set([
  '--name-only', '--name-status', '--no-color', '--no-ext-diff', '--no-renames', '-z',
  '-r', '--no-commit-id', '--raw', '--no-abbrev', '-M', '--root',
]);
const isBareRoot = (cwd: string): boolean => gitCommonDir(cwd) === cwd;

/** Repository / object overrides in the environment: the wrapped runner may or may not strip them — never cache then. */
const REPO_ENV = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_NAMESPACE', 'GIT_REPLACE_REF_BASE', 'GIT_NO_REPLACE_OBJECTS', 'GIT_GRAFT_FILE', 'GIT_SHALLOW_FILE'] as const;
// GIT_CONFIG_GLOBAL / _SYSTEM / _COUNT / _PARAMETERS / _NOSYSTEM name config we do not track → never cache either.
export const repoEnvOverridden = (env: NodeJS.ProcessEnv = process.env): boolean =>
  REPO_ENV.some((k) => env[k] !== undefined && env[k] !== '') || Object.keys(env).some((k) => k.startsWith('GIT_CONFIG') && env[k] !== undefined);

/** LANDED-BY-TITLE: `log <sha> --grep=(#N) [--since=<seconds>] --max-count=N --format=%H%x09%s` — which commits of this history name the PR. */
const LANDED_FLAGS = [/^--grep=\(#\d+\)$/, /^--since=\d+$/, /^--max-count=\d+$/, /^--format=%H%x09%s$/];
const asksLanded = (args: readonly string[]): boolean => args[0] === 'log' && SHA40.test(args[1] ?? '')
  && LANDED_FLAGS[0]!.test(args[2] ?? '') && args.slice(3).every((a) => LANDED_FLAGS.slice(1).some((f) => f.test(a))) && args.some((a) => LANDED_FLAGS[3]!.test(a));
const isOriginUrl = (args: readonly string[]): boolean => args.length === 3 && args[0] === 'remote' && args[1] === 'get-url' && args[2] === 'origin';
/** The config files of one checkout (`extensions.worktreeConfig`). */
const ownConfig = (cwd: string): string => { try { const m = /^gitdir:\s*(.+)\s*$/mu.exec(readFileSync(join(cwd, '.git'), 'utf8')); return m ? statSig(join(resolve(cwd, m[1]!), 'config.worktree')) : '-'; } catch { return '-'; } };

/** Reads whose answer hangs on a commit or on the config alone, though a revision list cannot say so. */
function fixedKey(cwd: string, args: readonly string[], resolveRevs: Resolve, contextOf: ContextToken): { key: string; args: string[] } | null {
  const landed = asksLanded(args);
  if (!landed && !isOriginUrl(args) || repoEnvOverridden()) return null;
  if (landed && !resolveRevs(cwd, [args[1]!])) return null;
  const context = contextOf(cwd);
  if (context === null) return null;
  const common = gitCommonDir(cwd) ?? cwd;
  return { key: createHash('sha256').update(JSON.stringify([resolve(cwd), context, statSig(join(common, 'config.worktree')), ownConfig(cwd), args])).digest('hex'), args: [...args] };
}

/** `cat-file -e <sha>^{commit}` and `rev-parse --verify refs/remotes/<x>`: «is it here» and «where is it», asked by themselves · null = git is asked. */
function lookOnDisk(cwd: string, args: readonly string[], resolveRevs: Resolve): string | null {
  if (args.length !== 3 || repoEnvOverridden()) return null;
  if (args[0] === 'cat-file' && args[1] === '-e' && /^[0-9a-f]{40}\^\{commit\}$/.test(args[2]!)) return resolveRevs(cwd, [args[2]!.slice(0, 40)]) ? '' : null;
  if (args[0] === 'rev-parse' && args[1] === '--verify' && /^(?:refs\/remotes|origin)\/[\w][\w./-]*$/u.test(args[2]!)) { const sha = resolveRevs(cwd, [args[2]!])?.[0]; return sha ? `${sha}\n` : null; }
  return null;
}

/** `rev-parse [--verify] [-q] <rev>^{commit}`, or several of them without `--verify`: the same look, asked by itself. null = another question; git is asked. */
function commitOnDisk(cwd: string, args: readonly string[], resolveRevs: Resolve): string | null {
  if (args[0] !== 'rev-parse') return null;
  const revs = args.slice(1).filter((a) => !['--verify', '-q', '--quiet'].includes(a)), names = revs.map((r) => r.slice(0, -'^{commit}'.length));
  if (!revs.length || (revs.length > 1 && revs.length !== args.length - 1) || !revs.every((r) => r.endsWith('^{commit}'))) return null;
  if (!names.every((name) => SHA40.test(name) || /^(refs\/remotes\/)?origin\/[\w./-]+$/u.test(name)) || repoEnvOverridden()) return null;
  return resolveRevs(cwd, names)?.join('\n') ?? null;
}

/** What a checkout says about the paths of a diff, for the key: git reads `.gitattributes` beside each path and above it from the working tree, and
 *  from the index where the file is not there. null = it cannot be told, so nothing is kept. */
const indexed = new Map<string, { sig: string; says: string }>();
function attributesOf(cwd: string, names: readonly string[]): { key: string; lines: string[] } | null {
  if (!existsSync(join(cwd, '.git'))) return null; // the paths of a diff start at the top of the checkout
  const dirs = new Set(['.']);
  for (const n of names) for (let d = dirname(n); d !== '.' && !dirs.has(d); d = dirname(d)) dirs.add(d);
  const own = /^gitdir:\s*(.+?)\s*$/mu.exec(statSync(join(cwd, '.git')).isFile() ? readFileSync(join(cwd, '.git'), 'utf8') : '')?.[1];
  const sig = statSig(join(own ? resolve(cwd, own) : join(cwd, '.git'), 'index'));
  let kept = indexed.get(cwd);
  if (kept?.sig !== sig) {
    const r = spawnSync('git', ['-C', cwd, 'ls-files', '-s', '-z', '--', '.gitattributes', ':(glob)**/.gitattributes'], { maxBuffer: 256 * 1024 * 1024, encoding: 'utf8', timeout: 20_000 });
    if (r.status !== 0) return null;
    indexed.set(cwd, kept = { sig, says: r.stdout });
  }
  const here = [...dirs].sort().flatMap((d) => { try { return [[d, readFileSync(join(cwd, d, '.gitattributes'), 'utf8')]]; } catch (e) { if (['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '')) return []; throw e; } });
  // one that only the index still has, and the ones of the machine: their text is not read, so for a merge they may say anything
  const unread = kept.says.split('\0').some((x) => x && !existsSync(join(cwd, x.slice(x.indexOf('\t') + 1))))
    || [join(gitCommonDir(cwd) ?? cwd, 'info', 'attributes'), join(process.env.XDG_CONFIG_HOME || join(process.env.HOME ?? '', '.config'), 'git', 'attributes')].some((f) => existsSync(f));
  return { key: JSON.stringify([kept.says, here]), lines: unread ? ['* merge=unread'] : here.flatMap(([, text]) => text!.split('\n')) };
}

/** Whether a merge of these paths can start a program of the config (`merge=<name>` in the attributes, `merge.default`): what it writes hangs on more than the
 *  key says. A pattern that is no plain path counts for every path. */
function ownMerge(cwd: string, lines: readonly string[], both: readonly string[]): boolean {
  try { if (/^\s*default\s*=/mu.test(readFileSync(join(gitCommonDir(cwd) ?? cwd, 'config'), 'utf8'))) return true; } catch { return true; }
  return lines.some((line) => {
    const [pattern = '', ...says] = line.trim().split(/\s+/u);
    if (!pattern || pattern.startsWith('#') || (!pattern.startsWith('[attr]') && !says.some((x) => /^merge=(?!(?:text|binary|union)$)/u.test(x)))) return false;
    return /[*?[\\"!]/u.test(pattern) || both.some((n) => n.split('/').at(-1) === pattern.split('/').at(-1));
  });
}

/** `diff [flags] <sha> <sha> [-- paths]`, `ls-tree [flags] <sha> [-- paths]` and, in a checkout, `merge-tree [flags] <sha> <sha>`: two commits and a list of paths say all of it, once the key names what a
 *  checkout adds. `pathsOf` lists what changed between the two. */
function commitsAndPathsKey(cwd: string, asked: readonly string[], policy: HqGitOffloadPolicy, resolveRevs: Resolve, contextOf: ContextToken,
  pathsOf: (from: string, to: string) => string[] | null, baseOf: (a: string, b: string) => string | null): { key: string; args: string[] } | null {
  const literal = asked[0] === '--literal-pathspecs', args = literal ? asked.slice(1) : asked, cmd = args[0] ?? '', spec = policy.git_memo.commands[cmd];
  if (!spec || !['diff', 'ls-tree', 'merge-tree'].includes(cmd) || repoEnvOverridden()) return null;
  const cut = args.indexOf('--'), before = args.slice(1, cut < 0 ? undefined : cut), paths = cut < 0 ? [] : args.slice(cut + 1);
  const flags = before.filter((a) => a.startsWith('-')), revs = before.filter((a) => !a.startsWith('-'));
  if (!flags.every((f) => spec.flags.includes(f)) || !revs.every((r) => SHA40.test(r)) || revs.length !== (cmd === 'ls-tree' ? 1 : 2) || (spec.require ?? []).some((f) => !flags.includes(f))) return null;
  if (cmd === 'merge-tree' && cut >= 0) return null;
  if (!literal && paths.some((p) => p.startsWith(':') && !p.startsWith(':(literal)'))) return null; // other magic can ask the attributes
  if (!resolveRevs(cwd, revs)) return null;
  const context = contextOf(cwd);
  if (context === null) return null;
  let says: string | null = '';
  if (cmd === 'diff' && !isBareRoot(cwd) && flags.some((f) => !PATH_LEVEL_DIFF.has(f))) { const names = pathsOf(revs[0]!, revs[1]!); says = names && (attributesOf(cwd, names)?.key ?? null); }
  if (cmd === 'merge-tree') {
    const base = baseOf(revs[0]!, revs[1]!), one = base && pathsOf(base, revs[0]!), two = base && pathsOf(base, revs[1]!);
    if (!one || !two) return null;
    const theirs = new Set(two), rules = attributesOf(cwd, [...one, ...two]);
    says = rules && !ownMerge(cwd, rules.lines, one.filter((n) => theirs.has(n))) ? rules.key : null;
  }
  if (says === null) return null;
  return { key: createHash('sha256').update(JSON.stringify(['paths', resolve(cwd), context, statSig(join(gitCommonDir(cwd) ?? cwd, 'config.worktree')), ownConfig(cwd), says, asked])).digest('hex'), args: [...asked] };
}

export const memoStats = { hit: 0, miss: 0, pass: 0 };
let writes = 0;

/** A pure read pinned to SHAs: `args` = the same argv (flag order kept) with every revision replaced by its SHA — the
 *  command that runs is exactly the one the key names (no ref can move between key and run). null = not cacheable. */
export function memoKey(cwd: string, args: readonly string[], policy: HqGitOffloadPolicy, resolveRevs: Resolve = defaultResolve,
  contextOf: ContextToken = defaultContext, dir?: string): { key: string; args: string[] } | null {
  const shape = pureShape(args, policy.git_memo.commands);
  if (!shape) return null;
  const split = new Map<string, NonNullable<ReturnType<typeof splitRev>>>();
  for (const p of shape.positionals) { const x = splitRev(p); if (!x) return null; split.set(p, x); }
  const all = [...split.values()].flatMap((x) => x.parts.map((part) => baseCommitOf(part) ?? part));
  // Every revision goes through rev-parse — a symbolic ref is pinned, a literal SHA is proven present (a pruned object
  // must fail like direct git, never hit an old answer).
  const symbolic = [...new Set(all)];
  const pinned = new Map<string, string>();
  if (symbolic.length) {
    const shas = resolveRevs === defaultResolve ? defaultResolveWithDir(cwd, symbolic, dir) : resolveRevs(cwd, symbolic);
    if (!shas) return null;
    symbolic.forEach((r, i) => pinned.set(r, shas[i]!));
  }
  if (repoEnvOverridden()) return null;
  const boundary = contextOf(cwd);
  if (boundary === null) return null;
  if (shape.cmd === 'merge-tree' && !isBareRoot(cwd)) return null; // a merge reads attributes as a diff of the content does
  // A checkout reads `.gitattributes` from its working tree (any directory): content-sensitive diff output (binary → `-`,
  // textconv, hunks) can change without any SHA changing. There only path-level diff output is cached; a bare repo reads
  // attributes from the committed trees (SHA-covered) and info/attributes (in the context token).
  if ((shape.cmd === 'diff' || shape.cmd === 'diff-tree') && !isBareRoot(cwd) && shape.flags.some((f) => !PATH_LEVEL_DIFF.has(f))) return null;
  const [cmd, ...rest] = args;
  const pinnedArgs = [cmd!, ...rest.map((a) => {
    const x = split.get(a);
    return x ? x.neg + x.parts.map((r) => (baseCommitOf(r) ? r : (pinned.get(r) ?? r))).join(x.sep) : a;
  })];
  // Repo path ⊕ context (boundary · replace · config) ⊕ the exact pinned argv (flag order kept — the last output format wins in git).
  return { key: createHash('sha256').update(JSON.stringify([resolve(cwd), boundary, pinnedArgs])).digest('hex'), args: pinnedArgs };
}

/** Drop shared-cache entries older than the pure-read TTL (the longest TTL of the cache · a SHA answer never changes). */
function sweep(dir: string, ttlMs: number, now: number): void {
  try {
    const d = join(dir, 'shared'), stamp = join(dir, 'shared.swept');
    // Every process counted its own writes, so a tick that writes a lot looked at every file of the cache again and again (16 s of one decide pass).
    // A file lives for ttlMs: one look in a twentieth of that is enough for all processes together.
    try { if (Math.abs(now - statSync(stamp).mtimeMs) < ttlMs / 20) return; } catch { /* never swept */ }
    writeFileSync(stamp, ''); utimesSync(stamp, now / 1000, now / 1000);
    for (const f of readdirSync(d)) { const p = join(d, f); try { if (now - statSync(p).mtimeMs > ttlMs) rmSync(p, { force: true }); } catch { /* raced */ } }
  } catch { /* nothing to sweep */ }
}

class NotCacheable { constructor(readonly answer: GitAnswer) {} }

/** Wrap any `(cwd, args, …) → {status, stdout, stderr}` git runner: a cacheable read rides the shared git-read cache
 *  (kit/git-read-cache · single-flight across processes · TTL = its policy `ttl_ms.pure_git`); everything else (and every
 *  failure) passes straight through. Only exit 0 (and exit 1 of `merge-base --is-ancestor`) is stored. */
export function memoizeGit<A extends unknown[], R extends GitAnswer>(
  run: (cwd: string, args: readonly string[], ...rest: A) => R,
  opts: { policy?: HqGitOffloadPolicy | null; dir?: string; resolve?: Resolve; shallow?: ContextToken; now?: () => number } = {},
): (cwd: string, args: readonly string[], ...rest: A) => R {
  const ask = (cwd: string, asked: readonly string[], ...rest: A): R => {
    let args = asked;
    const policy = opts.policy === undefined ? loadHqGitOffloadPolicy() : opts.policy;
    if (!policy?.git_memo.enabled) return run(cwd, args, ...rest);
    let here: string | null = null;
    try { here = commitOnDisk(cwd, args, opts.resolve ?? defaultResolve); } catch { here = null; }
    if (here) { memoStats.hit++; return { status: 0, stdout: `${here}\n`, stderr: '' } as R; }
    let look: string | null = null;
    try { look = lookOnDisk(cwd, args, opts.resolve ?? defaultResolve); } catch { look = null; }
    if (look !== null) { memoStats.hit++; return { status: 0, stdout: look, stderr: '' } as R; }
    let pinned: { key: string; args: string[] } | null = null;
    // `rev-list <sha> --not origin/main` hangs on the two commits: main is named by its own
    if (args[0] === 'rev-list' && args.length > 3 && args.at(-2) === '--not' && !repoEnvOverridden()) {
      let not: string[] | null = null;
      try { not = (opts.resolve ?? defaultResolve)(cwd, [args.at(-1)!]); } catch { not = null; }
      if (not) args = [...args.slice(0, -2), `^${not[0]}`];
    }
    // A-MOVED-MAIN-KEEPS-THE-DIFF: `diff main...head` is the diff from their merge base, and that stands still while main moves.
    // `merge-base --is-ancestor A B` is «their merge base is A». One question about the new main answers them all.
    const [a, b, ...more] = args[0] === 'diff' ? args.filter((x) => x.includes('...')).flatMap((x) => x.split('...')) : args[0] === 'merge-base' && args.length === 4 && args[1] === '--is-ancestor' ? args.slice(2) : [];
    if (a && b && !more.length && !repoEnvOverridden() && pureShape(args, policy.git_memo.commands)) {
      let two: string[] | null = null;
      try { two = (opts.resolve ?? defaultResolve)(cwd, [a, b]); } catch { two = null; }   // pinned once: a ref that moves between the two questions changes neither
      const base = two && ask(cwd, ['merge-base', two[0]!, two[1]!], ...rest), sha = base?.stdout.trim() ?? '';
      if (base?.status === 0 && SHA40.test(sha)) {
        if (args[0] === 'diff') args = args.flatMap((x) => x.includes('...') ? [sha, two![1]!] : [x]);
        else return { status: sha === two![0] ? 0 : 1, stdout: '', stderr: '' } as R;
      }
    }
    try { pinned = memoKey(cwd, args, policy, opts.resolve, opts.shallow, opts.dir) ?? fixedKey(cwd, args, opts.resolve ?? defaultResolve, opts.shallow ?? defaultContext)
      ?? commitsAndPathsKey(cwd, args, policy, opts.resolve ?? defaultResolve, opts.shallow ?? defaultContext, (from, to) => {
        const r = ask(cwd, ['diff', '--name-only', '--no-renames', '-z', from, to], ...rest); return r.status === 0 ? r.stdout.split('\0').filter(Boolean) : null; },
      (x, y) => { const r = ask(cwd, ['merge-base', x, y], ...rest), sha = r.stdout.trim(); return r.status === 0 && SHA40.test(sha) ? sha : null; }); } catch { pinned = null; }
    if (!pinned) { memoStats.pass++; return run(cwd, args, ...rest); }
    const { key } = pinned; const pinnedArgs = pinned.args;
    const ttlMs = gitReadTtlMs('pure_git');
    if (ttlMs <= 0) return run(cwd, args, ...rest);
    let ran = null as R | null;
    try {
      const { value, source } = sharedReadWithSource(`pure-git:${key}`, { ttlMs, ...(opts.dir ? { dir: opts.dir } : {}), ...(opts.now ? { now: opts.now } : {}) }, () => {
        const r = run(cwd, pinnedArgs, ...rest); ran = r;
        const ancestorNo = args[0] === 'merge-base' && args.includes('--is-ancestor') && r.status === 1;
        // a clash names its tree and at least one file; exit 1 without them is an error
        const clash = args[0] === 'merge-tree' && r.status === 1 && /^[0-9a-f]{40}\n\S/.test(r.stdout);
        if (!(r.status === 0 || ancestorNo || clash) || Buffer.byteLength(r.stdout) > policy.git_memo.max_output_bytes) throw new NotCacheable(r);
        return { status: r.status, stdout: r.stdout };
      });
      // A caller may go on to read the merged tree: a kept answer whose tree was cleaned away is asked again.
      if (!ran && args[0] === 'merge-tree' && !existsSync(loosePath(gitCommonDir(cwd) ?? cwd, value.stdout.slice(0, 40)))) { memoStats.pass++; return run(cwd, args, ...rest); }
      if (!ran) { memoStats.hit++; return { status: value.status, stdout: value.stdout, stderr: '' } as R; }
      memoStats.miss++;
      if (source === 'computed' && ++writes % policy.git_memo.sweep_every_writes === 0) {
        try { sweep(opts.dir ?? gitReadCacheDir(), ttlMs, opts.now?.() ?? Date.now()); } catch { /* hygiene only */ }
      }
      return ran;
    } catch (e) {
      if (e instanceof NotCacheable) return e.answer as R;
      debug.log('hq-git-offload', 'memo.fallback', { reason: e instanceof Error ? e.message : String(e) }, { level: 'warn' });
      return ran ?? run(cwd, args, ...rest);
    }
  };
  return ask;
}
