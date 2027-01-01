/**
 * CLOUD-VM-HAND-READY — Linux cloud VM remote hand readiness & Guardian sanitize kit.
 *
 * Resolves all 5 blockers for running remote hand tabs on Linux cloud VMs:
 *   1. OpenRouter static API key provisioned via encrypted cred-push bundle (never logged or printed).
 *   2. VM -> HQ passwordless SSH key so remote `.hq-bin/eln` wrappers reach HQ msg/work/release/checklist.
 *   3. Linux home paths (`/home/<user>/<hqDir>/{seats,work,tmp}`) — never macOS `/Users/...`.
 *   4. Native `node-pty` runtime verified / rebuilt with `build-essential` + `python3`.
 *   5. Persistent `els serve` under `systemd --user` (`elanous-els.service` + `loginctl enable-linger`)
 *      instead of ephemeral `nohup`, plus Tailscale online verification.
 *
 * Also renders the Linux golden-image bake script and policy loader for `graphs/policies/cloud-vm-hand-ready.yaml`.
 */
import { existsSync, readFileSync } from 'node:fs';
import { execFile, spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { DEFAULT_SEAT_STATE_SEGMENTS } from '../resource-facts/defaults.js';
import { openRemoteHand, probeRemoteHostLayout, type RemoteHandDeps, type RemoteHandPlatform } from './index.js';

const HQ_DIR_NAME = DEFAULT_SEAT_STATE_SEGMENTS[0]!;
const HOST_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;

export type CloudVmCheckId =
  | 'tailscale_online'
  | 'openrouter_key'
  | 'hq_ssh_key'
  | 'linux_seat_paths'
  | 'node_pty_native'
  | 'els_systemd_user'
  | 'source_tree_fresh';

export interface CloudVmHandReadyPolicy {
  readonly version: number;
  readonly handsPerVm: number;
  readonly provider: string;
  readonly models: readonly string[];
  readonly shell: string;
  readonly systemdUnitName: string;
  readonly systemdRestart: string;
  readonly systemdRestartSec: number;
  readonly lingerRequired: boolean;
  readonly elsHttpPort: number;
  readonly requiredChecks: readonly CloudVmCheckId[];
  readonly goldenImagePackages: readonly string[];
}

export const CLOUD_VM_POLICY_PATH = resolve(import.meta.dir, '../../../graphs/policies/cloud-vm-hand-ready.yaml');

const DEFAULT_CLOUD_VM_POLICY: CloudVmHandReadyPolicy = {
  version: 1,
  handsPerVm: 2,
  provider: 'openrouter',
  models: ['openrouter:neon', 'openrouter:glm'],
  shell: '/bin/bash',
  systemdUnitName: 'elanous-els.service',
  systemdRestart: 'always',
  systemdRestartSec: 5,
  lingerRequired: true,
  elsHttpPort: 17891,
  requiredChecks: [
    'openrouter_key',
    'hq_ssh_key',
    'linux_seat_paths',
    'node_pty_native',
    'els_systemd_user',
    'tailscale_online',
    'source_tree_fresh',
  ],
  goldenImagePackages: ['build-essential', 'python3', 'git', 'curl', 'openssh-client'],
};

export function loadCloudVmHandReadyPolicy(policyPath = CLOUD_VM_POLICY_PATH): CloudVmHandReadyPolicy {
  if (!existsSync(policyPath)) return DEFAULT_CLOUD_VM_POLICY;
  try {
    const raw = parseYaml(readFileSync(policyPath, 'utf8')) as {
      version?: unknown;
      hand_defaults?: { hands_per_vm?: unknown; provider?: unknown; models?: unknown; shell?: unknown };
      systemd?: { unit_name?: unknown; restart?: unknown; restart_sec?: unknown; linger_required?: unknown; els_http_port?: unknown };
      checks?: { required?: unknown };
      golden_image?: { apt_packages?: unknown };
    } | null;
    if (!raw || typeof raw !== 'object') return DEFAULT_CLOUD_VM_POLICY;
    const strArr = (v: unknown, fb: readonly string[]): readonly string[] =>
      Array.isArray(v) && v.every(x => typeof x === 'string' && x.trim()) ? v.map(x => x.trim()) : fb;
    const posInt = (v: unknown, fb: number): number =>
      typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : fb;
    return {
      version: posInt(raw.version, DEFAULT_CLOUD_VM_POLICY.version),
      handsPerVm: posInt(raw.hand_defaults?.hands_per_vm, DEFAULT_CLOUD_VM_POLICY.handsPerVm),
      provider: typeof raw.hand_defaults?.provider === 'string' && raw.hand_defaults.provider.trim()
        ? raw.hand_defaults.provider.trim() : DEFAULT_CLOUD_VM_POLICY.provider,
      models: strArr(raw.hand_defaults?.models, DEFAULT_CLOUD_VM_POLICY.models),
      shell: typeof raw.hand_defaults?.shell === 'string' && raw.hand_defaults.shell.trim()
        ? raw.hand_defaults.shell.trim() : DEFAULT_CLOUD_VM_POLICY.shell,
      systemdUnitName: typeof raw.systemd?.unit_name === 'string' && raw.systemd.unit_name.trim()
        ? raw.systemd.unit_name.trim() : DEFAULT_CLOUD_VM_POLICY.systemdUnitName,
      systemdRestart: typeof raw.systemd?.restart === 'string' && raw.systemd.restart.trim()
        ? raw.systemd.restart.trim() : DEFAULT_CLOUD_VM_POLICY.systemdRestart,
      systemdRestartSec: posInt(raw.systemd?.restart_sec, DEFAULT_CLOUD_VM_POLICY.systemdRestartSec),
      lingerRequired: typeof raw.systemd?.linger_required === 'boolean'
        ? raw.systemd.linger_required : DEFAULT_CLOUD_VM_POLICY.lingerRequired,
      elsHttpPort: posInt(raw.systemd?.els_http_port, DEFAULT_CLOUD_VM_POLICY.elsHttpPort),
      requiredChecks: strArr(raw.checks?.required, DEFAULT_CLOUD_VM_POLICY.requiredChecks) as readonly CloudVmCheckId[],
      goldenImagePackages: strArr(raw.golden_image?.apt_packages, DEFAULT_CLOUD_VM_POLICY.goldenImagePackages),
    };
  } catch {
    return DEFAULT_CLOUD_VM_POLICY;
  }
}

export interface SourceTreePolicy {
  readonly checkout: string;
  readonly origin: string;
  readonly maxBehindMinutes: number;
  readonly lockFile: string;
  readonly installStamp: string;
}

/** This policy is mandatory: an unreadable or malformed policy must not admit a worker. */
export function loadSourceTreePolicy(policyPath = CLOUD_VM_POLICY_PATH): SourceTreePolicy {
  const raw = parseYaml(readFileSync(policyPath, 'utf8'))?.source_tree;
  const path = (v: unknown): v is string => typeof v === 'string' && /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9._/-]+$/.test(v);
  if (!raw || !path(raw.checkout) || !path(raw.lock_file) || !path(raw.install_stamp)
      || typeof raw.origin !== 'string' || !/^https:\/\/[A-Za-z0-9./_-]+$/.test(raw.origin)
      || !Number.isSafeInteger(raw.max_behind_minutes) || raw.max_behind_minutes < 1) {
    throw new Error('invalid source_tree policy');
  }
  return { checkout: raw.checkout, origin: raw.origin, maxBehindMinutes: raw.max_behind_minutes,
    lockFile: raw.lock_file, installStamp: raw.install_stamp };
}

export type SourceTreeExec = (host: string, script: string, args: readonly string[]) => { status: number | null; stdout: string; stderr: string };
type SourceTreeRun = ReturnType<SourceTreeExec>;
const sourceTreeSsh = (host: string, args: readonly string[]) => ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', host,
  `bash -s -- ${args.map(s => `'${s.replace(/'/g, "'\\''")}'`).join(' ')}`];
const sshSourceTree: SourceTreeExec = (host, script, args) => {
  const r = spawnSync('ssh', sourceTreeSsh(host, args), { input: script, encoding: 'utf8', timeout: 600_000 });
  return { status: r.status, stdout: r.stdout ?? '', stderr: `${r.stderr ?? ''}${r.error ? `\n${String(r.error)}` : ''}` };
};
const sshSourceTreeAsync = (host: string, script: string, args: readonly string[]): Promise<SourceTreeRun> => new Promise(done => {
  const child = execFile('ssh', sourceTreeSsh(host, args), { encoding: 'utf8', timeout: 600_000 }, (error, stdout, stderr) =>
    done({ status: error ? (typeof error.code === 'number' ? error.code : null) : 0, stdout, stderr: error && typeof error.code !== 'number' ? `${stderr}\n${String(error)}` : stderr }));
  child.stdin?.on('error', () => undefined).end(script);
});
/** SPOT-FAIL-REAL-REASON: why a source-tree run failed. A reason the script named («lock-mismatch», «node-pty-build-failed: …») wins; else the last lines of stderr
 *  (a clone fills it with «Updating files: 30%» first — keeping the head hid the real error, 12-22 spot 78113e96). */
export function sourceTreeFailure(r: { status: number | null; stdout: string; stderr: string }): string {
  const lines = (s: string) => s.split(/[\r\n]+/u).map(l => l.trim())
    .filter(l => l && !/^(?:remote: )?[A-Z][a-z]+ [a-z]+: +\d+% \(/u.test(l));
  const said = lines(r.stdout).at(-1) ?? '';
  if (/^[a-z]+(?:-[a-z]+)+(?:: .+)?$/u.test(said)) return said.slice(0, 240);
  const text = lines(r.stderr).slice(-3).join(' · ') || said || `exit ${r.status ?? 'none'}`;
  return text.length > 240 ? `…${text.slice(-239)}` : text;
}
const SOURCE_MIRROR = `
mirror=
config=$(git config --global --get-regexp '^url\\..*\\.insteadof$') || { echo bundle-missing; exit 1; }
while read -r key value; do
  [ "$value" = "$origin" ] || continue
  path=\${key#url.}; path=\${path%.insteadof}
  case "$path" in "$HOME"/*) ;; *) echo bundle-mirror-invalid; exit 1;; esac
  [ -z "$mirror" ] || { echo bundle-mirror-ambiguous; exit 1; }
  mirror=$path
done <<< "$config"
[ -n "$mirror" ] && [ "$(git --git-dir="$mirror" rev-parse --is-bare-repository 2>/dev/null)" = true ] || { echo bundle-missing; exit 1; }
# A rewritten or misconfigured URL must never fall back to a network credential helper.
git() { GIT_ALLOW_PROTOCOL=file GIT_TERMINAL_PROMPT=0 command git -c credential.helper= "$@"; }
`;
const SOURCE_PROBE = `set -euo pipefail
sha() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }
repo="$HOME/$1"; origin="$2"; max="$3"; lock="$4"; stamp="$5"
${SOURCE_MIRROR}
[ -d "$repo/.git" ] || { echo source-tree-missing; exit 1; }
status=$(git -C "$repo" status --porcelain --untracked-files=normal) || { echo status-failed; exit 1; }
[ -z "$status" ] || { echo dirty-tree; exit 1; }
[ "$(git -C "$repo" config --get remote.origin.url)" = "$origin" ] || { echo origin-mismatch; exit 1; }
head=$(git -C "$repo" rev-parse HEAD)
remote=$(git --git-dir="$mirror" rev-parse --verify 'refs/heads/main^{commit}')
[ -n "$remote" ] || exit 1
[ -n "\${6:-}" ] || { echo source-head-missing; exit 1; }
[ "$remote" = "$6" ] || { echo bundle-head-mismatch; exit 1; }
[ "$head" = "$remote" ] || { echo source-tree-stale; exit 1; }
[ -f "$repo/$lock" ] && [ -f "$repo/$stamp" ] && [ -x "$repo/node_modules/.bin/tsc" ] || { echo dependencies-missing; exit 1; }
[ "$(sha "$repo/$lock")" = "$(cat "$repo/$stamp")" ] || { echo lock-mismatch; exit 1; }
node -e 'require(process.argv[1])' "$repo/node_modules/node-pty" || { echo node-pty-load-failed; exit 1; }
if [ -f "$repo/node_modules/.native-bundle-verified" ]; then
  for mod in keytar utf-8-validate bufferutil; do
    node -e 'require(process.argv[1])' "$repo/node_modules/$mod" || { echo "\${mod}-load-failed"; exit 1; }
  done
fi
echo source-tree-fresh
`;
export const SOURCE_MANAGED_DIR_CHECK = '[ -d "$repo/.git" ] && [ ! -L "$repo/.git" ]';
export const SOURCE_MANAGED_MARK_CHECK = '[ -f "$repo/.git/elanous-source-tree-managed" ]';
const SOURCE_PREPARE = `set -euo pipefail
sha() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }
repo="$HOME/$1"; origin="$2"; lock="$4"; stamp="$5"
[ "$(uname -s)" = Linux ] || { echo not-linux; exit 1; }
${SOURCE_MIRROR}
[ -n "\${6:-}" ] || { echo source-head-missing; exit 1; }
[ "$(git --git-dir="$mirror" rev-parse --verify 'refs/heads/main^{commit}')" = "$6" ] || { echo bundle-head-mismatch; exit 1; }
if [ ! -e "$repo" ]; then
  mkdir -p "$(dirname "$repo")"
  git clone --branch main "$mirror" "$repo"
  git -C "$repo" remote set-url origin "$origin"
  touch "$repo/.git/elanous-source-tree-managed"
fi
# SPOT-X86-IMAGE-TREE: an image can ship the clone without our marker (every x86 spot stopped here). Take it over only when each
# fact below is read and says that nothing here is anyone's work; a fact that cannot be read refuses too.
adopt() {
  local url dirty hidden stash count said own
  url=$(git -C "$repo" config --get remote.origin.url) && [ "$url" = "$origin" ] || { echo origin; return 1; }
  dirty=$(git -C "$repo" status --porcelain --untracked-files=all) && [ -z "$dirty" ] || { echo changes; return 1; }
  # status does not show a change behind an assume-unchanged or skip-worktree mark
  hidden=$(git -C "$repo" ls-files -v) && ! grep -q '^[a-zS]' <<<"$hidden" || { echo hidden; return 1; }
  stash=$(git -C "$repo" for-each-ref refs/stash) && [ -z "$stash" ] || { echo stash; return 1; }
  count=$(git -C "$repo" worktree list --porcelain) && [ "$(grep -c '^worktree ' <<<"$count")" = 1 ] || { echo worktrees; return 1; }
  said=$(git -C "$repo" fetch -q "$mirror" +refs/heads/main:refs/remotes/origin/main 2>&1) || { echo "fetch: $(tail -n 1 <<<"$said")"; return 1; }
  own=$(git -C "$repo" rev-list -n 1 HEAD --branches --not refs/remotes/origin/main) && [ -z "$own" ] || { echo commits; return 1; }
  # An ignored file is not in status either, and a plain checkout would write a newly tracked file over it.
  git -C "$repo" checkout -q --no-overwrite-ignore --detach refs/remotes/origin/main 2>/dev/null || { echo ignored-file; return 1; }
  touch "$repo/.git/elanous-source-tree-managed"
}
${SOURCE_MANAGED_DIR_CHECK} || { echo unmanaged-or-worktree; exit 1; }
${SOURCE_MANAGED_MARK_CHECK} || why=$(adopt) || { echo "unmanaged-or-worktree: $why"; exit 1; }
[ "$(git -C "$repo" config --get remote.origin.url)" = "$origin" ] || { echo origin-mismatch; exit 1; }
worktrees=$(git -C "$repo" worktree list --porcelain | awk '/^worktree / {n++} END {print n+0}')
[ "$worktrees" = 1 ] || { echo linked-worktrees-present; exit 1; }
status=$(git -C "$repo" status --porcelain --untracked-files=normal) || { echo status-failed; exit 1; }
[ -z "$status" ] || { echo dirty-tree; exit 1; }
git -C "$repo" fetch "$mirror" +refs/heads/main:refs/remotes/origin/main
# main may have moved since adopt, and a tree of ours can hold an ignored file too
said=$(git -C "$repo" checkout -q --no-overwrite-ignore --detach origin/main 2>&1) || { echo "checkout-refused: $(head -n 2 <<<"$said" | tr -d '\n')"; exit 1; }
cd "$repo"
export PATH="$HOME/.bun/bin:$PATH"
mkdir -p "$(dirname "$stamp")"
: > "$stamp"
rm -rf "$repo"/.native-bundle-stage.* "$repo"/node_modules/*/.build.tmp.* 2>/dev/null || true
bundle_url="\${7:-}"; bundle_sha="\${8:-}"; bundle_prefallback="\${9:-}"; bundle_mode="\${10:-0}"
if [ "$bundle_mode" = "1" ]; then
  bundle_status=""
  if [ -n "$bundle_prefallback" ]; then
    bundle_status="fallback:$bundle_prefallback"
  elif [ -z "$bundle_url" ] || [ -z "$bundle_sha" ]; then
    bundle_status="fallback:missing"
  else
    stage=$(mktemp -d "$repo/.native-bundle-stage.XXXXXX")
    cleanup_stage() { rm -rf "$stage" "$repo"/node_modules/*/.build.tmp.* 2>/dev/null || true; }
    trap cleanup_stage EXIT
    dl_ok=0
    case "$bundle_url" in
      file://*) cp "\${bundle_url#file://}" "$stage/bundle.tar.gz" 2>/dev/null && dl_ok=1 || dl_ok=0 ;;
      /*) cp "$bundle_url" "$stage/bundle.tar.gz" 2>/dev/null && dl_ok=1 || dl_ok=0 ;;
      *) curl -fsSL --max-time 60 -o "$stage/bundle.tar.gz" "$bundle_url" 2>/dev/null && dl_ok=1 || dl_ok=0 ;;
    esac
    if [ "$dl_ok" != "1" ] || [ ! -s "$stage/bundle.tar.gz" ]; then
      bundle_status="fallback:download-failed"
    elif [ "$(sha "$stage/bundle.tar.gz")" != "$bundle_sha" ]; then
      bundle_status="fallback:sha256-mismatch"
    else
      entries=$(tar -tzf "$stage/bundle.tar.gz" 2>/dev/null) || entries=""
      if [ -z "$entries" ]; then
        bundle_status="fallback:unpack-failed"
      else
        bad_entry=""
        while IFS= read -r entry; do
          [ -z "$entry" ] && continue
          case "$entry" in
            *..*|/*|*\\\\*) bad_entry="$entry"; break ;;
            ./node_modules/node-pty/build|./node_modules/node-pty/build/*|node_modules/node-pty/build|node_modules/node-pty/build/*) ;;
            ./node_modules/keytar/build|./node_modules/keytar/build/*|node_modules/keytar/build|node_modules/keytar/build/*) ;;
            ./node_modules/utf-8-validate/build|./node_modules/utf-8-validate/build/*|node_modules/utf-8-validate/build|node_modules/utf-8-validate/build/*) ;;
            ./node_modules/bufferutil/build|./node_modules/bufferutil/build/*|node_modules/bufferutil/build|node_modules/bufferutil/build/*) ;;
            *) bad_entry="$entry"; break ;;
          esac
        done <<< "$entries"
        if [ -n "$bad_entry" ]; then
          bundle_status="fallback:forbidden-entry"
        fi
      fi
    fi
    if [ -z "$bundle_status" ]; then
      mkdir -p "$stage/unpack"
      if ! tar -xzf "$stage/bundle.tar.gz" -C "$stage/unpack" 2>/dev/null; then
        bundle_status="fallback:unpack-failed"
      elif ! bun install --frozen-lockfile --ignore-scripts >&2; then
        bundle_status="fallback:bun-install-failed"
      else
        for mod in node-pty keytar utf-8-validate bufferutil; do
          if [ -d "$stage/unpack/node_modules/$mod/build" ]; then
            mkdir -p "$repo/node_modules/$mod"
            rm -rf "$repo/node_modules/$mod/.build.tmp.$$"
            cp -R "$stage/unpack/node_modules/$mod/build" "$repo/node_modules/$mod/.build.tmp.$$"
            rm -rf "$repo/node_modules/$mod/build"
            mv "$repo/node_modules/$mod/.build.tmp.$$" "$repo/node_modules/$mod/build"
          fi
        done
        for mod in node-pty keytar utf-8-validate bufferutil; do
          if ! node -e 'require(process.argv[1])' "$repo/node_modules/$mod" >&2; then
            bundle_status="fallback:load-failed-$mod"
            break
          fi
        done
      fi
    fi
    cleanup_stage
    trap - EXIT
  fi
  if [ -z "$bundle_status" ]; then
    touch "$repo/node_modules/.native-bundle-verified"
    echo "native-bundle-installed" >&2
    sha "$lock" > "$stamp"
    echo source-tree-prepared
    exit 0
  fi
  rm -f "$repo/node_modules/.native-bundle-verified"
  echo "native-bundle-fallback: \${bundle_status#fallback:}" >&2
fi
# Several packages compile at once and each one fetches node-gyp into the same folder under /tmp. On a machine that has just started, one
# reads it half written and dies, and bun still exits 0 (12-22: two spots without node-pty). So fetch it first, then load what was built.
bun x --silent node-gyp --version >&2 || { echo node-gyp-unavailable; exit 1; }
bun install --frozen-lockfile >&2
pty() { node -e 'require(process.argv[1])' "$repo/node_modules/node-pty"; }
if ! pty >&2; then
  log=$(mktemp); trap 'rm -f "$log"' EXIT
  rm -rf node_modules/node-pty
  bun install --frozen-lockfile --verbose >"$log" 2>&1 || true
  pty 2>>"$log" || { echo "node-pty-build-failed: $(grep -m1 -E '^Error: |gyp ERR!|error: ' "$log" || echo 'no error line')"; exit 1; }
fi
sha "$lock" > "$stamp"
echo source-tree-prepared
`;

export interface NativeBundleSpec {
  readonly url: string;
  readonly sha256: string;
  readonly key?: string;
  readonly expiresAtMs?: number;
  readonly nowMs?: number;
}

function parseBundleStatus(stderr: string): { readonly bundleStatus?: 'installed' | 'fallback'; readonly fallbackReason?: string } {
  const lines = stderr.split(/[\r\n]+/u).map(l => l.trim());
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (line === 'native-bundle-installed') return { bundleStatus: 'installed' };
    if (line.startsWith('native-bundle-fallback: ')) {
      return { bundleStatus: 'fallback', fallbackReason: line.slice('native-bundle-fallback: '.length).trim() };
    }
  }
  return {};
}

/** Probe, prepare only Linux, then re-probe. Neither a successful SSH exit nor install alone proves freshness. */
export function sanitizeSourceTree(host: string, platform: RemoteHandPlatform, policy = loadSourceTreePolicy(), run: SourceTreeExec = sshSourceTree, expectedHead = '', nativeBundle?: NativeBundleSpec): CloudVmCheckResult {
  const steps = sourceTreeSteps(host, platform, policy, expectedHead, nativeBundle);
  let next = steps.next();
  while (!next.done) next = steps.next(run(host, ...next.value));
  return next.value;
}

/** The same check for a caller that prepares several machines in one process: a clone takes about 50 s, and the others go on meanwhile. */
export async function sanitizeSourceTreeAsync(host: string, platform: RemoteHandPlatform, policy = loadSourceTreePolicy(),
  run: (...ask: Parameters<SourceTreeExec>) => SourceTreeRun | Promise<SourceTreeRun> = sshSourceTreeAsync, expectedHead = '', nativeBundle?: NativeBundleSpec): Promise<CloudVmCheckResult> {
  const steps = sourceTreeSteps(host, platform, policy, expectedHead, nativeBundle);
  let next = steps.next();
  while (!next.done) next = steps.next(await run(host, ...next.value));
  return next.value;
}

function* sourceTreeSteps(host: string, platform: RemoteHandPlatform, policy: ReturnType<typeof loadSourceTreePolicy>, expectedHead: string, nativeBundle?: NativeBundleSpec):
  Generator<[script: string, args: readonly string[]], CloudVmCheckResult, SourceTreeRun> {
  if (!HOST_RE.test(host)) throw new Error(`cloud-vm sanitize: invalid host ${host}`);
  if (!expectedHead) return { id: 'source_tree_fresh', ok: false, remediated: false, detail: 'source-head-missing' };
  if (!/^[a-f0-9]{40}$/.test(expectedHead)) throw new Error('invalid source bundle head');
  const preFallback = !nativeBundle ? ''
    : !nativeBundle.url ? 'missing'
    : !nativeBundle.sha256 ? 'sha256-missing'
    : !/^[a-f0-9]{64}$/i.test(nativeBundle.sha256) ? 'sha256-invalid'
    : nativeBundle.expiresAtMs !== undefined && (nativeBundle.nowMs ?? Date.now()) > nativeBundle.expiresAtMs ? 'expired'
    : '';
  const args = [policy.checkout, policy.origin, String(policy.maxBehindMinutes), policy.lockFile, policy.installStamp, expectedHead];
  const prepareArgs = nativeBundle
    ? [...args, preFallback ? '' : nativeBundle.url, preFallback ? '' : nativeBundle.sha256.toLowerCase(), preFallback, '1']
    : args;
  const checked = (r: SourceTreeRun, expected: string): SourceTreeRun => r.status === 0 && r.stdout.trim() !== expected
    ? { status: 1, stdout: 'source-tree-response-invalid', stderr: '' } : r;
  let r = checked(yield [SOURCE_PROBE, args], 'source-tree-fresh');
  let remediated = false;
  let bundleMeta: { readonly bundleStatus?: 'installed' | 'fallback'; readonly fallbackReason?: string } = {};
  if (r.status !== 0 && platform === 'linux') {
    const preparation = checked(yield [SOURCE_PREPARE, prepareArgs], 'source-tree-prepared');
    bundleMeta = parseBundleStatus(preparation.stderr);
    if (preparation.status === 0) { r = checked(yield [SOURCE_PROBE, args], 'source-tree-fresh'); remediated = r.status === 0; }
    else r = preparation;
  }
  return {
    id: 'source_tree_fresh',
    ok: r.status === 0,
    remediated,
    detail: redactSecrets(r.status === 0 ? r.stdout.trim().slice(0, 300) : sourceTreeFailure(r)),
    ...(r.status !== 0 ? { failureOutput: { stdout: r.stdout, stderr: r.stderr, status: r.status } } : {}),
    ...(bundleMeta.bundleStatus ? { bundleStatus: bundleMeta.bundleStatus } : {}),
    ...(bundleMeta.fallbackReason ? { fallbackReason: bundleMeta.fallbackReason } : {}),
  };
}

/** Render the persistent `systemd --user` unit for `els serve` on Linux cloud VMs (replaces ephemeral `nohup`). */
export function renderElsSystemdUnit(opts: {
  readonly remoteHome: string;
  readonly elsBin?: string;
  readonly httpPort?: number;
  readonly restart?: string;
  readonly restartSec?: number;
}): string {
  const home = opts.remoteHome.replace(/\/+$/, '');
  if (!home.startsWith('/') || /[\s'"$`\\]/.test(home)) {
    throw new Error(`els systemd unit: unsafe remote home ${opts.remoteHome}`);
  }
  const policy = loadCloudVmHandReadyPolicy();
  const elsBin = opts.elsBin ?? `${home}/.local/share/elanous/bin/els`;
  const port = opts.httpPort ?? policy.elsHttpPort;
  const restart = opts.restart ?? policy.systemdRestart;
  const restartSec = opts.restartSec ?? policy.systemdRestartSec;
  const logDir = `${home}/${HQ_DIR_NAME}/logs`;
  return [
    '[Unit]',
    'Description=elanous ELS — persistent remote hand terminal server',
    'After=network-online.target default.target',
    '',
    '[Service]',
    'Type=simple',
    `WorkingDirectory=${home}/${HQ_DIR_NAME}`,
    `Environment="HOME=${home}"`,
    `Environment="PATH=${home}/.bun/bin:${home}/.local/bin:${home}/.local/share/elanous/bin:/usr/local/bin:/usr/bin:/bin"`,
    `ExecStart=${elsBin} serve --http --port ${port}`,
    `Restart=${restart}`,
    `RestartSec=${restartSec}`,
    `StandardOutput=append:${logDir}/els-serve.log`,
    `StandardError=append:${logDir}/els-serve.err.log`,
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n');
}

/** Render the Linux cloud golden-image bake script (packages + node-pty + directories + systemd user unit + linger). */
export function renderCloudVmGoldenImageScript(opts: {
  readonly remoteHome: string;
  readonly user: string;
  readonly policy?: CloudVmHandReadyPolicy;
}): string {
  const policy = opts.policy ?? loadCloudVmHandReadyPolicy();
  const home = opts.remoteHome.replace(/\/+$/, '');
  if (!home.startsWith('/') || home.startsWith('/Users/') || /[\s'"$`\\]/.test(home)) {
    throw new Error(`golden image: Linux home required, got ${opts.remoteHome}`);
  }
  if (!/^[a-z_][a-z0-9_-]{0,31}$/i.test(opts.user)) {
    throw new Error(`golden image: invalid linux user ${opts.user}`);
  }
  const unitBody = renderElsSystemdUnit({
    remoteHome: home,
    httpPort: policy.elsHttpPort,
    restart: policy.systemdRestart,
    restartSec: policy.systemdRestartSec,
  });
  return [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    '# CLOUD-VM-HAND-READY golden image bootstrap (Linux)',
    `sudo apt-get update -y && sudo apt-get install -y ${policy.goldenImagePackages.join(' ')}`,
    `mkdir -p "${home}/${HQ_DIR_NAME}/seats" "${home}/${HQ_DIR_NAME}/work" "${home}/${HQ_DIR_NAME}/tmp" "${home}/${HQ_DIR_NAME}/logs" "${home}/.config/systemd/user"`,
    'if [ -d "$HOME/.local/share/elanous/current" ]; then',
    '  (cd "$HOME/.local/share/elanous/current" && bun install --frozen-lockfile && bun -e "await import(\'node-pty\')")',
    'fi',
    `cat <<'UNIT' > "${home}/.config/systemd/user/${policy.systemdUnitName}"`,
    unitBody.trimEnd(),
    'UNIT',
    `sudo loginctl enable-linger "${opts.user}" || true`,
    'systemctl --user daemon-reload || true',
    `systemctl --user enable --now "${policy.systemdUnitName}" || true`,
    'tailscale status >/dev/null 2>&1 || echo "WARN: tailscale login required"',
    '',
  ].join('\n');
}

export interface CloudVmCheckResult {
  readonly id: CloudVmCheckId;
  readonly ok: boolean;
  readonly remediated: boolean;
  readonly detail: string;
  /** Full failing command output, for the HQ diagnostic store; never placed in the short receipt. */
  readonly failureOutput?: { readonly stdout: string; readonly stderr: string; readonly status: number | null };
  readonly bundleStatus?: 'installed' | 'fallback';
  readonly fallbackReason?: string;
}

export interface CloudVmReadinessReport {
  readonly host: string;
  readonly ready: boolean;
  readonly platform: RemoteHandPlatform | 'unknown';
  readonly remoteHome: string | null;
  readonly remoteSeatsRoot: string | null;
  readonly checks: readonly CloudVmCheckResult[];
  readonly remediated: readonly CloudVmCheckId[];
  readonly failures: readonly string[];
  readonly systemdActive: boolean;
  readonly rebootVerified: boolean;
  readonly goldenImageReady: boolean;
}

export interface CloudVmSanitizeDeps {
  readonly probeLayout: (host: string) => { readonly platform: RemoteHandPlatform; readonly home: string; readonly remoteSeatsRoot: string };
  readonly checkTailscale: (host: string) => { readonly ok: boolean; readonly detail: string };
  readonly checkOpenRouterKey: (host: string) => { readonly present: boolean };
  readonly pushOpenRouterKey: (host: string) => { readonly ok: boolean; readonly detail: string };
  readonly checkHqSsh: (host: string, hqSsh: string) => { readonly ok: boolean; readonly detail: string };
  readonly provisionHqSsh: (host: string, hqSsh: string) => { readonly ok: boolean; readonly detail: string };
  readonly ensureLinuxDirs: (host: string, remoteHome: string) => { readonly ok: boolean; readonly detail: string };
  readonly checkNodePty: (host: string) => { readonly ok: boolean; readonly detail: string };
  readonly repairNodePty: (host: string) => { readonly ok: boolean; readonly detail: string };
  readonly checkElsSystemd: (host: string, unitName: string) => { readonly active: boolean; readonly enabled: boolean; readonly linger: boolean; readonly detail: string };
  readonly installElsSystemd: (host: string, unitName: string, unitBody: string) => { readonly ok: boolean; readonly detail: string };
  readonly verifyRebootAutoStart?: (host: string, unitName: string) => { readonly ok: boolean; readonly detail: string };
  readonly checkSourceTree?: (host: string) => { readonly ok: boolean; readonly detail: string };
  readonly prepareSourceTree?: (host: string) => { readonly ok: boolean; readonly detail: string };
}

/** Never leak raw secret strings into readiness reports or failure details. */
function redactSecrets(text: string): string {
  return text
    .replace(/sk-or-v1-[a-zA-Z0-9_-]+/g, '[REDACTED_OR_KEY]')
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[REDACTED_PRIVATE_KEY]')
    .replace(/(OPENROUTER_API_KEY|API_KEY|TOKEN|SECRET)=[^\s'"]+/gi, '$1=[REDACTED]');
}

/**
 * Guardian sanitize readiness step for a Linux cloud VM.
 * Verifies & remediates all 5 CLOUD-VM-HAND-READY blockers (fail-closed if any required check remains red).
 */
export function sanitizeCloudVmHost(
  host: string,
  opts: { readonly hqSsh: string; readonly policy?: CloudVmHandReadyPolicy },
  deps: CloudVmSanitizeDeps,
): CloudVmReadinessReport {
  if (!HOST_RE.test(host)) throw new Error(`cloud-vm sanitize: invalid host ${host}`);
  const policy = opts.policy ?? loadCloudVmHandReadyPolicy();
  const checks: CloudVmCheckResult[] = [];
  const remediated: CloudVmCheckId[] = [];
  const failures: string[] = [];

  // 1. Tailscale connectivity (fail-closed if logged out, e.g. logged-out cloud node)
  const ts = deps.checkTailscale(host);
  checks.push({ id: 'tailscale_online', ok: ts.ok, remediated: false, detail: redactSecrets(ts.detail) });
  if (!ts.ok) failures.push('tailscale-logged-out');

  // 2. Remote Linux layout & home path (refuse macOS /Users/... on Linux)
  let platform: RemoteHandPlatform | 'unknown' = 'unknown';
  let remoteHome: string | null = null;
  let remoteSeatsRoot: string | null = null;
  try {
    const layout = deps.probeLayout(host);
    platform = layout.platform;
    remoteHome = layout.home;
    remoteSeatsRoot = layout.remoteSeatsRoot;
    if (platform === 'linux' && remoteHome.startsWith('/Users/')) {
      checks.push({ id: 'linux_seat_paths', ok: false, remediated: false, detail: 'macos-home-on-linux' });
      failures.push('linux-seat-paths-invalid');
    } else {
      const dirRes = deps.ensureLinuxDirs(host, remoteHome);
      checks.push({ id: 'linux_seat_paths', ok: dirRes.ok, remediated: dirRes.ok, detail: redactSecrets(dirRes.detail) });
      if (dirRes.ok) remediated.push('linux_seat_paths');
      else failures.push('linux-seat-paths-failed');
    }
  } catch (error) {
    checks.push({ id: 'linux_seat_paths', ok: false, remediated: false, detail: redactSecrets(error instanceof Error ? error.message : String(error)) });
    failures.push('linux-layout-probe-failed');
  }

  // 3. OpenRouter static key via encrypted cred-push bundle
  const orCheck = deps.checkOpenRouterKey(host);
  if (orCheck.present) {
    checks.push({ id: 'openrouter_key', ok: true, remediated: false, detail: 'present' });
  } else {
    const pushed = deps.pushOpenRouterKey(host);
    const verified = pushed.ok && deps.checkOpenRouterKey(host).present;
    checks.push({ id: 'openrouter_key', ok: verified, remediated: verified, detail: redactSecrets(pushed.detail) });
    if (verified) remediated.push('openrouter_key');
    else failures.push('openrouter-key-missing');
  }

  // 4. VM -> HQ SSH key for `.hq-bin/eln` federation wrappers
  const sshCheck = deps.checkHqSsh(host, opts.hqSsh);
  if (sshCheck.ok) {
    checks.push({ id: 'hq_ssh_key', ok: true, remediated: false, detail: redactSecrets(sshCheck.detail) });
  } else {
    const prov = deps.provisionHqSsh(host, opts.hqSsh);
    const verified = prov.ok && deps.checkHqSsh(host, opts.hqSsh).ok;
    checks.push({ id: 'hq_ssh_key', ok: verified, remediated: verified, detail: redactSecrets(prov.detail) });
    if (verified) remediated.push('hq_ssh_key');
    else failures.push('hq-ssh-key-missing');
  }

  // 5. Native `node-pty` (install build-essential + rebuild if absent)
  const ptyCheck = deps.checkNodePty(host);
  if (ptyCheck.ok) {
    checks.push({ id: 'node_pty_native', ok: true, remediated: false, detail: redactSecrets(ptyCheck.detail) });
  } else {
    const repaired = deps.repairNodePty(host);
    const verified = repaired.ok && deps.checkNodePty(host).ok;
    checks.push({ id: 'node_pty_native', ok: verified, remediated: verified, detail: redactSecrets(repaired.detail) });
    if (verified) remediated.push('node_pty_native');
    else failures.push('node-pty-unavailable');
  }

  // 6. Persistent `els serve` under `systemd --user` + linger (replaces ephemeral nohup)
  let systemdActive = false;
  let rebootVerified = false;
  const sysCheck = deps.checkElsSystemd(host, policy.systemdUnitName);
  const sysAlreadyOk = sysCheck.active && sysCheck.enabled && (!policy.lingerRequired || sysCheck.linger);
  if (sysAlreadyOk) {
    systemdActive = true;
    checks.push({ id: 'els_systemd_user', ok: true, remediated: false, detail: redactSecrets(sysCheck.detail) });
  } else if (remoteHome && !remoteHome.startsWith('/Users/')) {
    const unitBody = renderElsSystemdUnit({
      remoteHome,
      httpPort: policy.elsHttpPort,
      restart: policy.systemdRestart,
      restartSec: policy.systemdRestartSec,
    });
    const installed = deps.installElsSystemd(host, policy.systemdUnitName, unitBody);
    const after = installed.ok ? deps.checkElsSystemd(host, policy.systemdUnitName) : sysCheck;
    const nowOk = installed.ok && after.active && after.enabled && (!policy.lingerRequired || after.linger);
    systemdActive = nowOk;
    checks.push({ id: 'els_systemd_user', ok: nowOk, remediated: nowOk, detail: redactSecrets(installed.detail) });
    if (nowOk) remediated.push('els_systemd_user');
    else failures.push('els-systemd-not-ready');
  } else {
    checks.push({ id: 'els_systemd_user', ok: false, remediated: false, detail: 'remote-home-unavailable' });
    failures.push('els-systemd-not-ready');
  }

  if (systemdActive && deps.verifyRebootAutoStart) {
    const rb = deps.verifyRebootAutoStart(host, policy.systemdUnitName);
    rebootVerified = rb.ok;
    if (!rb.ok) failures.push('els-reboot-autostart-failed');
  } else if (systemdActive) {
    rebootVerified = true;
  }

  if (policy.requiredChecks.includes('source_tree_fresh')) {
    let measured = deps.checkSourceTree?.(host) ?? { ok: false, detail: 'source-tree-probe-unavailable' };
    let fixed = false;
    if (!measured.ok && platform === 'linux' && deps.prepareSourceTree) {
      const prepared = deps.prepareSourceTree(host);
      if (prepared.ok) {
        measured = deps.checkSourceTree?.(host) ?? { ok: false, detail: 'source-tree-probe-unavailable' };
        fixed = measured.ok;
      } else measured = prepared;
    }
    checks.push({ id: 'source_tree_fresh', ok: measured.ok, remediated: fixed, detail: redactSecrets(measured.detail) });
    if (fixed) remediated.push('source_tree_fresh');
    if (!measured.ok) failures.push('source-tree-not-ready');
  }

  const ready = failures.length === 0 && checks.every(c => c.ok);
  const goldenImageReady = ready && platform === 'linux' && systemdActive && rebootVerified;
  return {
    host,
    ready,
    platform,
    remoteHome,
    remoteSeatsRoot,
    checks,
    remediated,
    failures,
    systemdActive,
    rebootVerified,
    goldenImageReady,
  };
}

/** Open `handsPerVm` remote hand tabs on a verified Linux cloud VM with OpenRouter provider/model defaults. */
export function openCloudVmHands(
  input: {
    readonly host: string;
    readonly seats: readonly string[];
    readonly ws: string;
    readonly hqSeatsRoot: string;
    readonly hqSsh: string;
    readonly elsBin: string;
    readonly timeoutSec: number;
    readonly report: CloudVmReadinessReport;
    readonly policy?: CloudVmHandReadyPolicy;
  },
  deps?: RemoteHandDeps,
): Array<{ readonly seat: string; readonly address: string; readonly pane: string; readonly model: string }> {
  if (!input.report.ready || input.report.platform !== 'linux' || !input.report.remoteSeatsRoot) {
    throw new Error(`cloud-vm open hands refused on ${input.host}: not ready (${input.report.failures.join(', ') || 'unverified'})`);
  }
  const policy = input.policy ?? loadCloudVmHandReadyPolicy();
  const opened: Array<{ readonly seat: string; readonly address: string; readonly pane: string; readonly model: string }> = [];
  for (let i = 0; i < input.seats.length; i++) {
    const seat = input.seats[i]!;
    const model = policy.models[i % policy.models.length] ?? 'openrouter:neon';
    const res = openRemoteHand(
      {
        seat,
        host: input.host,
        ws: input.ws,
        seatsRoot: input.hqSeatsRoot,
        remoteSeatsRoot: input.report.remoteSeatsRoot,
        platform: 'linux',
        hqSsh: input.hqSsh,
        elsBin: input.elsBin,
        timeoutSec: input.timeoutSec,
        provider: policy.provider,
        model,
      },
      deps,
    );
    opened.push({ seat, address: res.address, pane: res.pane, model });
  }
  return opened;
}

export { probeRemoteHostLayout };
