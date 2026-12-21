// HAND-WORKSPACE kit (HAND-WORKROOT-ENOENT 흡수 · 대표 12-02 12:4x «손 작업용 폴더는 공용화» · 12:5x «본부 밑에 정착 ·
// 폴더 루트를 정하게 하고 규칙적으로 늘어나게»).
// S: hand folders were made (or not made) in six places — 12-02 07:03~ 81 GATE-DESK launches and VM hands' first turn died ENOENT
//    because the resolver moved the child cwd to a folder nobody created.
// C: work/ · tmp/ · worktrees/ grew on every host with no shape and no owner.
// Q: one maker, one root, one growth rule — and a view at HQ.
// A: `ensureHandWorkspace` — the only maker: one root per host (policy `root` / `host_roots`), fixed tree
//    <root>/<SEAT>/{work,tmp,logs,worktrees}, idempotent, mode from policy, free-disk floor checked first, refuses paths outside
//    the root, writes the marker that makes the seat folder «registered». `handWorkspaceStatus` reads one host's root
//    (seats · worktree count vs limit · stale tmp · unregistered folders · legacy folders outside the root).
//    Values live in graphs/policies/hand-workspace.yaml (one reader: parseHandWorkspacePolicy).
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, statfsSync, writeFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { DEFAULT_SEAT_STATE_SEGMENTS } from '../resource-facts/defaults.js';

export const HAND_KINDS = ['tui', 'job', 'harness', 'remote'] as const;
export type HandKind = typeof HAND_KINDS[number];
export const LAYOUT_KEYS = ['work', 'tmp', 'logs', 'worktrees'] as const;
export type LayoutKey = typeof LAYOUT_KEYS[number];

export interface HandWorkspacePolicy {
  readonly version: 1;
  readonly root: string;
  readonly hostRoots: Readonly<Record<string, string>>;
  readonly layout: Readonly<Record<LayoutKey, string>>;
  readonly kinds: Readonly<Record<HandKind, readonly LayoutKey[]>>;
  readonly dirMode: number;
  readonly minFreeMb: number;
  readonly limits: { readonly maxWorktreesPerSeat: number; readonly maxSeatMb: number };
  readonly worktreeIdPattern: RegExp;
  readonly marker: string;
  readonly legacyRoots: readonly string[];
  readonly legacyHomeEntries?: Readonly<Record<string, readonly string[]>>;
  /** WORKSPACE-BY-NEED: the folder under the root that holds per-job scratch folders (`_jobs` · never a seat name). */
  readonly jobsDir: string;
  /** WORKER-WORKTREE-ON-DATA-DISK: on a host with a separate data disk mounted at `mount`, the hand root is <mount>/<dir>. */
  readonly dataDisk: { readonly on: boolean; readonly dir: string; readonly mount: string | null };
}

export type HandWorkspaceErrorCode = 'bad-seat' | 'bad-kind' | 'bad-id' | 'outside-root' | 'disk-low' | 'not-writable' | 'policy';

export class HandWorkspaceError extends Error {
  constructor(readonly code: HandWorkspaceErrorCode, message: string) { super(message); this.name = 'HandWorkspaceError'; }
}

const SEAT_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const SEG_RE = /^[A-Za-z0-9._-]+$/;
const HQ_DIR = DEFAULT_SEAT_STATE_SEGMENTS[0]!;

export const DEFAULT_HAND_WORKSPACE_POLICY_PATH = join(resolve(import.meta.dir, '../../..'), 'graphs/policies/hand-workspace.yaml');

const fail = (m: string): never => { throw new HandWorkspaceError('policy', `hand-workspace policy: ${m}`); };
const posNum = (v: unknown, l: string): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : fail(`${l} must be a non-negative number`));
const segment = (v: unknown, l: string): string => (typeof v === 'string' && SEG_RE.test(v) && v !== '.' && v !== '..' ? v : fail(`${l} must be one plain folder name`));

/** Parse and validate graphs/policies/hand-workspace.yaml (fail-closed — a bad policy names itself, never guesses). */
export function parseHandWorkspacePolicy(text: string, opts: { dataMount?: string | null } = {}): HandWorkspacePolicy {
  const raw = parseYaml(text) as Record<string, unknown> | null;
  if (!raw || typeof raw !== 'object' || raw.version !== 1) fail('version must be 1');
  const r = raw as Record<string, unknown>;
  const root = typeof r.root === 'string' && r.root.trim() ? r.root.trim() : fail('root required');
  if (!isAbsolute(root)) segment(root, 'root');
  const hostRoots: Record<string, string> = {};
  for (const [h, v] of Object.entries((r.host_roots ?? {}) as Record<string, unknown>)) {
    if (typeof v !== 'string' || !isAbsolute(v)) fail(`host_roots.${h} must be absolute`);
    hostRoots[h] = v as string;
  }
  const lay = (r.layout ?? {}) as Record<string, unknown>;
  const layout = Object.fromEntries(LAYOUT_KEYS.map((k) => [k, segment(lay[k], `layout.${k}`)])) as Record<LayoutKey, string>;
  const kindsRaw = (r.kinds ?? {}) as Record<string, unknown>;
  const kinds = Object.fromEntries(HAND_KINDS.map((k) => {
    const list = kindsRaw[k];
    if (!Array.isArray(list) || !list.every((x) => (LAYOUT_KEYS as readonly string[]).includes(x as string))) fail(`kinds.${k} must list layout keys`);
    return [k, list as LayoutKey[]];
  })) as Record<HandKind, LayoutKey[]>;
  const modeText = String(r.dir_mode ?? '');
  if (!/^0?[0-7]{3}$/.test(modeText)) fail('dir_mode must be an octal string like 0755');
  const lim = (r.limits ?? {}) as Record<string, unknown>;
  let idRe: RegExp;
  try { idRe = new RegExp(String(r.worktree_id_pattern ?? fail('worktree_id_pattern required'))); } catch (e) { if (e instanceof HandWorkspaceError) throw e; return fail('worktree_id_pattern invalid'); }
  const legacy = Array.isArray(r.legacy_roots) ? r.legacy_roots.map((x, i) => segment(x, `legacy_roots[${i}]`)) : [];
  const legacyHomeEntries = Object.fromEntries(Object.entries(r.legacy_home_entries ?? {}).map(([h, entries]) => {
    if (!Array.isArray(entries)) return fail(`legacy_home_entries.${h} must list folder names`);
    return [h, entries.map((entry, i) => segment(entry, `legacy_home_entries.${h}[${i}]`))];
  }));
  const dd = (r.data_disk ?? {}) as Record<string, unknown>;
  const mount = opts.dataMount ?? null;
  if (mount !== null && (!isAbsolute(mount) || mount.split('/').includes('..'))) fail('data mount must be absolute');
  const dataDisk = { on: dd.on === true, dir: dd.dir === undefined ? 'elanous-hands' : segment(dd.dir, 'data_disk.dir'), mount };
  return {
    version: 1, root, hostRoots, layout, kinds, dataDisk,
    dirMode: Number.parseInt(modeText, 8),
    minFreeMb: posNum(r.min_free_mb, 'min_free_mb'),
    limits: { maxWorktreesPerSeat: posNum(lim.max_worktrees_per_seat, 'limits.max_worktrees_per_seat'), maxSeatMb: posNum(lim.max_seat_mb, 'limits.max_seat_mb') },
    worktreeIdPattern: idRe,
    marker: segment(r.marker, 'marker'),
    legacyRoots: legacy, legacyHomeEntries,
    jobsDir: r.jobs_dir === undefined ? '_jobs' : (() => {
      const j = segment(r.jobs_dir, 'jobs_dir');
      return SEAT_RE.test(j) ? fail('jobs_dir must not look like a seat name (start it with _)') : j;
    })(),
  };
}

/** The data-disk mount point has one source: host-readiness.yaml checks.disk.data_mount (missing file or key = no data disk). */
function readDataMount(path: string): string | null {
  try {
    const m = ((parseYaml(readFileSync(path, 'utf8')) as { checks?: { disk?: { data_mount?: unknown } } } | null)?.checks?.disk?.data_mount);
    return typeof m === 'string' && m.trim() ? m.trim() : null;
  } catch { return null; }
}

let cached: { path: string; mtimeMs: number; policy: HandWorkspacePolicy } | null = null;
/** Read the policy file (cached by mtime). */
export function loadHandWorkspacePolicy(path = DEFAULT_HAND_WORKSPACE_POLICY_PATH): HandWorkspacePolicy {
  let mtimeMs = -1;
  try { mtimeMs = statSync(path).mtimeMs; } catch { fail(`unreadable ${path}`); }
  if (cached && cached.path === path && cached.mtimeMs === mtimeMs) return cached.policy;
  const policy = parseHandWorkspacePolicy(readFileSync(path, 'utf8'), { dataMount: readDataMount(join(dirname(path), 'host-readiness.yaml')) });
  cached = { path, mtimeMs, policy };
  return policy;
}

export function normalizeHandSeat(raw: string | null | undefined): string {
  const s = (raw ?? '').trim();
  if (!SEAT_RE.test(s)) throw new HandWorkspaceError('bad-seat', `hand workspace: invalid seat ${JSON.stringify(raw ?? '')}`);
  return s.toUpperCase();
}

export function shortHost(): string { return hostname().split('.')[0] ?? 'local'; }

export interface HandRootOpts {
  readonly host?: string;
  /** HQ folder (default ~/elanous-hq). */
  readonly hqRoot?: string;
  readonly homeDir?: string;
  readonly policy?: HandWorkspacePolicy;
  /** Data-disk probe. Default: the live probe, only for this host's own HQ (a scratch HQ in tests keeps its own tree). */
  readonly dataDisk?: DataDiskProbe;
}

export interface DataDiskProbe {
  /** `path` is a directory on a different device than its parent (a folder left by an unmounted volume is not a disk). */
  readonly isMountPoint: (path: string) => boolean;
  /** `path` (or its nearest existing ancestor) can be written. */
  readonly isWritable: (path: string) => boolean;
}

export const liveDataDiskProbe: DataDiskProbe = {
  isMountPoint: (p) => { try { const s = statSync(p); return s.isDirectory() && s.dev !== statSync(dirname(resolve(p))).dev; } catch { return false; } },
  isWritable: (p) => { try { accessSync(nearestExisting(p), constants.W_OK); return true; } catch { return false; } },
};

/** used = root on the data disk · absent = no data disk mounted · not-writable = mounted but read-only → fell back · off = not asked. */
export type DataDiskState = 'used' | 'absent' | 'not-writable' | 'off';
export interface HandRootChoice {
  readonly root: string;
  readonly source: 'host-override' | 'data-disk' | 'hq';
  readonly dataDisk: DataDiskState;
  readonly mount: string | null;
}

/** Where this host's hand root lives and why: host override › data disk (mounted · writable) › under the HQ folder. */
export function handRootChoice(opts: HandRootOpts = {}): HandRootChoice {
  const policy = opts.policy ?? loadHandWorkspacePolicy();
  const host = opts.host ?? shortHost();
  const mount = policy.dataDisk?.mount ?? null;
  const override = policy.hostRoots[host];
  if (override) return { root: resolve(override), source: 'host-override', dataDisk: 'off', mount };
  const home = opts.homeDir ?? homedir();
  const hq = opts.hqRoot ?? join(home, HQ_DIR);
  const base = { root: isAbsolute(policy.root) ? resolve(policy.root) : resolve(hq, policy.root), source: 'hq' as const, mount };
  const ownHq = resolve(home) === resolve(homedir()) && resolve(hq) === resolve(homedir(), HQ_DIR);
  const probe = opts.dataDisk ?? (ownHq ? liveDataDiskProbe : null);
  if (!policy.dataDisk?.on || !mount || !probe) return { ...base, dataDisk: 'off' };
  if (!probe.isMountPoint(mount)) return { ...base, dataDisk: 'absent' };
  const root = join(resolve(mount), policy.dataDisk.dir);
  if (!probe.isWritable(root)) return { ...base, dataDisk: 'not-writable' };
  return { root, source: 'data-disk', dataDisk: 'used', mount };
}

/** The one hand root of a host. */
export function handRoot(opts: HandRootOpts = {}): string {
  return handRootChoice(opts).root;
}

export interface HandWorkspacePaths {
  readonly seat: string;
  readonly host: string;
  readonly root: string;
  readonly seatDir: string;
  readonly workDir: string;
  readonly tmpDir: string;
  readonly logsDir: string;
  readonly worktreesDir: string;
}

/** Paths of one seat's workspace (pure · no folder is made). */
export function handWorkspacePaths(seatRaw: string, opts: HandRootOpts = {}): HandWorkspacePaths {
  const policy = opts.policy ?? loadHandWorkspacePolicy();
  const seat = normalizeHandSeat(seatRaw);
  const host = opts.host ?? shortHost();
  const root = handRoot({ ...opts, policy, host });
  const seatDir = join(root, seat);
  return {
    seat, host, root, seatDir,
    workDir: join(seatDir, policy.layout.work),
    tmpDir: join(seatDir, policy.layout.tmp),
    logsDir: join(seatDir, policy.layout.logs),
    worktreesDir: join(seatDir, policy.layout.worktrees),
  };
}

const within = (p: string, root: string): boolean => { const a = resolve(p); const r = resolve(root); return a === r || a.startsWith(`${r}${sep}`); };

/** Refuse any hand path outside this host's hand root (or outside the seat's own folder when `seat` is given). */
export function assertInsideHandRoot(path: string, opts: HandRootOpts & { seat?: string } = {}): string {
  const root = handRoot(opts);
  const bound = opts.seat ? join(root, normalizeHandSeat(opts.seat)) : root;
  if (!within(path, bound)) throw new HandWorkspaceError('outside-root', `hand workspace: ${path} is outside ${bound} (one hand root per host — graphs/policies/hand-workspace.yaml)`);
  return resolve(path);
}

const yyyymmdd = (d: Date): string => d.toISOString().slice(0, 10).replace(/-/g, '');

/** The worktree folder for a cell / PR: <root>/<SEAT>/worktrees/<id>-<yyyymmdd> (pure · naming rule). */
export function handWorktreePath(seatRaw: string, id: string, opts: HandRootOpts & { date?: Date } = {}): string {
  const policy = opts.policy ?? loadHandWorkspacePolicy();
  if (!policy.worktreeIdPattern.test(id) || id.includes('..')) throw new HandWorkspaceError('bad-id', `hand workspace: worktree id ${JSON.stringify(id)} breaks ${policy.worktreeIdPattern}`);
  const p = handWorkspacePaths(seatRaw, { ...opts, policy });
  return join(p.worktreesDir, `${id}-${yyyymmdd(opts.date ?? new Date())}`);
}

export interface HandWorkspaceDeps {
  readonly mkdir: (path: string, mode: number) => void;
  readonly exists: (path: string) => boolean;
  readonly isWritableDir: (path: string) => boolean;
  /** Free MB on the filesystem holding `path` (nearest existing ancestor); null = unknown (check skipped, said in result). */
  readonly freeMb: (path: string) => number | null;
  readonly readText: (path: string) => string | null;
  readonly writeText: (path: string, text: string) => void;
  readonly now: () => Date;
}

function nearestExisting(path: string): string {
  let p = resolve(path);
  while (!existsSync(p)) { const up = dirname(p); if (up === p) break; p = up; }
  return p;
}

export const liveHandWorkspaceDeps: HandWorkspaceDeps = {
  mkdir: (p, mode) => { mkdirSync(p, { recursive: true, mode }); },
  exists: (p) => existsSync(p),
  isWritableDir: (p) => { try { if (!statSync(p).isDirectory()) return false; accessSync(p, constants.W_OK); return true; } catch { return false; } },
  freeMb: (p) => { try { const s = statfsSync(nearestExisting(p)); return Math.floor((Number(s.bavail) * Number(s.bsize)) / (1024 * 1024)); } catch { return null; } },
  readText: (p) => { try { return readFileSync(p, 'utf8'); } catch { return null; } },
  writeText: (p, t) => { writeFileSync(p, t); },
  now: () => new Date(),
};

export interface HandWorkspaceMarker {
  readonly schema: 'hand-workspace/1';
  readonly seat: string;
  readonly host: string;
  readonly kinds: readonly HandKind[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface EnsureHandWorkspaceInput extends HandRootOpts {
  readonly seat: string;
  readonly kind: HandKind;
}

export interface EnsureHandWorkspaceResult extends HandWorkspacePaths {
  readonly kind: HandKind;
  /** Folders this call made (empty on a repeat call — idempotent). */
  readonly created: readonly string[];
  readonly freeMb: number | null;
  /** The marker was written or changed now (a new registration). */
  readonly registeredNow: boolean;
  /** Why the root is where it is (data disk used · absent · read-only fallback). */
  readonly rootChoice: HandRootChoice;
}

/**
 * Make one seat's hand workspace under the host's single hand root and return its folders.
 * Idempotent · mode from policy · free-disk floor first · refuses anything outside the root · marker = registered.
 */
export function ensureHandWorkspace(input: EnsureHandWorkspaceInput, deps: HandWorkspaceDeps = liveHandWorkspaceDeps): EnsureHandWorkspaceResult {
  const policy = input.policy ?? loadHandWorkspacePolicy();
  if (!(HAND_KINDS as readonly string[]).includes(input.kind)) throw new HandWorkspaceError('bad-kind', `hand workspace: unknown kind ${input.kind} (${HAND_KINDS.join(' · ')})`);
  const rootChoice = handRootChoice({ ...input, policy });
  const paths = handWorkspacePaths(input.seat, { ...input, policy });
  const want = [paths.seatDir, ...policy.kinds[input.kind].map((k) => ({ work: paths.workDir, tmp: paths.tmpDir, logs: paths.logsDir, worktrees: paths.worktreesDir })[k])];
  for (const p of want) assertInsideHandRoot(p, { ...input, policy, host: paths.host, seat: paths.seat });
  const missing = want.filter((p) => !deps.exists(p));
  const freeMb = deps.freeMb(paths.root);
  if (missing.length > 0 && freeMb !== null && freeMb < policy.minFreeMb) {
    throw new HandWorkspaceError('disk-low', `hand workspace ${paths.seat}@${paths.host}: free ${freeMb}MB < min_free_mb ${policy.minFreeMb}MB at ${paths.root} — free space (eln hand workspace status) before launching hands`);
  }
  for (const p of missing) {
    try { deps.mkdir(p, policy.dirMode); } catch (e) {
      throw new HandWorkspaceError('not-writable', `hand workspace ${paths.seat}@${paths.host}: cannot create ${p}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  for (const p of want) {
    if (!deps.isWritableDir(p)) throw new HandWorkspaceError('not-writable', `hand workspace ${paths.seat}@${paths.host}: ${p} is not a writable folder`);
  }
  // Marker: the registration record. Rewritten only when it is new or its kinds grew (no churn per spawn).
  const markerPath = join(paths.seatDir, policy.marker);
  let prev: HandWorkspaceMarker | null = null;
  try { const t = deps.readText(markerPath); prev = t ? JSON.parse(t) as HandWorkspaceMarker : null; } catch { prev = null; }
  const kinds = [...new Set([...(prev?.kinds ?? []), input.kind])].sort() as HandKind[];
  let registeredNow = false;
  if (!prev || prev.seat !== paths.seat || kinds.length !== (prev.kinds?.length ?? 0)) {
    const at = deps.now().toISOString();
    const marker: HandWorkspaceMarker = { schema: 'hand-workspace/1', seat: paths.seat, host: paths.host, kinds, createdAt: prev?.createdAt ?? at, updatedAt: at };
    try { deps.writeText(markerPath, `${JSON.stringify(marker)}\n`); registeredNow = true; } catch { /* marker is a record, never a stop */ }
  }
  return { ...paths, kind: input.kind, created: missing, freeMb, registeredNow, rootChoice };
}

// ── status ────────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface HandWorktreeRow { readonly name: string; readonly path: string; readonly ageDays: number }
export interface HandSeatStatus {
  readonly seat: string;
  readonly registered: boolean;
  readonly dirs: Readonly<Record<LayoutKey, boolean>>;
  readonly worktrees: readonly HandWorktreeRow[];
  readonly staleTmp: readonly { path: string; ageHours: number }[];
  readonly overWorktreeLimit: boolean;
  /** Oldest worktrees beyond the per-seat limit — proposals, never removed here (macrophage wt-hygiene removes clean stale ones). */
  readonly cleanupProposals: readonly string[];
}
export interface HandLegacyRoot { readonly root: string; readonly path: string; readonly entries: number }
export interface HandWorkspaceStatus {
  readonly schema: 'hand-workspace-status/1';
  readonly host: string;
  readonly root: string;
  /** Why the root is where it is — `dataDisk: not-writable` is the fallback row an operator acts on. */
  readonly rootChoice?: HandRootChoice;
  readonly rootExists: boolean;
  readonly freeMb: number | null;
  readonly seats: readonly HandSeatStatus[];
  /** Folders under the root that the kit did not make (no marker) — an anomaly. */
  readonly unregistered: readonly string[];
  /** Pre-root scattered hand folders (outside the root) — migration is its own cell. */
  readonly outsideRoot: readonly HandLegacyRoot[];
}

export interface HandStatusDeps {
  readonly list: (dir: string) => string[] | null;
  readonly isLinkedCheckout?: (dir: string) => boolean;
  readonly mtimeMs: (path: string) => number | null;
  readonly isDir: (path: string) => boolean;
  readonly exists: (path: string) => boolean;
  readonly freeMb: (path: string) => number | null;
  readonly now: () => Date;
}

export const liveHandStatusDeps: HandStatusDeps = {
  list: (d) => {
    try { return readdirSync(d); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  },
  isLinkedCheckout: (d) => {
    const gitFile = join(d, '.git');
    try {
      return statSync(gitFile).isFile() && /^gitdir: .*[\\/]worktrees[\\/]/.test(readFileSync(gitFile, 'utf8'));
    } catch (error) {
      if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return false;
      throw error;
    }
  },
  mtimeMs: (p) => { try { return statSync(p).mtimeMs; } catch { return null; } },
  isDir: (p) => { try { return statSync(p).isDirectory(); } catch { return false; } },
  exists: (p) => existsSync(p),
  freeMb: liveHandWorkspaceDeps.freeMb,
  now: () => new Date(),
};

export interface HandStatusInput extends HandRootOpts {
  /** Stale age for tmp entries (hours) — pass the macrophage tmp_gc value so there is one number. */
  readonly tmpStaleHours: number;
  readonly seat?: string;
}

/** Read one host's hand root: seats · worktrees vs limit · stale tmp · unregistered folders · legacy folders outside the root. */
export function handWorkspaceStatus(input: HandStatusInput, deps: HandStatusDeps = liveHandStatusDeps): HandWorkspaceStatus {
  const policy = input.policy ?? loadHandWorkspacePolicy();
  const host = input.host ?? shortHost();
  const rootChoice = handRootChoice({ ...input, policy, host });
  const root = rootChoice.root;
  const nowMs = deps.now().getTime();
  const only = input.seat ? normalizeHandSeat(input.seat) : null;
  const names = (deps.list(root) ?? []).filter((n) => !n.startsWith('.') && n !== policy.jobsDir && deps.isDir(join(root, n)) && (!only || n === only)).sort();
  const seats: HandSeatStatus[] = [];
  const unregistered: string[] = [];
  for (const name of names) {
    const seatDir = join(root, name);
    const registered = SEAT_RE.test(name) && name === name.toUpperCase() && deps.exists(join(seatDir, policy.marker));
    if (!registered) { unregistered.push(seatDir); continue; }
    const dirs = Object.fromEntries(LAYOUT_KEYS.map((k) => [k, deps.isDir(join(seatDir, policy.layout[k]))])) as Record<LayoutKey, boolean>;
    const wtDir = join(seatDir, policy.layout.worktrees);
    const worktrees = (deps.list(wtDir) ?? []).filter((n) => !n.startsWith('.')).map((n) => {
      const path = join(wtDir, n); const m = deps.mtimeMs(path);
      return { name: n, path, ageDays: m === null ? 0 : Math.max(0, (nowMs - m) / 86_400_000) };
    }).sort((a, b) => b.ageDays - a.ageDays);
    const tmpDir = join(seatDir, policy.layout.tmp);
    const staleTmp = (deps.list(tmpDir) ?? []).map((n) => {
      const path = join(tmpDir, n); const m = deps.mtimeMs(path);
      return { path, ageHours: m === null ? 0 : Math.max(0, (nowMs - m) / 3_600_000) };
    }).filter((e) => e.ageHours >= input.tmpStaleHours);
    const over = worktrees.length > policy.limits.maxWorktreesPerSeat;
    seats.push({ seat: name, registered, dirs, worktrees, staleTmp, overWorktreeLimit: over,
      cleanupProposals: over ? worktrees.slice(0, worktrees.length - policy.limits.maxWorktreesPerSeat).map((w) => w.path) : [] });
  }
  const home = input.homeDir ?? homedir();
  const hq = input.hqRoot ?? join(home, HQ_DIR);
  const outsideRoot: HandLegacyRoot[] = [];
  if (!only) {
    for (const name of policy.legacyRoots) {
      const path = join(hq, name);
      if (resolve(path) === resolve(root)) continue;
      const entries = deps.list(path)?.length ?? 0;
      if (entries) outsideRoot.push({ root: name, path, entries });
    }
    const source = join(home, 'source');
    if (resolve(source) !== resolve(root)) {
      const known = new Set(policy.legacyHomeEntries?.[host] ?? []);
      const entries = (deps.list(source) ?? []).filter((name) => {
        const path = join(source, name);
        return resolve(path) !== resolve(root) && (known.has(name) || deps.isLinkedCheckout?.(path));
      }).length;
      if (entries) outsideRoot.push({ root: 'source', path: source, entries });
    }
  }
  return { schema: 'hand-workspace-status/1', host, root, rootChoice, rootExists: deps.isDir(root), freeMb: deps.freeMb(root), seats, unregistered, outsideRoot };
}

/** Provision remote folders through the installed CLI, with the host's policy and registration. */
export function remoteEnsureCommand(seatRaw: string, remoteHqRoot: string, kind: HandKind = 'remote'): string {
  const seat = normalizeHandSeat(seatRaw);
  if (/[\s'"$`\\]/.test(remoteHqRoot)) throw new HandWorkspaceError('outside-root', `hand workspace: unsafe remote root ${remoteHqRoot}`);
  return `~/.local/share/elanous/bin/eln hand workspace ensure --seat ${seat} --kind ${kind} --hq-root '${remoteHqRoot}' >/dev/null`;
}

// ── job scratch (WORKSPACE-BY-NEED · 대표 12-02 13:3x) ─────────────────────────────────────────────────────────────────────
// A GATE-DESK job whose kind declares `workspace: scratch` (graphs/policies/job-kinds.yaml) gets one temp folder for its one
// run: <root>/<jobs_dir>/<key>-XXXXXX, made here and removed when the run ends. A job never gets a lasting folder and a job
// requester's name (land-graph · GATE-DESK …) never becomes a folder.

const JOB_KEY_RE = /^[a-z][a-z0-9-]{0,80}$/u;

/** Make one job's scratch folder (mkdtemp under <root>/<jobs_dir>) — throws HandWorkspaceError with the reason. */
export function makeJobScratch(key: string, opts: HandRootOpts = {}): string {
  const policy = opts.policy ?? loadHandWorkspacePolicy();
  if (!JOB_KEY_RE.test(key)) throw new HandWorkspaceError('bad-id', `job scratch: key ${JSON.stringify(key)} breaks ${JOB_KEY_RE}`);
  const base = join(handRoot({ ...opts, policy }), policy.jobsDir);
  try {
    mkdirSync(base, { recursive: true, mode: policy.dirMode });
    return mkdtempSync(join(base, `${key}-`));
  } catch (e) {
    throw new HandWorkspaceError('not-writable', `job scratch ${key}: cannot create under ${base}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** Remove one job's scratch folder — only a folder inside <root>/<jobs_dir> (anything else is refused, nothing removed). */
export function removeJobScratch(path: string, opts: HandRootOpts = {}): void {
  const policy = opts.policy ?? loadHandWorkspacePolicy();
  const base = join(handRoot({ ...opts, policy }), policy.jobsDir);
  const abs = resolve(path);
  if (abs === resolve(base) || !within(abs, base)) throw new HandWorkspaceError('outside-root', `job scratch: ${path} is outside ${base}`);
  rmSync(abs, { recursive: true, force: true });
}
