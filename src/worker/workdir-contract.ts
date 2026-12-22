import { sweepWorkspaceGc, type WorkspaceGcPort, type WorkspaceRow } from './capsule-workspace-gc.js';
// ELAN-WORKDIR-CONTRACT (0.4.5 P0 · TC · 대표 12-03 21:09 «엘란 워크트리당 디렉토리 계약을 잘 챙기게 — 우주 고려 등 정리된 형태로»).
// Design = 내부 문서 `ELAN-WORKDIR-CONTRACT` · policy = graphs/policies/elan-workdir.yaml.
//
// S: an Elan body (task Elan organ · child-harness capsule · fleet batch goal · mission worker) is a child process in its own
//    worktree. The parent knows which universe it runs in (manual MANUAL-isolation-and-config §1~§4) and which eln it is.
// C: every spawn site re-derived the rest on its own — the child inherited the parent env unsanitized, and `eln` came from
//    PATH. 12-03 gcp4 (`elan run land-repair-task --config-dir …/cfg-test-1203`, tree main): PATH had ~/.local/share/elanous/bin
//    first, so the child harness ran the INSTALLED (production) eln — a universe leak (cell ELAN-CHILD-USES-TREE-ELN). Earlier
//    the organ spawn lacked params.repo (#42293). Two sides of one decision, two sources (manual §7).
// Q: what is the ONE object that says where a body lives, which eln it runs, which env it gets and what happens to its
//    worktree — resolved once by the parent, passed down, and checked at every spawn site?
// A: this contract. `resolveElanWorkdirContract` (pure, from parent facts ⊕ the YAML) → `elanWorkdirBody` (pure, per body id)
//    → `validateElanWorkdirContract` (pure, typed refusal reasons) at each spawn site → `materializeElanWorkdir` (dirs ⊕ the
//    eln shim first on PATH). Cleanup = `elanWorkdirCleanupVerdict` (done → remove · failed → keep for autopsy · stopped →
//    remove) ⊕ `sweepElanAutopsy` (legacy marker adapter; readiness owns scheduled collection).
// 세 얼굴: 관측 = the contract in the run envelope ⊕ `eln elan contract [--json]` ⊕ the refusal line ·
//          판단 근거 = graphs/policies/elan-workdir.yaml ⊕ the parent's resolved universe (src/instance/*) ·
//          수복과 인계 = a refused spawn names its typed reason (the organ row keeps it) · a failed body's worktree stays for
//          autopsy with a marker, swept after `autopsy_max_age_h`.
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { isInstalledPackagePath } from '../instance/installed-package.js';
import type { ElanWorldGate, ElanWorldWorkdir } from '../loop-agent/v5/world.js';

export const ELAN_UNIVERSES = ['prod', 'test', 'sim', 'replay'] as const;
export type ElanUniverse = (typeof ELAN_UNIVERSES)[number];

// ---------- policy (graphs/policies/elan-workdir.yaml) ----------

export interface ElanWorkdirPolicy {
  readonly treeOnly: readonly ElanUniverse[];
  readonly configDirFlag: readonly ElanUniverse[];
  readonly dirs: { readonly bin: string; readonly runs: string; readonly memory: string; readonly scratch: string; readonly artifacts: string };
  readonly envKeep: readonly string[];
  readonly contractVars: readonly string[];
  readonly cleanup: { readonly onDone: 'remove'; readonly onFailed: 'keep' | 'remove'; readonly autopsyMaxAgeH: number };
}

export const elanWorkdirPolicyPath = (repoRoot = resolve(import.meta.dir, '../..')): string =>
  join(repoRoot, 'graphs', 'policies', 'elan-workdir.yaml');

const relDir = (v: unknown): string | null =>
  (typeof v === 'string' && v.trim() && !isAbsolute(v) && !v.split('/').includes('..') ? v.trim() : null);
const names = (v: unknown): string[] | null =>
  (Array.isArray(v) && v.every((x) => typeof x === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/u.test(x)) ? [...v] as string[] : null);
const universes = (v: unknown): ElanUniverse[] | null =>
  (Array.isArray(v) && v.every((x) => (ELAN_UNIVERSES as readonly string[]).includes(String(x))) ? [...v] as ElanUniverse[] : null);

/** Parse the policy — every missing or bad key is listed; a body never runs on a guessed contract. */
export function parseElanWorkdirPolicy(text: string): { policy: ElanWorkdirPolicy | null; errors: string[] } {
  const errors: string[] = [];
  let doc: Record<string, unknown> = {};
  try {
    const d = parseYaml(text) as unknown;
    if (d && typeof d === 'object') doc = d as Record<string, unknown>; else errors.push('a mapping is required');
  } catch (error) { errors.push(error instanceof Error ? error.message : String(error)); }
  const obj = (k: string): Record<string, unknown> => (doc[k] && typeof doc[k] === 'object' ? doc[k] as Record<string, unknown> : {});
  const need = <T>(key: string, v: T | null, what: string): T => { if (v === null) errors.push(`${key}: ${what}`); return v as T; };
  const u = obj('universes'); const d = obj('dirs'); const e = obj('env'); const c = obj('cleanup');
  const maxAge = typeof c.autopsy_max_age_h === 'number' && c.autopsy_max_age_h > 0 ? c.autopsy_max_age_h : null;
  const policy: ElanWorkdirPolicy = {
    treeOnly: need('universes.tree_only', universes(u.tree_only), `a list of ${ELAN_UNIVERSES.join('|')}`),
    configDirFlag: need('universes.config_dir_flag', universes(u.config_dir_flag), `a list of ${ELAN_UNIVERSES.join('|')}`),
    dirs: {
      bin: need('dirs.bin', relDir(d.bin), 'a relative path without ..'),
      runs: need('dirs.runs', relDir(d.runs), 'a relative path without ..'),
      memory: need('dirs.memory', relDir(d.memory), 'a relative path without ..'),
      scratch: need('dirs.scratch', relDir(d.scratch), 'a relative path without ..'),
      artifacts: need('dirs.artifacts', relDir(d.artifacts), 'a relative path without ..'),
    },
    envKeep: need('env.keep', names(e.keep), 'a list of env names'),
    contractVars: need('env.contract_vars', names(e.contract_vars), 'a list of env names'),
    cleanup: {
      onDone: need('cleanup.on_done', c.on_done === 'remove' ? 'remove' as const : null, 'remove'),
      onFailed: need('cleanup.on_failed', c.on_failed === 'keep' || c.on_failed === 'remove' ? c.on_failed : null, 'keep | remove'),
      autopsyMaxAgeH: need('cleanup.autopsy_max_age_h', maxAge, 'a number > 0'),
    },
  };
  for (const k of ['PATH', 'TMPDIR', 'ELANOUS_STATE_DIR']) if (policy.contractVars && !policy.contractVars.includes(k)) errors.push(`env.contract_vars: ${k} is required`);
  return errors.length ? { policy: null, errors } : { policy, errors };
}

export function loadElanWorkdirPolicy(path = elanWorkdirPolicyPath()): ElanWorkdirPolicy {
  if (!existsSync(path)) throw new Error(`elan-workdir policy missing: ${path}`);
  const parsed = parseElanWorkdirPolicy(readFileSync(path, 'utf8'));
  if (!parsed.policy) throw new Error(`elan-workdir policy: ${parsed.errors.join('; ')}`);
  return parsed.policy;
}

// ---------- the contract ----------

/** The eln every body of the run uses — the parent's own resolved entry, never a PATH lookup. */
export interface ElanElnEntry {
  /** argv prefix for «eln …» (absolute · `--config-dir` included where the universe needs it). */
  readonly argv: readonly string[];
  readonly source: 'tree' | 'installed';
  /** What the PARENT itself runs — a body never runs other code than its parent in a tree-only universe. */
  readonly parent: 'tree' | 'installed';
  /** The code root of that eln (the tree checkout or the installed package). */
  readonly runtimeRoot: string;
  /** Shim dir (`eln` · `elanous` → argv) — FIRST on every body's PATH, so a tool inside the body that calls `eln` gets this one. */
  readonly binDir: string;
}

export interface ElanWorkdirBody {
  readonly id: string;
  /** This body's own worktree (unique · under the run's worktree root) — null for a body that needs none (mission). */
  readonly worktree: string | null;
  readonly scratchDir: string;
  readonly artifactsDir: string;
}

export interface ElanWorkdirContract {
  readonly workspace?: import('./capsule-isolation.js').CapsuleWorkspace;
  readonly version: 1;
  /** The lease / owner id of the run (the Elan instance · batch · mission) — bodies are named under it. */
  readonly run: string;
  readonly universe: ElanUniverse;
  readonly prodRoot: string;
  readonly stateRoot: string;
  readonly configDir: string;
  readonly logsRoot: string;
  /** Where organ dissolution memory / lessons go (Elan memory store root). */
  readonly memoryDir: string;
  readonly runDir: string;
  readonly repo: string | null;
  readonly worktreeRoot: string | null;
  readonly salvageRoot: string | null;
  readonly base: { readonly ref: string; readonly sha: string | null };
  readonly eln: ElanElnEntry;
  /** The complete env a body starts with (sanitized allowlist ⊕ contract vars) — nothing else is inherited. */
  readonly env: Readonly<Record<string, string>>;
  readonly cleanup: ElanWorkdirPolicy['cleanup'];
  /** Body dir names under `<runDir>/bodies/<id>` (policy `dirs.scratch` · `dirs.artifacts`). */
  readonly layout: { readonly scratch: string; readonly artifacts: string };
  /** Where the body's gate (pregate) runs — a world fact · null = the world names none (see `missing`). */
  readonly gate: ElanWorldGate | null;
  /** fact → where it came from (`world-guide v3 (federation)` · `minimal: working directory` · `self: …`). */
  readonly provenance: Readonly<Record<string, string>>;
  /** Facts the world did not give (typed · never guessed) — the Elan raises them as «unobservable» signals. */
  readonly missing: readonly ElanWorkdirMissing[];
  /** The universe the WORLD says it is (null = it did not say) — must equal `universe` (the parent's own, observed). */
  readonly worldUniverse: ElanUniverse | null;
  readonly body: ElanWorkdirBody | null;
}

export interface ElanWorkdirMissing { readonly fact: string; readonly why: string }

/** What the parent knows about itself — gathered once (`currentElanWorkdirFacts`) or given by a test/sim. */
export interface ElanWorkdirParentFacts {
  readonly run: string;
  readonly universe: ElanUniverse;
  readonly prodRoot: string;
  readonly stateRoot: string;
  readonly configDir: string;
  readonly stateDirSource: string;
  /** The code root of the running eln and whether it is an installed copy. */
  readonly runtimeRoot: string;
  readonly installed: boolean;
  /** The JS runtime running this process (bun). */
  readonly execPath: string;
  /** The installed launcher by absolute path, when this process IS the installed copy and it exists. */
  readonly installedEln: string | null;
  readonly repo: string | null;
  readonly base?: { readonly ref: string; readonly sha: string | null };
  /** Relative to repo (worker-fleet.yaml child-harness workspace_dir / salvage_dir). */
  readonly worktreeRoot: string | null;
  readonly salvageRoot: string | null;
  readonly parentEnv: Readonly<Record<string, string | undefined>>;
  /** An eln argv the world names (overrides the parent's own entry). */
  readonly elnArgv?: readonly string[] | null;
  readonly gate?: ElanWorldGate | null;
  readonly provenance?: Readonly<Record<string, string>>;
  readonly missing?: readonly ElanWorkdirMissing[];
  readonly worldUniverse?: ElanUniverse | null;
}

const digest = (s: string): string => createHash('sha256').update(s).digest('hex').slice(0, 12);
const norm = (p: string): string => resolve(p.trim().replace(/\/+$/u, ''));
/** Where a path really is: links followed, a part that does not exist yet kept as written · null = cannot be read (a dangling
 *  link, a loop, no permission). */
function realOf(path: string): string | null {
  const p = norm(path);
  try { return realpathSync(p); } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT' || dirname(p) === p) return null;
    try { lstatSync(p); return null; } catch (missing) { if ((missing as NodeJS.ErrnoException).code !== 'ENOENT') return null; }
    const up = realOf(dirname(p));
    return up === null ? null : join(up, basename(p));
  }
}
const readable = (p: string): boolean => { try { realpathSync(norm(p)); return true; } catch { return false; } };
/** Two spellings of one directory (HQ's ~/.elanous is a link to the real state folder) · null = cannot tell; the caller refuses. */
const sameDir = (a: string, b: string): boolean | null => {
  if (norm(a) === norm(b)) return true;
  const x = realOf(a), y = realOf(b);
  return x === null || y === null ? null : x === y;
};
const within = (p: string, root: string): boolean => {
  const rel = relative(root, p);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
};
/** Judged by where both really are: a link inside `root` that leads out of it is outside. Unreadable = not inside. */
const inside = (p: string, root: string): boolean => {
  const x = realOf(p), y = realOf(root);
  return x !== null && y !== null && within(x, y);
};
const safeId = (id: string): string => id.replace(/[^A-Za-z0-9._-]/gu, '-').slice(0, 96) || 'body';
export const elanRunDir = (stateRoot: string, run: string, policy: ElanWorkdirPolicy): string => join(norm(stateRoot), policy.dirs.runs, safeId(run));

/** Resolve the run's contract ONCE in the parent (pure). Bodies get `elanWorkdirBody(contract, id)` — never a re-derivation. */
export function resolveElanWorkdirContract(f: ElanWorkdirParentFacts, policy: ElanWorkdirPolicy): ElanWorkdirContract {
  const stateRoot = norm(f.stateRoot);
  const script = join(f.runtimeRoot, 'bin', 'elanous.mjs');
  const named = f.elnArgv && f.elnArgv.length ? [...f.elnArgv] : null;
  const base = named ?? (f.installed && f.installedEln ? [f.installedEln] : [f.execPath, script]);
  const source: 'tree' | 'installed' = named
    ? (named.some((a) => a.endsWith('/bin/elanous.mjs') && !isInstalledPackagePath(a)) ? 'tree' : 'installed')
    : (f.installed ? 'installed' : 'tree');
  const argv = policy.configDirFlag.includes(f.universe) && !base.includes('--config-dir') ? [...base, '--config-dir', norm(f.configDir)] : base;
  const binDir = join(stateRoot, policy.dirs.bin, digest(argv.join('\0')));
  const runDir = elanRunDir(stateRoot, f.run, policy);
  const env: Record<string, string> = {};
  for (const k of policy.envKeep) { const v = f.parentEnv[k]; if (typeof v === 'string') env[k] = v; }
  const parentPath = (f.parentEnv.PATH ?? '').split(delimiter).filter((p) => p && norm(p) !== norm(binDir));
  Object.assign(env, {
    PATH: [binDir, ...parentPath].join(delimiter),
    TMPDIR: join(runDir, policy.dirs.scratch),
    ELANOUS_STATE_DIR: stateRoot,
    ELANOUS_STATE_DIR_SOURCE: f.stateDirSource,
    ELANOUS_RUNTIME_ROOT: f.runtimeRoot,
    ELANOUS_ELN_BIN_DIR: binDir,
    ELANOUS_ELAN_UNIVERSE: f.universe,
    ELANOUS_ELAN_RUN: f.run,
  });
  for (const k of Object.keys(env)) if (!policy.envKeep.includes(k) && !policy.contractVars.includes(k)) delete env[k];
  const repo = f.repo && f.repo.trim() ? norm(f.repo) : null;
  return {
    version: 1, run: f.run, universe: f.universe, prodRoot: norm(f.prodRoot), stateRoot, configDir: norm(f.configDir),
    logsRoot: join(stateRoot, 'logs'), memoryDir: join(stateRoot, policy.dirs.memory), runDir,
    repo,
    worktreeRoot: repo && f.worktreeRoot ? join(repo, f.worktreeRoot) : null,
    salvageRoot: repo && f.salvageRoot ? join(repo, f.salvageRoot) : null,
    base: f.base ?? { ref: 'HEAD', sha: null },
    eln: { argv, source, parent: f.installed ? 'installed' : 'tree', runtimeRoot: f.runtimeRoot, binDir },
    env, cleanup: policy.cleanup, layout: { scratch: policy.dirs.scratch, artifacts: policy.dirs.artifacts },
    gate: f.gate ?? null, provenance: f.provenance ?? {}, missing: f.missing ?? [], worldUniverse: f.worldUniverse ?? null, body: null,
  };
}

/** The contract of one body of the run (pure): its own worktree, scratch (TMPDIR) and artifacts dir. */
export function elanWorkdirBody(run: ElanWorkdirContract, bodyId: string, opts: { worktree?: boolean } = {}): ElanWorkdirContract {
  const id = safeId(bodyId);
  const dir = join(run.runDir, 'bodies', id);
  const scratchDir = join(dir, run.layout.scratch);
  const artifactsDir = join(dir, run.layout.artifacts);
  const worktree = opts.worktree === false || !run.worktreeRoot ? null : join(run.worktreeRoot, id);
  return {
    ...run,
    env: { ...run.env, TMPDIR: scratchDir, ELANOUS_ELAN_BODY: id, ELANOUS_ELAN_ARTIFACTS: artifactsDir },
    body: { id, worktree, scratchDir, artifactsDir },
  };
}

/** argv with a leading `eln` replaced by the contract's eln (any other argv is returned as is). */
export function withContractEln(c: ElanWorkdirContract, argv: readonly string[]): string[] {
  return argv[0] === 'eln' || argv[0] === 'elanous' ? [...c.eln.argv, ...argv.slice(1)] : [...argv];
}

// ---------- validation ----------

export const ELAN_WORKDIR_REFUSALS = [
  'missing-repo', 'universe-mismatch', 'stamp-mismatch', 'eln-path-order', 'worktree-outside-root', 'worktree-shared',
  'dir-outside-universe', 'env-not-allowlisted', 'no-body', 'bad-shape',
] as const;
export type ElanWorkdirRefusalCode = (typeof ELAN_WORKDIR_REFUSALS)[number];
export interface ElanWorkdirRefusal { readonly code: ElanWorkdirRefusalCode; readonly detail: string }
export type ElanWorkdirVerdict = { readonly ok: true } | { readonly ok: false; readonly reasons: readonly ElanWorkdirRefusal[] };

export interface ElanWorkdirValidateOptions {
  /** run = the parent's run-level contract · body = one body about to spawn · mission = a body without a worktree ·
   *  plain = an Elan body that works in its own contract dir (an envelope body: no repo, no worktree — ELAN-BODY-NO-GIT-WORKDIR). */
  readonly scope: 'run' | 'plain-run' | 'body' | 'mission' | 'plain';
  readonly policy: ElanWorkdirPolicy;
  /** Worktrees of OTHER live bodies (this driver's and any the caller knows). */
  readonly liveWorktrees?: readonly string[];
  /** A path that already exists on disk (a body worktree must be new). */
  readonly exists?: (path: string) => boolean;
  /** Env names a spawn site adds on top (none by default — the YAML's contract_vars cover the known ones). */
  readonly extraEnv?: readonly string[];
}

/** Check a contract before a spawn (reads links on disk, changes nothing) — every broken rule is a typed reason; a refused spawn starts nothing. */
export function validateElanWorkdirContract(c: unknown, o: ElanWorkdirValidateOptions): ElanWorkdirVerdict {
  const reasons: ElanWorkdirRefusal[] = [];
  const no = (code: ElanWorkdirRefusalCode, detail: string): void => { reasons.push({ code, detail }); };
  if (!isContract(c)) return { ok: false, reasons: [{ code: 'bad-shape', detail: 'not an Elan workdir contract (version 1)' }] };
  if (c.workspace && (!['L0', 'L1', 'L2a', 'L2b', 'L3'].includes(c.workspace.level) || !c.workspace.tag)) no('bad-shape', 'invalid workspace isolation decision');
  if (c.workspace && ['L0', 'L1'].includes(c.workspace.level) && c.body?.worktree) no('bad-shape', 'read-only workspace cannot own a writable worktree');
  const prodState = sameDir(c.stateRoot, c.prodRoot);
  // A test or sim state root may not exist before its first run. The operating root always does.
  if (c.universe === 'prod' && !readable(c.stateRoot)) no('universe-mismatch', `universe prod but state root ${c.stateRoot} cannot be read`);
  else if (c.universe === 'prod' && prodState !== true) no('universe-mismatch', `universe prod but state root ${c.stateRoot} is not the operating root ${c.prodRoot}`);
  if (c.universe !== 'prod' && prodState !== false) no('universe-mismatch', prodState ? `universe ${c.universe} but state root is the operating root ${c.prodRoot}`
    : `universe ${c.universe} but state root ${c.stateRoot} cannot be read, so it may be the operating root ${c.prodRoot}`);
  if (c.worldUniverse && c.worldUniverse !== c.universe) no('universe-mismatch', `the world says universe ${c.worldUniverse} but this parent runs in ${c.universe}`);
  // a tree parent in a test/sim/replay universe hands its bodies its own tree eln — never the installed one (12-03 gcp4 leak).
  // An installed parent run with --config-dir (a script mission) keeps its own installed eln: same code as the parent, no leak.
  if (o.policy.treeOnly.includes(c.universe) && c.eln.source === 'installed' && c.eln.parent === 'tree') no('universe-mismatch', `a ${c.universe}-universe body of a tree parent must run the parent's tree eln — got the installed eln (${c.eln.argv[0]})`);
  if (c.env.ELANOUS_STATE_DIR !== c.stateRoot) no('stamp-mismatch', `env ELANOUS_STATE_DIR=${c.env.ELANOUS_STATE_DIR ?? '(unset)'} ≠ state root ${c.stateRoot}`);
  if (o.policy.configDirFlag.includes(c.universe)) {
    const i = c.eln.argv.indexOf('--config-dir');
    if (i < 0 || c.eln.argv[i + 1] !== c.configDir) no('universe-mismatch', `a ${c.universe}-universe eln argv must carry --config-dir ${c.configDir}`);
  }
  const first = (c.env.PATH ?? '').split(delimiter)[0] ?? '';
  if (sameDir(first || '/', c.eln.binDir) !== true) no('eln-path-order', `PATH starts with ${first || '(empty)'} — the contract's eln dir ${c.eln.binDir} must be first`);
  for (const [what, p] of [['run dir', c.runDir], ['memory dir', c.memoryDir], ['eln dir', c.eln.binDir], ['logs root', c.logsRoot],
    ...(c.body ? [['scratch dir', c.body.scratchDir], ['artifacts dir', c.body.artifactsDir]] : [])] as const) {
    if (!inside(p, c.stateRoot)) no('dir-outside-universe', `${what} ${p} is outside the universe's state root ${c.stateRoot}`);
  }
  // plain-run = the run level of a document · data · media Elan (elanRunScope): its bodies never check out a worktree
  if (o.scope === 'run' || o.scope === 'body') {
    if (!c.repo || !isAbsolute(c.repo)) no('missing-repo', 'a body with a worktree needs the absolute source repo (world location `repo` / params.repo)');
  }
  if (o.scope === 'body' || o.scope === 'mission' || o.scope === 'plain') {
    if (!c.body) no('no-body', 'a spawn needs a body contract (elanWorkdirBody) — got the run-level one');
    else if (c.env.TMPDIR !== c.body.scratchDir) no('dir-outside-universe', `TMPDIR ${c.env.TMPDIR ?? '(unset)'} is not the body's scratch dir ${c.body.scratchDir}`);
  }
  if (o.scope === 'plain' && c.body?.worktree) no('worktree-outside-root', `a plain body works in its own dir — it names a worktree ${c.body.worktree}`);
  if (o.scope === 'body' && c.body && c.repo) {
    const wt = c.body.worktree;
    if (!wt || !c.worktreeRoot) no('worktree-outside-root', 'the body has no worktree under a declared worktree root');
    else {
      if (!inside(c.worktreeRoot, c.repo)) no('worktree-outside-root', `worktree root ${c.worktreeRoot} is outside the repo ${c.repo}`);
      if (!inside(wt, c.worktreeRoot) || sameDir(wt, c.worktreeRoot) !== false) no('worktree-outside-root', `worktree ${wt} is not a dir under the root ${c.worktreeRoot}`);
      if ((o.liveWorktrees ?? []).some((p) => sameDir(p, wt) !== false)) no('worktree-shared', `worktree ${wt} belongs to another live body`);
      else if (o.exists?.(wt)) no('worktree-shared', `worktree ${wt} already exists — a body never reuses another body's worktree`);
    }
  }
  const allowed = new Set([...o.policy.envKeep, ...o.policy.contractVars, ...(o.extraEnv ?? [])]);
  const extra = Object.keys(c.env).filter((k) => !allowed.has(k));
  if (extra.length) no('env-not-allowlisted', `env names outside the allowlist: ${extra.sort().join(', ')}`);
  return reasons.length ? { ok: false, reasons } : { ok: true };
}

function isContract(c: unknown): c is ElanWorkdirContract {
  if (!c || typeof c !== 'object') return false;
  const x = c as Partial<ElanWorkdirContract>;
  return x.version === 1 && typeof x.run === 'string' && (ELAN_UNIVERSES as readonly string[]).includes(String(x.universe))
    && typeof x.stateRoot === 'string' && typeof x.prodRoot === 'string' && typeof x.configDir === 'string'
    && typeof x.runDir === 'string' && typeof x.memoryDir === 'string' && typeof x.logsRoot === 'string'
    && !!x.eln && Array.isArray(x.eln.argv) && typeof x.eln.binDir === 'string' && !!x.env && typeof x.env === 'object' && !!x.cleanup && !!x.layout;
}

/** One line for a refusal (the organ row · the batch envelope · stderr). */
export const elanWorkdirRefusalLine = (v: ElanWorkdirVerdict): string =>
  (v.ok ? 'workdir contract ok' : `workdir contract refused: ${v.reasons.map((r) => `${r.code} — ${r.detail}`).join(' · ')}`);

// ---------- materialize · cleanup ----------

const shQuote = (s: string): string => `'${s.replace(/'/gu, `'\\''`)}'`;
/** The shim a body's `eln` resolves to (first on PATH). */
export const elanElnShim = (argv: readonly string[]): string => `#!/bin/sh\n# ELAN-WORKDIR-CONTRACT — this body's eln is its parent's\nexec ${argv.map(shQuote).join(' ')} "$@"\n`;

/** Make the dirs and the eln shim the contract names (idempotent). The worktree itself is the driver's `git worktree add`. */
export function materializeElanWorkdir(c: ElanWorkdirContract): void {
  mkdirSync(c.eln.binDir, { recursive: true });
  const shim = elanElnShim(c.eln.argv);
  for (const name of ['eln', 'elanous']) {
    const p = join(c.eln.binDir, name);
    let same = false;
    try { same = readFileSync(p, 'utf8') === shim; } catch { /* new */ }
    if (!same) { writeFileSync(p, shim); chmodSync(p, 0o755); }
  }
  mkdirSync(c.memoryDir, { recursive: true });
  if (c.body) { mkdirSync(c.body.scratchDir, { recursive: true }); mkdirSync(c.body.artifactsDir, { recursive: true }); }
}

/** What happens to a body's worktree at its end: done → remove · failed by itself → keep for autopsy (policy) · stopped → remove. */
export function elanWorkdirCleanupVerdict(c: Pick<ElanWorkdirContract, 'cleanup'>, end: 'done' | 'failed' | 'stopped'): 'remove' | 'keep' {
  if (end === 'failed') return c.cleanup.onFailed;
  return 'remove';
}

export interface ElanAutopsyMarker { readonly worktree: string; readonly repo: string; readonly keptAt: string; readonly reason: string; readonly maxAgeH: number }
export const ELAN_AUTOPSY_MARKER = 'autopsy.json';

export function writeElanAutopsyMarker(salvageDir: string, m: ElanAutopsyMarker): string {
  mkdirSync(salvageDir, { recursive: true });
  const p = join(salvageDir, ELAN_AUTOPSY_MARKER);
  writeFileSync(p, `${JSON.stringify(m, null, 2)}\n`);
  return p;
}

/** Expired autopsy markers under a salvage root (pure over the read markers). */
export function expiredElanAutopsies(markers: readonly ElanAutopsyMarker[], nowMs: number): ElanAutopsyMarker[] {
  return markers.filter((m) => { const t = Date.parse(m.keptAt); return Number.isFinite(t) && nowMs - t >= m.maxAgeH * 3_600_000; }); // not-policy: hours → ms
}

/** Remove autopsy worktrees past their age (the salvage stays · the marker becomes autopsy-swept.json). Returns removed paths. */
export function sweepElanAutopsy(salvageRoot: string | null, nowMs: number, removeWorktree: (repo: string, worktree: string) => void): string[] {
  if (!salvageRoot || !existsSync(salvageRoot)) return [];
  const found: { dir: string; m: ElanAutopsyMarker }[] = [];
  for (const d of readdirSync(salvageRoot)) {
    const p = join(salvageRoot, d, ELAN_AUTOPSY_MARKER);
    if (!existsSync(p)) continue;
    try { found.push({ dir: join(salvageRoot, d), m: JSON.parse(readFileSync(p, 'utf8')) as ElanAutopsyMarker }); } catch { /* unreadable marker stays */ }
  }
  const removed: string[] = [];
  const due = expiredElanAutopsies(found.map(x => x.m), nowMs);
  // Legacy marker adapter: the same sweeper owns expiry; the already-saved artifacts remain outside the tree.
  const port: WorkspaceGcPort = {
    exclusive: fn => fn(), rows: () => due.map(m => ({ path: m.worktree, kind: 'autopsy', state: 'harvested',
      changedAt: Date.parse(m.keptAt), ownerAlive: false, bytes: 0, upperBytes: 0, mounts: [] } as WorkspaceRow)),
    folders: () => [], freeBytes: () => Infinity, put: () => {}, salvage: () => {}, unmount: () => {},
    refusal: () => {}, prescription: () => {}, observe: () => {}, remove: row => {
      const at = found.find(x => x.m.worktree === row.path)!;
      if (existsSync(row.path)) removeWorktree(at.m.repo, row.path);
      renameSync(join(at.dir, ELAN_AUTOPSY_MARKER), join(at.dir, 'autopsy-swept.json'));
      removed.push(row.path);
    },
  };
  sweepWorkspaceGc(port, { yellow: 0, red: 0, grace: Infinity, ttl: Infinity, quota: 0, evictionOrder: [] }, nowMs);
  return removed;
}

// ---------- the parent's own facts (impure · read once) ----------

export interface CurrentElanWorkdirInput {
  readonly run: string;
  readonly repo: string | null;
  readonly base?: { readonly ref: string; readonly sha: string | null };
  readonly worktreeRoot?: string | null;
  readonly salvageRoot?: string | null;
  /** A sim / replay world names its universe; otherwise the process's resolved one (prod | test). */
  readonly universe?: ElanUniverse;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

/** Gather this process's facts — the universe from src/instance (never from PATH/HOME), the eln = this code's own entry. */
export function currentElanWorkdirFacts(input: CurrentElanWorkdirInput): ElanWorkdirParentFacts {
  const { effectiveInstanceRoot, prodInstanceRoot } = require('../instance/resolve.js') as typeof import('../instance/resolve.js');
  const { resolveCurrentInstance } = require('../instance/current.js') as typeof import('../instance/current.js');
  const { stateDirSourceForChild } = require('../instance/state-dir-source.js') as typeof import('../instance/state-dir-source.js');
  const { installedCopyRoot } = require('../instance/leader.js') as typeof import('../instance/leader.js');
  const { installedBin } = require('../instance/cli-bin.js') as typeof import('../instance/cli-bin.js');
  const env = input.env ?? process.env;
  const stateRoot = effectiveInstanceRoot();
  const kind = resolveCurrentInstance().kind;
  const runtimeRoot = resolve(import.meta.dir, '../..');
  const installed = installedCopyRoot(join(runtimeRoot, 'bin', 'elanous.mjs')) !== null;
  const launcher = installed ? installedBin('eln', env as NodeJS.ProcessEnv) : null;
  return {
    run: input.run,
    universe: input.universe ?? (env.ELANOUS_SIM_UNIVERSE === '1' ? 'sim' : kind === 'prod' ? 'prod' : 'test'),
    prodRoot: prodInstanceRoot(), stateRoot, configDir: stateRoot,
    stateDirSource: stateDirSourceForChild(stateRoot, env as NodeJS.ProcessEnv),
    runtimeRoot, installed, execPath: process.execPath,
    installedEln: launcher && isAbsolute(launcher) ? launcher : null,
    repo: input.repo, ...(input.base ? { base: input.base } : {}),
    worktreeRoot: input.worktreeRoot ?? null, salvageRoot: input.salvageRoot ?? null,
    parentEnv: env,
    // no world here: every fact is the caller's or this process's own (a fleet batch · a bare fleet spawn · a mission)
    provenance: { universe: 'self: src/instance', eln: `self: the parent's own entry (${installed ? 'installed' : 'tree'})`,
      ...(input.repo ? { repo: 'caller' } : {}), ...(input.worktreeRoot ? { worktreeRoot: 'caller: worker-fleet.yaml' } : {}) },
  };
}

/** The parent's facts read through its receptor — the WORLD's workdir facts (world guide · or the minimal world's defaults, each
 *  with its source) over what the parent observes of itself (its universe · its own eln entry · its env). A fact the world does
 *  not give stays unset and is listed in `missing` (never guessed — 대표 12-03 21:3x «힌트를 많이 주면 적응형이 떨어진다»). Pure. */
export function elanWorkdirFactsFromWorld(world: ElanWorldWorkdir | undefined, self: ElanWorkdirParentFacts): ElanWorkdirParentFacts {
  const missing: ElanWorkdirMissing[] = [];
  const provenance: Record<string, string> = {
    universe: `self: ${self.universe} (src/instance)`, stateRoot: 'self: src/instance', env: 'self: sanitized allowlist',
  };
  const fact = <T>(name: string, f: { value: T; source: string } | null | undefined, why: string): T | null => {
    if (f) { provenance[name] = f.source; return f.value; }
    missing.push({ fact: name, why }); return null;
  };
  const repo = fact('repo', world?.repo, 'the world names no source repo (location `repo`)');
  const worktreeRoot = fact('worktreeRoot', world?.worktreeRoot, 'the world names no body worktree root');
  const salvageRoot = fact('salvageRoot', world?.salvageRoot, 'the world names no salvage root');
  const gate = fact('gate', world?.gate, 'the world names no gate (pregate tool · hosts) — bodies gate locally or not at all');
  const elnArgv = world?.eln ? (provenance.eln = world.eln.source, world.eln.value) : null;
  if (!elnArgv) provenance.eln = `self: the parent's own entry (${self.installed ? 'installed' : 'tree'})`;
  if (world?.universe) provenance.worldUniverse = world.universe.source;
  return {
    ...self, repo, worktreeRoot, salvageRoot, gate, elnArgv, provenance, missing,
    worldUniverse: world?.universe ? world.universe.value : null,
  };
}

/** Resolve this process's run contract (facts ⊕ the YAML) — the one call a parent makes. */
export function resolveCurrentElanWorkdir(input: CurrentElanWorkdirInput, policy = loadElanWorkdirPolicy()): ElanWorkdirContract {
  return resolveElanWorkdirContract(currentElanWorkdirFacts(input), policy);
}

/** A task Elan's run contract: the world's workdir facts (receptor) over this process's self facts. */
export function resolveElanWorkdirFromWorld(run: string, world: ElanWorldWorkdir | undefined, policy = loadElanWorkdirPolicy()): ElanWorkdirContract {
  return resolveElanWorkdirContract(elanWorkdirFactsFromWorld(world, currentElanWorkdirFacts({ run, repo: null })), policy);
}
