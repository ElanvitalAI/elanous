/** HQ-GIT-FETCH-OFFLOAD (0.4.9 P0 · 대표 12-09 00:3x) — the HQ stops being the fleet's git server and stops recomputing
 *  answers it already had. ONE policy reader for graphs/policies/hq-git-offload.yaml.
 *  ① mirror seed: the script a gate host runs to fetch gate SHAs from the forge into its own mirror (HQ pushes only the rest).
 *  ② git memo: a pure git read (whitelisted shape, every revision a SHA) answered from a small on-disk cache. */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { debug } from '../../debug/log.js';
import { gitCommonDir, gitReadCacheDir, gitReadTtlMs, sharedReadWithSource } from '../git-read-cache/index.js';

export interface MemoCommandSpec { flags: string[]; require?: string[] }
export interface HqGitOffloadPolicy {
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
  const p = (parse(text) ?? {}) as { git_memo?: Partial<HqGitOffloadPolicy['git_memo']>; mirror_seed?: Partial<HqGitOffloadPolicy['mirror_seed']> };
  const pos = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : d);
  const m: Partial<HqGitOffloadPolicy['git_memo']> = p.git_memo ?? {};
  const commands: Record<string, MemoCommandSpec> = {};
  for (const [name, spec] of Object.entries(m.commands ?? {})) {
    if (!/^[a-z-]+$/.test(name) || !spec || !Array.isArray(spec.flags)) continue;
    commands[name] = { flags: spec.flags.filter((f: unknown): f is string => typeof f === 'string' && f.startsWith('-')), ...(Array.isArray(spec.require) ? { require: spec.require } : {}) };
  }
  return {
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
/** The revisions of a cacheable read, or null when the shape is not one the policy lists. */
export function pureShape(args: readonly string[], commands: Record<string, MemoCommandSpec>): { cmd: string; flags: string[]; positionals: string[] } | null {
  const [cmd, ...rest] = args;
  const spec = cmd ? commands[cmd] : undefined;
  if (!spec || !cmd) return null;
  const flags: string[] = []; const positionals: string[] = [];
  for (const a of rest) {
    if (a === '--') return null; // pathspecs: not cached
    if (a.startsWith('-')) { if (!spec.flags.includes(a)) return null; flags.push(a); continue; }
    if (!REV_TOKEN.test(a) || a.includes(':')) return null;
    positionals.push(a);
  }
  if (!positionals.length || (spec.require ?? []).some((f) => !flags.includes(f))) return null;
  // `git diff <one rev>` compares the WORKING TREE — not a pure read. Only <a> <b> or <a>..<b> / <a>...<b>.
  if (cmd === 'diff' && !(positionals.length === 2 || (positionals.length === 1 && positionals[0]!.includes('..')))) return null;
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
interface Shown { sig: string; packs: Set<string>; epoch: number; commits: Map<string, { epoch: number; loose: boolean }>; packed: { sig: string; text: string } }
const shown = new Map<string, Shown>();
const loosePath = (common: string, sha: string): string => join(common, 'objects', sha.slice(0, 2), sha.slice(2));

function shownIn(common: string): Shown | null {
  // Objects borrowed from another repository can go without a trace here.
  if (existsSync(join(common, 'objects', 'info', 'alternates'))) return null;
  const st = statSync(join(common, 'objects', 'pack'), { bigint: true });
  const sig = `${st.ino}:${st.mtimeNs}`;
  let s = shown.get(common);
  if (!s) shown.set(common, s = { sig: '', packs: new Set(), epoch: 0, commits: new Map(), packed: { sig: '', text: '' } });
  if (s.sig !== sig) {
    const now = new Set(readdirSync(join(common, 'objects', 'pack')).filter((f) => f.endsWith('.pack')));
    for (const f of s.packs) if (!now.has(f)) { s.epoch++; s.commits.clear(); break; }
    s.sig = sig; s.packs = now;
  }
  return s;
}

/** A full sha, or a remote branch read from the ref files (`origin/x` only while no other ref answers to that name) · null = ask git. */
function shaOnDisk(common: string, s: Shown, rev: string): string | null {
  if (SHA40.test(rev)) return rev;
  const m = /^(refs\/remotes\/|(?=origin\/))([\w][\w./-]*)$/u.exec(rev);
  if (!m || existsSync(join(common, 'reftable'))) return null;
  const file = join(common, 'packed-refs');
  let sig = '-';
  try { const st = statSync(file, { bigint: true }); sig = `${st.ino}:${st.size}:${st.mtimeNs}`; } catch { /* no packed refs */ }
  if (s.packed.sig !== sig) s.packed = { sig, text: sig === '-' ? '' : readFileSync(file, 'utf8') };
  const packed = (ref: string): string | null => {
    const at = s.packed.text.indexOf(` ${ref}\n`);
    return at < 40 ? null : s.packed.text.slice(at - 40, at);
  };
  if (!m[1] && [rev, `refs/${rev}`, `refs/tags/${rev}`, `refs/heads/${rev}`].some((r) => existsSync(join(common, r)) || packed(r) !== null)) return null;
  const ref = m[1] ? rev : `refs/remotes/${rev}`;
  let sha: string | null;
  try { sha = readFileSync(join(common, ref), 'utf8').trim(); } catch { sha = packed(ref); }
  return sha && SHA40.test(sha) ? sha : null;
}

const defaultResolve: Resolve = (cwd, revs) => {
  let common: string | null = null; let s: Shown | null = null;
  try { common = gitCommonDir(cwd); s = common ? shownIn(common) : null; } catch { s = null; }
  if (!common || !s) return gitResolve(cwd, revs);
  let shas: (string | null)[];
  try { shas = revs.map((r) => shaOnDisk(common!, s!, r)); } catch { return gitResolve(cwd, revs); }
  const there = (sha: string): boolean => {
    const c = s!.commits.get(sha);
    return !!c && c.epoch === s!.epoch && (!c.loose || existsSync(loosePath(common!, sha)));
  };
  if (shas.every((x) => x !== null && there(x))) return shas as string[];
  // The files were read before git answers: a pack that goes in between is seen at the next call.
  const out = gitResolve(cwd, revs);
  for (const sha of out ?? []) s.commits.set(sha, { epoch: s.epoch, loose: existsSync(loosePath(common, sha)) });
  return out;
};

/** Everything besides the SHAs that can change a history / diff answer, as one token · null = do not cache:
 *  history boundary (`<common>/shallow` content) · replace refs present (they rewrite ancestry → never cached) · the repo,
 *  global and attributes config files (diff.renames · attributes — by size+mtime). GIT_CONFIG_* env = never cached. */
type ContextToken = (cwd: string) => string | null;
const statSig = (path: string): string => { try { const st = statSync(path); return `${st.size}:${st.mtimeMs}`; } catch { return '-'; } };
const defaultContext: ContextToken = (cwd) => {
  const common = gitCommonDir(cwd);
  if (!common) return null;
  try { if (readdirSync(join(common, 'refs', 'replace')).length) return null; } catch { /* no loose replace refs */ }
  try { if (readFileSync(join(common, 'packed-refs'), 'utf8').includes(' refs/replace/')) return null; } catch { /* no packed refs */ }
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

const PATH_LEVEL_DIFF = new Set(['--name-only', '--name-status', '--no-color', '--no-ext-diff', '--no-renames', '-z']);
const isBareRoot = (cwd: string): boolean => gitCommonDir(cwd) === cwd;

/** Repository / object overrides in the environment: the wrapped runner may or may not strip them — never cache then. */
const REPO_ENV = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_NAMESPACE', 'GIT_REPLACE_REF_BASE', 'GIT_NO_REPLACE_OBJECTS', 'GIT_GRAFT_FILE', 'GIT_SHALLOW_FILE'] as const;
// GIT_CONFIG_GLOBAL / _SYSTEM / _COUNT / _PARAMETERS / _NOSYSTEM name config we do not track → never cache either.
export const repoEnvOverridden = (env: NodeJS.ProcessEnv = process.env): boolean =>
  REPO_ENV.some((k) => env[k] !== undefined && env[k] !== '') || Object.keys(env).some((k) => k.startsWith('GIT_CONFIG') && env[k] !== undefined);

export const memoStats = { hit: 0, miss: 0, pass: 0 };
let writes = 0;

/** A pure read pinned to SHAs: `args` = the same argv (flag order kept) with every revision replaced by its SHA — the
 *  command that runs is exactly the one the key names (no ref can move between key and run). null = not cacheable. */
export function memoKey(cwd: string, args: readonly string[], policy: HqGitOffloadPolicy, resolveRevs: Resolve = defaultResolve,
  contextOf: ContextToken = defaultContext): { key: string; args: string[] } | null {
  const shape = pureShape(args, policy.git_memo.commands);
  if (!shape) return null;
  const split = new Map<string, NonNullable<ReturnType<typeof splitRev>>>();
  for (const p of shape.positionals) { const x = splitRev(p); if (!x) return null; split.set(p, x); }
  const all = [...split.values()].flatMap((x) => x.parts);
  // Every revision goes through rev-parse — a symbolic ref is pinned, a literal SHA is proven present (a pruned object
  // must fail like direct git, never hit an old answer).
  const symbolic = [...new Set(all)];
  const pinned = new Map<string, string>();
  if (symbolic.length) {
    const shas = resolveRevs(cwd, symbolic);
    if (!shas) return null;
    symbolic.forEach((r, i) => pinned.set(r, shas[i]!));
  }
  if (repoEnvOverridden()) return null;
  const boundary = contextOf(cwd);
  if (boundary === null) return null;
  // A checkout reads `.gitattributes` from its working tree (any directory): content-sensitive diff output (binary → `-`,
  // textconv, hunks) can change without any SHA changing. There only path-level diff output is cached; a bare repo reads
  // attributes from the committed trees (SHA-covered) and info/attributes (in the context token).
  if (shape.cmd === 'diff' && !isBareRoot(cwd) && shape.flags.some((f) => !PATH_LEVEL_DIFF.has(f))) return null;
  const [cmd, ...rest] = args;
  const pinnedArgs = [cmd!, ...rest.map((a) => {
    const x = split.get(a);
    return x ? x.neg + x.parts.map((r) => pinned.get(r) ?? r).join(x.sep) : a;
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
  return (cwd, args, ...rest) => {
    const policy = opts.policy === undefined ? loadHqGitOffloadPolicy() : opts.policy;
    if (!policy?.git_memo.enabled) return run(cwd, args, ...rest);
    let pinned: { key: string; args: string[] } | null = null;
    try { pinned = memoKey(cwd, args, policy, opts.resolve, opts.shallow); } catch { pinned = null; }
    if (!pinned) { memoStats.pass++; return run(cwd, args, ...rest); }
    const { key } = pinned; const pinnedArgs = pinned.args;
    const ttlMs = gitReadTtlMs('pure_git');
    if (ttlMs <= 0) return run(cwd, args, ...rest);
    let ran = null as R | null;
    try {
      const { value, source } = sharedReadWithSource(`pure-git:${key}`, { ttlMs, ...(opts.dir ? { dir: opts.dir } : {}), ...(opts.now ? { now: opts.now } : {}) }, () => {
        const r = run(cwd, pinnedArgs, ...rest); ran = r;
        const ancestorNo = args[0] === 'merge-base' && args.includes('--is-ancestor') && r.status === 1;
        if (!(r.status === 0 || ancestorNo) || Buffer.byteLength(r.stdout) > policy.git_memo.max_output_bytes) throw new NotCacheable(r);
        return { status: r.status, stdout: r.stdout };
      });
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
}
