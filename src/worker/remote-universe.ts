// Remote overflow startup receipts correlate the parent envelope with worker startup, host mirror availability, and exit.
// The captured stamp and remote-universe policy select the checkout and per-run state.
// A mismatched cache is fetched and rebuilt, startup failures exit before execution, and SSH loss permits reassignment.
import { createHash } from 'node:crypto';
import { execFile, execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { CODEX_OWNER_MIRROR_RELATIVE_PATH } from '../oauth/codex-owner-mirror.js';
import policyDoc from '../../graphs/policies/remote-universe.yaml';
import { resolveHostRef, type HostLayout } from './host-layout.js';

export type UniverseKind = 'prod' | 'test' | 'sim';

/** What the envelope carries — small, no patch body (the body travels once, on the launcher's stdin). */
export interface UniverseStamp {
  readonly kind: UniverseKind;
  /** The parent's tree HEAD (or the installed build's commit). */
  readonly headSha: string;
  /** The commit the worker checks out — HEAD when it is on a remote ref, else its merge-base with the remote main. */
  readonly baseSha: string;
  /** sha256 of the diff base → parent working tree (unpushed commits ⊕ tracked edits ⊕ untracked files) · null = clean. */
  readonly patchHash: string | null;
  readonly patchBytes: number;
  /** Short hash of `<parent host>:<parent instance root>` — which parent universe this child belongs to. */
  readonly configDirId: string;
  /** Prefix of the isolated per-run state root on the worker (`<state_root_dir>/<name>-<run tag>`). */
  readonly stateRootName: string;
}

export interface UniverseCapture { readonly stamp: UniverseStamp; readonly patch: Buffer | null }

export interface RemoteUniversePolicy {
  readonly repoUrl: string;
  readonly repoDir: string;
  readonly cacheDir: string;
  readonly stateRootDir: string;
  readonly cacheMaxEntries: number;
  readonly cacheMaxMb: number;
  readonly patchMaxMb: number;
  readonly fetchTimeoutS: number;
  readonly installTimeoutS: number;
  readonly pushTypecheckTimeoutS: number;
  readonly staleStateMin: number;
  readonly captureCacheS: number;
  readonly meshProbeTimeoutS: number;
  readonly ledgerMaxLines: number;
  /** CHILD-HARNESS-BATCH-REMOTE-SPAWN-6 — a placed worker batch's receipt over ssh: inline limit · artifact cap · sweep · summary tail. */
  readonly batchResult: { readonly inlineMaxMb: number; readonly artifactMaxMb: number; readonly artifactKeepH: number; readonly summaryTailChars: number; readonly artifactDir: string };
  readonly exit: { readonly fetchFailed: number; readonly patchHashMismatch: number; readonly patchApplyFailed: number; readonly prodRootRefused: number; readonly credentialMirrorFailed: number };
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown, at: string): string => { if (typeof v !== 'string' || !v.trim()) throw new Error(`remote-universe.yaml: ${at} must be a non-empty string`); return v.trim(); };
const pos = (v: unknown, at: string): number => { if (typeof v !== 'number' || !(v > 0)) throw new Error(`remote-universe.yaml: ${at} must be a positive number`); return v; };

/** `layout` = the host layout `{host: kind}` paths resolve through (graphs/policies/elan-workdir.yaml · HOST-LAYOUT-YAML). */
export function parseRemoteUniversePolicy(doc: unknown, layout?: HostLayout): RemoteUniversePolicy {
  if (!isObj(doc)) throw new Error('remote-universe.yaml: not a mapping');
  const cache = isObj(doc.cache) ? doc.cache : {};
  const patch = isObj(doc.patch) ? doc.patch : {};
  const t = isObj(doc.timeouts) ? doc.timeouts : {};
  const x = isObj(doc.exit_codes) ? doc.exit_codes : {};
  const br = isObj(doc.batch_result) ? doc.batch_result : {};
  return {
    repoUrl: str(doc.repo_url, 'repo_url'), repoDir: resolveHostRef(doc.repo_dir, 'remote-universe.yaml: repo_dir', layout), cacheDir: resolveHostRef(doc.cache_dir, 'remote-universe.yaml: cache_dir', layout),
    stateRootDir: resolveHostRef(doc.state_root_dir, 'remote-universe.yaml: state_root_dir', layout),
    cacheMaxEntries: pos(cache.max_entries, 'cache.max_entries'), cacheMaxMb: pos(cache.max_mb, 'cache.max_mb'),
    patchMaxMb: pos(patch.max_mb, 'patch.max_mb'),
    fetchTimeoutS: pos(t.fetch_s, 'timeouts.fetch_s'), installTimeoutS: pos(t.install_s, 'timeouts.install_s'), pushTypecheckTimeoutS: pos(t.push_typecheck_s, 'timeouts.push_typecheck_s'),
    staleStateMin: pos(doc.stale_state_min, 'stale_state_min'), captureCacheS: pos(doc.capture_cache_s, 'capture_cache_s'),
    meshProbeTimeoutS: pos(isObj(doc.mesh) ? doc.mesh.probe_timeout_s : undefined, 'mesh.probe_timeout_s'),
    ledgerMaxLines: pos(doc.ledger_max_lines, 'ledger_max_lines'),
    batchResult: {
      inlineMaxMb: pos(br.inline_max_mb, 'batch_result.inline_max_mb'), artifactMaxMb: pos(br.artifact_max_mb, 'batch_result.artifact_max_mb'),
      artifactKeepH: pos(br.artifact_keep_h, 'batch_result.artifact_keep_h'), summaryTailChars: pos(br.summary_tail_chars, 'batch_result.summary_tail_chars'),
      artifactDir: ((d) => { if (!/^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(d)) throw new Error('remote-universe.yaml: batch_result.artifact_dir must be one plain directory name'); return d; })(str(br.artifact_dir, 'batch_result.artifact_dir')),
    },
    exit: {
      fetchFailed: pos(x.fetch_failed, 'exit_codes.fetch_failed'), patchHashMismatch: pos(x.patch_hash_mismatch, 'exit_codes.patch_hash_mismatch'),
      patchApplyFailed: pos(x.patch_apply_failed, 'exit_codes.patch_apply_failed'), prodRootRefused: pos(x.prod_root_refused, 'exit_codes.prod_root_refused'), credentialMirrorFailed: pos(x.credential_mirror_failed, 'exit_codes.credential_mirror_failed'),
    },
  };
}

let cachedPolicy: RemoteUniversePolicy | null = null;
export function loadRemoteUniversePolicy(): RemoteUniversePolicy {
  cachedPolicy ??= parseRemoteUniversePolicy(policyDoc);
  return cachedPolicy;
}

// ---------- the parent side: which universe am I, and what tree ----------

/** Pure: sim when a sim marker is set · test when the instance root is not the operational root · else prod. */
export function universeKindOf(input: { readonly root: string; readonly prodRoot: string; readonly env: Readonly<Record<string, string | undefined>> }): UniverseKind {
  const e = input.env;
  if (e.ELANOUS_SIM_UNIVERSE === '1' || Boolean(e.ELANOUS_UX_SIM_RUN_ID?.trim()) || e.ELANOUS_REMOTE_UNIVERSE === 'sim') return 'sim';
  if (e.ELANOUS_REMOTE_UNIVERSE === 'test') return 'test';
  return resolve(input.root) === resolve(input.prodRoot) ? 'prod' : 'test';
}

export const sha256 = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex');

export type GitRun = (args: readonly string[]) => { readonly code: number; readonly stdout: Buffer };

export interface CaptureDeps {
  readonly treeRoot: string;
  readonly root: string;
  readonly prodRoot: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly host: string;
  /** null = the tree is not a git checkout (an installed package) — then `buildSha` names the commit, no patch. */
  readonly git: GitRun | null;
  readonly buildSha: () => string;
  readonly policy: RemoteUniversePolicy;
}

/** Capture the parent's universe. A test/sim tree that is a checkout carries base commit ⊕ one binary patch; an installed
 *  package carries its build commit. Refusals (patch too big · no commit) come back as `{ error }` — one line for the child. */
export function captureUniverse(d: CaptureDeps): UniverseCapture | { readonly error: string } {
  const kind = universeKindOf({ root: d.root, prodRoot: d.prodRoot, env: d.env });
  const configDirId = sha256(`${d.host}:${resolve(d.root)}`).slice(0, 12);
  const stateRootName = `rtu-${kind}-${configDirId}`;
  const text = (args: readonly string[]): string | null => {
    const r = d.git!(args);
    return r.code === 0 ? r.stdout.toString('utf8').trim() : null;
  };
  if (!d.git) {
    const sha = d.buildSha().trim();
    if (!/^[0-9a-f]{7,40}$/.test(sha)) return { error: `remote-universe: the ${kind} parent has no tree commit (not a checkout · no build sha)` };
    return { stamp: { kind, headSha: sha, baseSha: sha, patchHash: null, patchBytes: 0, configDirId, stateRootName }, patch: null };
  }
  const head = text(['rev-parse', 'HEAD']);
  if (!head) return { error: 'remote-universe: git rev-parse HEAD failed in the parent tree' };
  // base: HEAD when a remote ref contains it (fetchable by sha) · else its merge-base with a remote main.
  let base = head;
  if (!text(['branch', '-r', '--contains', head])) {
    const mains = (text(['for-each-ref', '--format=%(refname:short)', 'refs/remotes/*/main']) ?? '').split('\n').filter(Boolean);
    const mb = mains.map((m) => text(['merge-base', head, m])).find((s): s is string => !!s);
    if (!mb) return { error: `remote-universe: HEAD ${head.slice(0, 12)} is on no remote ref and shares no merge-base with a remote main` };
    base = mb;
  }
  const parts: Buffer[] = [];
  const tracked = d.git(['diff', '--binary', '--no-color', '--no-ext-diff', base]);
  if (tracked.code !== 0) return { error: `remote-universe: git diff ${base.slice(0, 12)} failed in the parent tree` };
  if (tracked.stdout.length) parts.push(tracked.stdout);
  const untracked = d.git(['ls-files', '--others', '--exclude-standard', '-z']);
  for (const f of untracked.code === 0 ? untracked.stdout.toString('utf8').split('\0').filter(Boolean) : []) {
    // exit 1 = «differs» for --no-index (the normal case for a new file)
    const one = d.git(['diff', '--binary', '--no-color', '--no-ext-diff', '--no-index', '--', '/dev/null', f]);
    if (one.code <= 1 && one.stdout.length) parts.push(one.stdout);
  }
  const patch = parts.length ? Buffer.concat(parts) : null;
  if (patch && patch.length > d.policy.patchMaxMb * 1024 * 1024)
    return { error: `remote-universe: the parent's diff is ${(patch.length / 1048576).toFixed(1)} MB — over patch.max_mb ${d.policy.patchMaxMb}` };
  return { stamp: { kind, headSha: head, baseSha: base, patchHash: patch ? sha256(patch) : null, patchBytes: patch?.length ?? 0, configDirId, stateRootName }, patch };
}

/** The live capture: this process's tree (the source checkout it runs from) and instance root. */
export async function captureLiveUniverse(): Promise<UniverseCapture | { readonly error: string }> {
  return captureCurrentUniverse();
}

export function captureCurrentUniverse(root?: string): UniverseCapture | { readonly error: string } {
  const { effectiveInstanceRoot, prodInstanceRoot } = require('../instance/resolve.js') as typeof import('../instance/resolve.js');
  const { cliBuildIdentity } = require('../version/build-stamp.js') as typeof import('../version/build-stamp.js');
  const treeRoot = resolve(import.meta.dir, '../..');
  const git: GitRun | null = existsSync(join(treeRoot, '.git')) ? (args) => {
    try { return { code: 0, stdout: execFileSync('git', [...args], { cwd: treeRoot, maxBuffer: 256 << 20, stdio: ['ignore', 'pipe', 'ignore'] }) }; }
    catch (e) {
      const x = e as { status?: number; stdout?: Buffer };
      return { code: typeof x.status === 'number' ? x.status : 128, stdout: Buffer.isBuffer(x.stdout) ? x.stdout : Buffer.alloc(0) };
    }
  } : null;
  return captureUniverse({
    treeRoot, root: root ?? effectiveInstanceRoot(), prodRoot: prodInstanceRoot(), env: process.env, host: hostname(), git,
    buildSha: () => { try { return cliBuildIdentity().sha; } catch { return ''; } },
    policy: loadRemoteUniversePolicy(),
  });
}

// ---------- the worker mesh (host fallback when the census names no remote host) ----------

/** Pure: the concrete `Host` aliases of an ssh config — no patterns (`*` `?` `!`), no dotted names (a domain such as a git
 *  forge), in file order, once. */
export function sshConfigAliases(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split('\n')) {
    const m = /^\s*Host\s+(.+?)\s*$/i.exec(line);
    if (!m) continue;
    for (const a of m[1]!.split(/\s+/)) if (a && !/[*?!.]/.test(a) && !out.includes(a)) out.push(a);
  }
  return out;
}

/** The live mesh: aliases from ~/.ssh/config that answer a BatchMode probe within mesh.probe_timeout_s and carry the fleet
 *  checkout (repo_dir/.git). Probes run in parallel; an alias that does not answer is simply not a host. */
export async function liveMeshHosts(policy: RemoteUniversePolicy): Promise<string[]> {
  let text = '';
  try { text = readFileSync(join(homedir(), '.ssh', 'config'), 'utf8'); } catch { return []; }
  const probe = (host: string): Promise<boolean> => new Promise((done) => {
    execFile('ssh', ['-o', 'BatchMode=yes', '-o', `ConnectTimeout=${policy.meshProbeTimeoutS}`, host, `test -e ${homePath(policy.repoDir)}/.git`],
      { timeout: policy.meshProbeTimeoutS * 2000 }, (err) => done(!err));
  });
  const aliases = sshConfigAliases(text);
  const ok = await Promise.all(aliases.map(probe));
  return aliases.filter((_, i) => ok[i]);
}

/** The ssh command a remote child's launcher runs under — a login shell (the worker's PATH has bun) reading stdin. */
export const REMOTE_UNIVERSE_COMMAND = 'bash -l -s';

// ---------- the worker side: one launcher script (stdin of `ssh <host> bash -l -s`) ----------

const shq = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;
/** `~/x` → `"$HOME"/'x'` (expanded on the worker) · anything else single-quoted. */
export const homePath = (p: string): string => p === '~' ? '"$HOME"' : p.startsWith('~/') ? `"$HOME"/${shq(p.slice(2))}` : shq(p);
const safeTag = (s: string): string => s.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 64);

/** Pure: the cached tree key for a stamp — the base commit, plus the patch hash when there is one. */
export const universeTreeKey = (s: UniverseStamp): string => s.patchHash ? `${s.baseSha}-${s.patchHash.slice(0, 16)}` : s.baseSha;

/** Pure: the child argv with `eln` / `elanous` swapped for the cached tree's own entry and its isolated config dir. */
export function treeArgv(argv: readonly string[]): string[] {
  const [first, ...rest] = argv;
  if (first === 'eln' || first === 'elanous') return ['bun', '$TREE/bin/elanous.mjs', '--config-dir', '$STATE', ...rest];
  return [...argv];
}

export interface LauncherInput {
  readonly stamp: UniverseStamp;
  readonly patch: Buffer | null;
  /** The child argv as the prod path would run it (`eln agent --json <goal>` or a command shard's argv). */
  readonly argv: readonly string[];
  /** agent children get the universe's config materialized (`config sync-test`) · command children run as is. */
  readonly child: 'agent' | 'command';
  /** Unique per launch (task id ⊕ a nonce) — names this run's state root. */
  readonly runTag: string;
  readonly policy: RemoteUniversePolicy;
}

/**
 * A universe state root holds the shared worktree-deps store, which src/git-fs/worktree.ts makes read-only (files 0444 · dirs
 * without w). A bare `rm -rf` then fails on every file — silently, under 2>/dev/null — so neither the EXIT trap nor the stale
 * sweep ever removed a state root (12-11 host maint: minim5 9 GB · aws2 25 GB of rtu-* roots days past stale_state_min). Give the
 * owner write back first, then remove.
 */
export const UNIVERSE_DROP_STATE_FN = 'drop_state() { chmod -R u+w "$1" 2>/dev/null; rm -rf "$1"; }';

/** Pure: the bash script a remote child runs on the worker. Materialize the tree (lock per key · fetch when the commit is
 *  missing · patch hash checked · deps linked or installed) → run in a fresh state root (removed on exit) → LRU the cache. */
export function remoteUniverseScript(i: LauncherInput): string {
  const s = i.stamp, p = i.policy;
  if (!['prod', 'test', 'sim'].includes(s.kind)
    || !/^[0-9a-f]{7,40}$/.test(s.baseSha) || !/^[0-9a-f]{7,40}$/.test(s.headSha)
    || (s.patchHash !== null && !/^[0-9a-f]{64}$/.test(s.patchHash))
    || !/^[a-zA-Z0-9_-]+$/.test(s.configDirId) || !/^[a-zA-Z0-9_-]+$/.test(s.stateRootName)) {
    throw new Error('remote-universe: invalid launcher envelope');
  }
  const key = universeTreeKey(s);
  const runDir = `${s.stateRootName}-${safeTag(i.runTag)}`;
  const repoRel = p.cacheDir.startsWith(`${p.repoDir}/`) ? p.cacheDir.slice(p.repoDir.length + 1) : null;
  const run = treeArgv(i.argv).map((a) => a === '$TREE/bin/elanous.mjs' ? '"$TREE/bin/elanous.mjs"' : a === '$STATE' ? '"$STATE"' : shq(a)).join(' ');
  const L: string[] = [
    'set -u',
    'umask 077',
    `REPO=${homePath(p.repoDir)}; CACHE=${homePath(p.cacheDir)}; STATES=${homePath(p.stateRootDir)}`,
    `KEY=${shq(key)}; BASE=${shq(s.baseSha)}; HEAD_SHA=${shq(s.headSha)}; PHASH=${shq(s.patchHash ?? '')}`,
    'TREE="$CACHE/$KEY"; STATE="$STATES/"' + shq(runDir),
    `say() { printf 'remote-universe: %s\\n' "$*" >&2; }`,
    'drop_tree() { rm -rf "$TREE"; git -C "$REPO" worktree prune >/dev/null 2>&1; }',
    'mkdir -p "$CACHE" || { say "cache-write-failed"; exit 1; }',
    'mkdir -p "$STATES" || { say "state-write-failed"; exit 1; }',
    // the fleet checkout may itself be a linked worktree (.git is a file) — the exclude lives in the common git dir
    ...(repoRel ? [
      'GCD=$(git -C "$REPO" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)',
      `if [ -n "$GCD" ] && ! grep -qxF ${shq(`/${repoRel}/`)} "$GCD/info/exclude" 2>/dev/null; then mkdir -p "$GCD/info"; echo ${shq(`/${repoRel}/`)} >> "$GCD/info/exclude"; fi`,
    ] : []),
    // Python provides BSD flock on workers without the util-linux command.
    `lock() { if command -v flock >/dev/null; then flock "$@"; else python3 -c 'import fcntl,sys; fcntl.flock(int(sys.argv[-1]), {"-x":fcntl.LOCK_EX,"-n":fcntl.LOCK_EX | fcntl.LOCK_NB}[sys.argv[1]])' "$@"; fi; }`,
    'exec 9>"$CACHE/.$KEY.lock"',
    'lock -x 9 || { say "cache-lock-failed"; exit 1; }',
    'MISMATCH=no',
    'if [ -f "$TREE/.universe-ready" ]; then',
    '  EXPECTED=$(git -C "$REPO" rev-parse --verify "$BASE^{commit}" 2>/dev/null)',
    '  ACTUAL=$(git -C "$TREE" rev-parse --verify HEAD 2>/dev/null)',
    '  if [ -z "$EXPECTED" ] || [ "$ACTUAL" != "$EXPECTED" ] || { [ -z "$PHASH" ] && ! git -C "$TREE" diff --quiet HEAD --; }; then say "cache-mismatch want=$BASE got=$ACTUAL"; MISMATCH=yes; fi',
    'fi',
    'if [ "$MISMATCH" = yes ] || [ ! -f "$TREE/.universe-ready" ]; then',
    '  drop_tree',
    '  if [ "$MISMATCH" = no ] && git -C "$REPO" cat-file -e "$BASE^{commit}" 2>/dev/null; then say "commit-present $BASE"; else',
    '    if [ "$MISMATCH" = yes ]; then say "cache-fetch $BASE"; else say "fetch $BASE"; fi',
    `    timeout ${p.fetchTimeoutS} git -C "$REPO" fetch --quiet --no-tags ${shq(p.repoUrl)} "$BASE" >/dev/null 2>&1 || { say "commit $BASE is not fetchable from ${p.repoUrl.replace(/["`$\\]/g, '')}"; exit ${p.exit.fetchFailed}; }`,
    '  fi',
    `  git -C "$REPO" worktree add --detach "$TREE" "$BASE" >/dev/null 2>&1 || { say "worktree add $BASE failed"; drop_tree; exit ${p.exit.fetchFailed}; }`,
  ];
  if (s.patchHash && i.patch) {
    L.push(
      "  base64 -d > \"$TREE/.universe-patch\" <<'__ELANOUS_UNIVERSE_PATCH__'",
      ...(i.patch.toString('base64').match(/.{1,76}/g) ?? []),
      '__ELANOUS_UNIVERSE_PATCH__',
      '  GOT=$(sha256sum "$TREE/.universe-patch" 2>/dev/null | cut -d" " -f1)',
      `  if [ "$GOT" != "$PHASH" ]; then say "patch hash mismatch want=$PHASH got=$GOT"; drop_tree; exit ${p.exit.patchHashMismatch}; fi`,
      `  git -C "$TREE" apply --whitespace=nowarn "$TREE/.universe-patch" >/dev/null 2>&1 || { say "patch $PHASH did not apply on $BASE"; drop_tree; exit ${p.exit.patchApplyFailed}; }`,
      '  rm -f "$TREE/.universe-patch"',
      '  say "patch-applied $PHASH"',
    );
  }
  L.push(
    '  if [ -f "$TREE/package.json" ]; then',
    '    if [ -d "$REPO/node_modules" ] && cmp -s "$TREE/bun.lock" "$REPO/bun.lock"; then ln -s "$REPO/node_modules" "$TREE/node_modules"; say "deps-linked";',
    `    else (cd "$TREE" && timeout ${p.installTimeoutS} bun install --frozen-lockfile >/dev/null 2>&1) || { say "bun install failed in $TREE"; drop_tree; exit ${p.exit.fetchFailed}; }; say "deps-installed"; fi`,
    '  fi',
    '  printf "%s %s\\n" "$BASE" "$PHASH" > "$TREE/.universe-ready" || { say "cache-write-failed"; drop_tree; exit 1; }',
    'else say "cache-hit $KEY"; fi',
    'touch "$TREE/.universe-ready"',
    // Hold the exclusive lock through execution. BSD flock lock conversions can release the lock.
    'mkdir "$STATE" || { say "state-write-failed"; exit 1; }',
    UNIVERSE_DROP_STATE_FN,
    'trap \'drop_state "$STATE"\' EXIT',
    "trap 'exit 143' TERM INT HUP",
    `export ELANOUS_STATE_DIR="$STATE" ELANOUS_STATE_DIR_SOURCE=derived ELANOUS_REMOTE_UNIVERSE=${s.kind} ELANOUS_SUBAGENT_DEPTH=1`,
    `export ELANOUS_UNIVERSE_HEAD_SHA="$HEAD_SHA" ELANOUS_UNIVERSE_BASE_SHA="$BASE" ELANOUS_UNIVERSE_PATCH_HASH="$PHASH" ELANOUS_UNIVERSE_CONFIG_ID=${shq(s.configDirId)}`,
    ...(s.kind === 'sim' ? ['export ELANOUS_SIM_UNIVERSE=1'] : []),
    'cd "$TREE" || exit 1',
    ...(i.child === 'agent' || i.argv[0] === 'eln' || i.argv[0] === 'elanous'
      ? [`bun "$TREE/bin/elanous.mjs" --config-dir "$STATE" config sync-test --state-dir "$STATE" >/dev/null 2>&1 && say "credential-mirror synced state=$STATE" || { say "credential-mirror failed state=$STATE — refusing: the child must not boot on credentials from another universe or an empty config"; exit ${p.exit.credentialMirrorFailed}; }`]
      : []),
    `MIRROR=${homePath(`~/.elanous/${CODEX_OWNER_MIRROR_RELATIVE_PATH}`)}`,
    'MIRROR_STATUS=missing; if [ -f "$MIRROR" ] && [ -r "$MIRROR" ] && [ ! -L "$MIRROR" ]; then MIRROR_STATUS=available; fi',
    `say "credential-mirror kind=${s.kind} head=$HEAD_SHA config=${s.configDirId} status=$MIRROR_STATUS"`,
    `say "run kind=${s.kind} head=$HEAD_SHA base=$BASE patch=\${PHASH:-none} config=${s.configDirId} state=$STATE"`,
    `${run}`,
    'RC=$?',
    // LRU — newest first; past max_entries or max_mb the older trees go (never this key · never a tree another run holds)
    `find "$STATES" -mindepth 1 -maxdepth 1 -type d -mmin +${p.staleStateMin} -print0 2>/dev/null | while IFS= read -r -d '' d; do drop_state "$d"; done`,
    'N=0; MB=0',
    'for d in "$CACHE"/*/; do [ -f "$d.universe-ready" ] && printf "%s %s\\n" "$(stat -c %Y "$d.universe-ready" 2>/dev/null || stat -f %m "$d.universe-ready")" "${d%/}"; done | sort -rn | while read -r _ts dir; do',
    '  N=$((N+1)); MB=$((MB + $(du -sm "$dir" 2>/dev/null | cut -f1)))',
    '  k=$(basename "$dir"); [ "$k" = "$KEY" ] && continue',
    `  if [ "$N" -gt ${p.cacheMaxEntries} ] || [ "$MB" -gt ${p.cacheMaxMb} ]; then ( exec 8>"$CACHE/.$k.lock"; lock -n 8 && rm -rf "$dir" && say "evicted $k" ); fi`,
    'done',
    'git -C "$REPO" worktree prune >/dev/null 2>&1',
    'exit $RC',
  );
  return `${L.join('\n')}\n`;
}

// ---------- the child side: boot assertion ----------

/** Pure: a remote child must not resolve the host's operational root. */
export function remoteUniverseBootVerdict(input: { readonly env: Readonly<Record<string, string | undefined>>; readonly root: string; readonly prodRoot: string }):
  { readonly ok: true; readonly line: string | null } | { readonly ok: false; readonly line: string } {
  const kind = input.env.ELANOUS_REMOTE_UNIVERSE;
  if (kind !== 'test' && kind !== 'sim' && kind !== 'prod') return { ok: true, line: null };
  if (resolve(input.root) === resolve(input.prodRoot))
    return { ok: false, line: `remote-universe: refused — a ${kind} child resolved the host's operational root ${input.prodRoot}` };
  return { ok: true, line: `remote-universe: boot kind=${kind} root=${input.root} head=${input.env.ELANOUS_UNIVERSE_HEAD_SHA ?? '?'}` };
}

/** Called once by bin/elanous.mjs before any command: refuse (exit prod_root_refused) or print the one boot line. */
export async function assertRemoteUniverseBoot(): Promise<void> {
  const kind = process.env.ELANOUS_REMOTE_UNIVERSE;
  if (kind !== 'test' && kind !== 'sim' && kind !== 'prod') return;
  const { effectiveInstanceRoot, prodInstanceRoot } = await import('../instance/resolve.js');
  // the flag is applied later in boot — read it here so `--config-dir ~/.elanous` cannot slip past the assertion
  const { extractConfigDirFlag } = await import('../cli/config-dir-flag.js');
  const flag = extractConfigDirFlag(process.argv.slice(2)).dir;
  const root = flag ? resolve(flag.replace(/^~(?=$|\/)/, homedir())) : effectiveInstanceRoot();
  const v = remoteUniverseBootVerdict({ env: process.env, root, prodRoot: prodInstanceRoot() });
  if (v.line) process.stderr.write(`${v.line}\n`);
  if (!v.ok) process.exit(loadRemoteUniversePolicy().exit.prodRootRefused);
}

/** Pure: the `remote-universe:` lines of a child's stderr (what the port relays to the parent's log). */
/** The parent's ledger of remote attempts — one row per launch (host · task · kind · head · base · patch · exit · the
 *  launcher's and the child's `remote-universe:` lines), in the parent's own universe. */
export const remoteUniverseLedgerPath = (root: string): string => join(root, 'subagents', 'remote-universe.jsonl');

export function appendRemoteUniverseLedger(path: string, row: Record<string, unknown>, maxLines: number): void {
  try {
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, `${JSON.stringify(row)}\n`);
    // bound the file: past ~2× the cap (cheap size check: 1 KB a row), keep the newest maxLines rows
    if (statSync(path).size > maxLines * 2048) {
      writeFileSync(`${path}.tmp`, `${readFileSync(path, 'utf8').trim().split('\n').slice(-maxLines).join('\n')}\n`);
      renameSync(`${path}.tmp`, path);
    }
  } catch { /* a ledger miss never breaks a child */ }
}

export const universeLines = (stderr: string): string[] => stderr.split('\n').filter((l) => l.startsWith('remote-universe: ')).map((l) => l.slice(17));
