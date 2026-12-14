// kit/host-paths — operational paths as «logical name + per-host resolution» (HOST-PATH-LITERALS-TO-CFG · 대표 12-13 19:5x).
// S: the land ledger stored the train checkout as the office literal `~/elanous-hq/latest`. On the DR cloud HQ
//    (Linux · home /home/<user>) the review loop resolved that path, found nothing and failed every round «without a reason»
//    until a hand-made sudo symlink papered over it. Restored config.json carried nine more such literals.
// C: ledgers and configs travel between hosts (vault restore · standby mirror · DR); a host's home is not part of the fact.
// Q: how does a ledger row written on one host read correctly on another, without hand-editing operational ledgers?
// A: one resolver. Ledgers and configs keep a resolvable token (`${hq.root}/latest` · `${state.root}/…` · `~/…`), never a host
//    literal; the host's own config (`paths.hqRoot` · `paths.stateRoot` · `paths.trainRepo`, default = $HOME-based) resolves it.
//    Writers normalize an absolute path to a token on write; readers resolve on read, and a legacy row that still carries another
//    host's home (`/Users/<u>/…` · `/home/<u>/…`) is re-rooted on this host — so old rows need no migration script.
// 세 얼굴: 관측 = `hostPathReport()` (which root a value took, legacy re-root or not) / 판단 근거 = the host config `paths.*` ⊕
//          `ELANOUS_HQ_ROOT` / 수복과 인계 = read-time re-root of legacy rows ⊕ the literal gate (scripts/ci-host-path-literal-gate.ts).
// 사용자에게: a backup restored on another machine (another OS user · Linux ⇄ macOS) just works — no path surgery, no symlinks.
import { isAbsolute, join, resolve, sep } from 'node:path';
import { DEFAULT_SEAT_STATE_SEGMENTS } from '../resource-facts/defaults.js';

/** The roots a host resolves tokens against. All absolute. */
export interface HostPathRoots {
  /** This host's home (`~` · `${home}`). */
  readonly home: string;
  /** The HQ root (`${hq.root}`) — config `paths.hqRoot` ⊕ `ELANOUS_HQ_ROOT`, default `<home>/elanous-hq`. */
  readonly hqRoot: string;
  /** The active state root (`${state.root}`) — config `paths.stateRoot`, default the active config dir. */
  readonly stateRoot: string;
}

export const HQ_ROOT_TOKEN = '${hq.root}';
export const STATE_ROOT_TOKEN = '${state.root}';
export const HOME_TOKEN = '${home}';

/** The directory name of the HQ root under a home — the one layout fact legacy rows are re-rooted by (resource facts). */
export const HQ_DIR_NAME = DEFAULT_SEAT_STATE_SEGMENTS[0]!;

/** A home-shaped absolute prefix: `/Users/<u>` (macOS) · `/home/<u>` (Linux) · `/root`. Group 1 = the home itself. */
const HOME_PREFIX = /^(\/Users\/[^/]+|\/home\/[^/]+|\/root)(?=\/|$)/;

const trimSlash = (p: string) => (p.length > 1 && p.endsWith('/') ? p.slice(0, -1) : p);
const under = (p: string, root: string) => p === root || p.startsWith(root.endsWith(sep) ? root : root + sep);
const rest = (p: string, root: string) => p.slice(root.length).replace(/^[/\\]+/, '');
const joinRest = (root: string, r: string) => (r ? join(root, r) : root);

/** The home part of an absolute path that sits under some home-shaped prefix, or null. */
export function homePrefixOf(p: string): string | null {
  const m = HOME_PREFIX.exec(p);
  return m ? m[1]! : null;
}

/** An absolute path under ANOTHER host's / user's home than `roots.home` (a literal that travelled here). */
export function isForeignHomePath(p: string, roots: Pick<HostPathRoots, 'home'>): boolean {
  if (!isAbsolute(p)) return false;
  const h = homePrefixOf(p);
  return h !== null && trimSlash(h) !== trimSlash(roots.home) && !under(p, trimSlash(roots.home));
}

/** Expand a token form to the token's root + rest (null when `p` carries no token). */
function expandToken(p: string, roots: HostPathRoots): string | null {
  const t: Array<[string, string]> = [[HQ_ROOT_TOKEN, roots.hqRoot], [STATE_ROOT_TOKEN, roots.stateRoot], [HOME_TOKEN, roots.home]];
  for (const [tok, root] of t) {
    if (p === tok) return root;
    if (p.startsWith(tok + '/')) return joinRest(root, p.slice(tok.length + 1));
  }
  if (p === '~') return roots.home;
  if (p.startsWith('~/')) return joinRest(roots.home, p.slice(2));
  return null;
}

/** Re-root a foreign-home path on this host: `<foreign>/elanous-hq/…` → `${hq.root}/…`, any other `<foreign>/…` → `~/…`. */
function rerootForeign(p: string): string | null {
  const h = homePrefixOf(p);
  if (!h) return null;
  const r = rest(p, h);
  if (r === HQ_DIR_NAME) return HQ_ROOT_TOKEN;
  if (r.startsWith(HQ_DIR_NAME + '/')) return `${HQ_ROOT_TOKEN}/${r.slice(HQ_DIR_NAME.length + 1)}`;
  return r ? `~/${r}` : '~';
}

export interface ResolveHostPathOptions {
  /** Whether a path exists on this host — a foreign-home path that DOES exist (another real user here) is left alone. */
  readonly exists?: (p: string) => boolean;
}

/** Read side — the one resolver. Token → this host's root; legacy foreign-home literal → re-rooted here; anything else unchanged. */
export function resolvePortablePath(p: string, roots: HostPathRoots, opts: ResolveHostPathOptions = {}): string {
  if (typeof p !== 'string' || !p) return p;
  const tokened = expandToken(p, roots);
  if (tokened !== null) return tokened;
  if (isForeignHomePath(p, roots) && !(opts.exists?.(p) ?? false)) {
    const token = rerootForeign(p);
    if (token !== null) return expandToken(token, roots) ?? p;
  }
  return p;
}

/** Write side — an absolute path becomes the token of its deepest root (`${state.root}` · `${hq.root}` · `~`). A foreign-home
 *  literal is tokenized by layout, so the same logical place stores the same text on every host. Relative / unrooted = unchanged. */
export function portableHostPath(p: string, roots: HostPathRoots): string {
  if (typeof p !== 'string' || !p) return p;
  if (expandToken(p, roots) !== null) return p; // already a token
  if (!isAbsolute(p)) return p;
  const abs = trimSlash(resolve(p));
  const candidates: Array<[string, string]> = [
    [STATE_ROOT_TOKEN, trimSlash(roots.stateRoot)],
    [HQ_ROOT_TOKEN, trimSlash(roots.hqRoot)],
    ['~', trimSlash(roots.home)],
  ];
  const hit = candidates.filter(([, root]) => under(abs, root)).sort((a, b) => b[1].length - a[1].length)[0];
  if (hit) { const r = rest(abs, hit[1]); return r ? `${hit[0]}/${r}` : hit[0]; }
  if (isForeignHomePath(abs, roots)) return rerootForeign(abs) ?? p;
  return p;
}

/** Pure, host-free normalization by the DEFAULT HQ layout only (no roots needed — safe inside ledger folds): a token stays,
 *  `<any home>/elanous-hq[/…]` becomes `${hq.root}[/…]`, anything else is unchanged. A custom HQ root (config `paths.hqRoot`) is
 *  invisible here by design — its writer stores the token itself (`portableHostPath` with live roots), so a guess like
 *  `~/custom-hq/latest` is never made up for it (terra r1 · #46036). */
export function portableByLayout(p: string): string {
  if (typeof p !== 'string' || !p) return p;
  if (p === '~' || p.startsWith('~/') || p.startsWith('${')) return p;
  const h = isAbsolute(p) ? homePrefixOf(p) : null;
  if (!h) return p;
  const r = rest(trimSlash(p), h);
  if (r === HQ_DIR_NAME) return HQ_ROOT_TOKEN;
  if (r.startsWith(HQ_DIR_NAME + '/')) return `${HQ_ROOT_TOKEN}/${r.slice(HQ_DIR_NAME.length + 1)}`;
  return p;
}

/** The same logical place on any host (token-equal after normalization) — comparisons never see a host's home. */
export function sameHostPath(a: string | null | undefined, b: string | null | undefined, roots: HostPathRoots): boolean {
  if (!a || !b) return a === b;
  return portableHostPath(a, roots) === portableHostPath(b, roots);
}

export interface HostPathReport { readonly input: string; readonly resolved: string; readonly via: 'token' | 'legacy-reroot' | 'literal' | 'relative' }

/** Observation face — how a value resolved on this host (for `eln … --json` style reports and scenes). */
export function hostPathReport(p: string, roots: HostPathRoots, opts: ResolveHostPathOptions = {}): HostPathReport {
  const resolved = resolvePortablePath(p, roots, opts);
  const via = expandToken(p, roots) !== null ? 'token'
    : resolved !== p ? 'legacy-reroot'
    : isAbsolute(p) ? 'literal' : 'relative';
  return { input: p, resolved, via };
}

/** Host config `paths` section (config.json) — every value may itself be a token or `~/…`. */
export interface HostPathsConfig { readonly hqRoot?: string; readonly stateRoot?: string; readonly trainRepo?: string }

export function parseHostPathsConfig(raw: unknown): HostPathsConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const o = raw as Record<string, unknown>;
  const s = (k: string) => (typeof o[k] === 'string' && (o[k] as string).trim() ? (o[k] as string).trim() : undefined);
  return { ...(s('hqRoot') ? { hqRoot: s('hqRoot')! } : {}), ...(s('stateRoot') ? { stateRoot: s('stateRoot')! } : {}), ...(s('trainRepo') ? { trainRepo: s('trainRepo')! } : {}) };
}

/** Build the roots: config `paths.*` (token-expanded against home) ⊕ `ELANOUS_HQ_ROOT` ⊕ defaults ($HOME-based · active config dir). */
export function hostPathRoots(input: { home: string; configDir: string; config?: HostPathsConfig; env?: Readonly<Record<string, string | undefined>> }): HostPathRoots {
  const home = trimSlash(input.home);
  const base: HostPathRoots = { home, hqRoot: join(home, HQ_DIR_NAME), stateRoot: trimSlash(input.configDir) };
  const env = input.env ?? {};
  const pick = (v: string | undefined, fallback: string, against: HostPathRoots) => (v ? trimSlash(resolve(expandToken(v, against) ?? v)) : fallback);
  const hqRoot = pick(input.config?.hqRoot ?? (env.ELANOUS_HQ_ROOT?.trim() || undefined), base.hqRoot, base);
  const withHq = { ...base, hqRoot };
  const stateRoot = pick(input.config?.stateRoot, base.stateRoot, withHq);
  return { home, hqRoot, stateRoot };
}

/** The train checkout: `LAND_TRAIN_REPO` ⊕ config `paths.trainRepo` (both may be tokens) ⊕ the given fallback (the cwd). */
export function trainRepoPath(input: { roots: HostPathRoots; config?: HostPathsConfig; env?: Readonly<Record<string, string | undefined>>; fallback: string; exists?: (p: string) => boolean }): string {
  const v = input.env?.LAND_TRAIN_REPO?.trim() || input.config?.trainRepo;
  return resolve(v ? resolvePortablePath(v, input.roots, input.exists ? { exists: input.exists } : {}) : input.fallback);
}
