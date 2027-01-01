// Controller side only. The guest receives a shell script, never the controller's credentials.
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { serverBunPolicy, serverBunShell } from '../../src/kit/server-bun/index.js';
import { loadReadinessPolicy, READINESS_CHECKS, probeScript, judgeReadiness, parseProbe } from '../../src/kit/host-readiness/index.js';
import { laneBlocks, loadReadinessContract } from '../../src/kit/host-readiness/contract.js';
import { loadCloudVmHandReadyPolicy, loadSourceTreePolicy } from '../../src/kit/remote-hand/cloud-vm-ready.js';
import { loadReviewHostCapsPolicy, newServerCoresPerSlot } from '../../src/kit/review-host-caps/index.js';
import { DEFAULT_HQ_REPO_SEGMENTS, DEFAULT_SEAT_STATE_SEGMENTS } from '../../src/kit/resource-facts/defaults.js';
import { loadSpotPolicy } from '../../src/res-graphs/spot-workers.js';
import { loadHandSpawnPolicy } from '../../src/kit/hand-spawn/policy.js';
import { STATIC_TOOLS, staticToolBinDir } from '../../src/cli/doctor-static-tools.js';

const policy = loadReadinessPolicy();
const source = loadSourceTreePolicy();
const spot = loadSpotPolicy();
const mirror = DEFAULT_HQ_REPO_SEGMENTS.join('/');
const seat = DEFAULT_SEAT_STATE_SEGMENTS.join('/') + '/';
const tools = policy.gateRuntimeFiles.filter(f => f.startsWith(seat));
const ready = spot.onboard.catchupSourceDir;
const identity = spot.onboard.gitIdentity;
if (!ready || !/^[\w-]+(?:\/[\w-]+)*$/.test(ready) || !identity || tools.length < 2) throw Error('Incomplete worker policy');
const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";

// GOLDEN-WORKER-COMPILER: node-pty has no Linux binary and is built on the machine. The HQ image has no compiler, so every bake since
// the worker step was added stopped here with «not found: make» (12-22, three of three).
export function compilerSetup(packages: readonly string[] = loadCloudVmHandReadyPolicy().goldenImagePackages) {
  return `if ! { command -v make && command -v g++ && command -v python3; } >/dev/null; then sudo -n apt-get update -qq; sudo -n DEBIAN_FRONTEND=noninteractive apt-get install -y ${packages.map(quote).join(' ')}; fi`;
}

/** Retire only the known image copy, after a current replacement is available. */
export function workerCodexSetup() {
  const minimum = loadHandSpawnPolicy().codex.pinVersion;
  const baked = STATIC_TOOLS.codex.version;
  if (!/^\d+\.\d+\.\d+$/.test(minimum) || !/^\d+\.\d+\.\d+$/.test(baked)) throw Error('Invalid Codex policy version');
  return [
    `minimum=${quote(minimum)}; baked=${quote(baked)}`,
    `if [ -n "\${ELANOUS_INSTALL_PREFIX:-}" ]; then bin="${staticToolBinDir({ ELANOUS_INSTALL_PREFIX: '$ELANOUS_INSTALL_PREFIX' }, '$HOME')}"`,
    `elif [ -n "\${XDG_DATA_HOME:-}" ]; then bin="${staticToolBinDir({ XDG_DATA_HOME: '$XDG_DATA_HOME' }, '$HOME')}"`,
    `else bin="${staticToolBinDir({}, '$HOME')}"; fi`,
    'old="$bin/codex"',
    // Exclude only the image directory from the lookup; preserve the rest of the caller's PATH.
    'other=$(printf "%s" "$PATH" | tr ":" "\n" | while IFS= read -r dir; do if [ -n "$dir" ] && [ "$dir" != "$bin" ]; then printf "%s:" "$dir"; fi; done)',
    'version() { local output; output=$("$1" --version 2>/dev/null) || return 1; [[ "$output" =~ ^codex-cli\\ ([0-9]+\\.[0-9]+\\.[0-9]+)$ ]] || return 1; printf "%s\\n" "${BASH_REMATCH[1]}"; }',
    'enough() { [ -n "$1" ] && [ "$(printf "%s\n%s\n" "$minimum" "$1" | sort -V | head -n 1)" = "$minimum" ]; }',
    'image_version=$(version "$old" || true); if ! enough "$image_version"; then',
    'other=${other%:}; candidate=$(PATH="$other" command -v codex || true); current=""',
    '[ -z "$candidate" ] || current=$(version "$candidate")',
    'if ! enough "$current"; then bun install -g "@openai/codex@$minimum"; candidate="$HOME/.bun/bin/codex"; current=$(version "$candidate"); enough "$current" || { echo "Codex install did not produce the required version" >&2; exit 1; }; fi',
    // Preserve an unknown or independently installed executable and refuse to claim success.
    'if [ -e "$old" ] || [ -L "$old" ]; then',
    '  if oldversion=$(version "$old"); then',
    '    if [ "$oldversion" = "$baked" ]; then',
    '      backup="$old.image-$baked"; [ -e "$backup" ] || ln "$old" "$backup" || [ -e "$backup" ] || [ ! -e "$old" ] || exit 1',
    '      if cmp -s "$old" "$backup"; then rm -f "$old"; elif [ -e "$old" ]; then echo "Codex backup differs" >&2; exit 1; fi',
    '    else enough "$oldversion" || { echo "Unrecognised Codex in Elanous bin: $oldversion" >&2; exit 1; }; fi',
    '  elif [ -e "$old" ] || [ -L "$old" ]; then echo "Cannot measure image Codex" >&2; exit 1; fi',
    'fi',
    'fi',
    'hash -r',
    'selected=$(command -v codex); actual=$(version "$selected"); enough "$actual" || { echo "PATH Codex is below the required version" >&2; exit 1; }',
  ].join('\n');
}

/** SLOTS-FROM-SERVER-SIZE: how many heavy checks run at once here, from this machine's cores and not from HQ's own number. */
export function reviewSlotSetup(p = loadReviewHostCapsPolicy(), cores = newServerCoresPerSlot()) {
  const file = tools.find(f => f.endsWith('/heavy-slot-review-cap.txt'));
  if (!file) throw Error('Incomplete worker policy');
  return `n=$(( $(getconf _NPROCESSORS_ONLN) / ${cores} )); [ "$n" -ge ${p.minCap} ] || n=${p.minCap}; [ "$n" -le ${p.maxCap} ] || n=${p.maxCap}; printf %s "$n" > "$HOME/${file}"`;
}

/** Only in the image, never on a machine at work: the scene tools, the servers' Bun, and one installed version (12-23: the image carried 60). */
export function builderSetup(p = parse(readFileSync(join(import.meta.dir, '../../graphs/policies/guardian-daily-golden.yaml'), 'utf8')) as { golden_roles: { role: string; scene_tools?: { playwright: string; pwsh: Pinned; typst: Pinned } }[] }) {
  const t = p.golden_roles.find(r => r.role === 'hq')?.scene_tools;
  if (!t || !/^\d+\.\d+\.\d+$/.test(t.playwright) || [t.pwsh, t.typst].some(x => !/^\d+\.\d+\.\d+$/.test(x.version) || !/^[0-9a-f]{64}$/.test(x.sha256))) throw Error('Incomplete scene_tools in guardian-daily-golden.yaml');
  const get = (url: string, sum: string, file: string) => `curl -fsSL --max-time 300 -o "$T/${file}" ${quote(url)}; echo "${sum}  $T/${file}" | sha256sum -c --quiet -`;
  return [
    'T=$(mktemp -d)',
    get(`https://github.com/PowerShell/PowerShell/releases/download/v${t.pwsh.version}/powershell-${t.pwsh.version}-linux-x64.tar.gz`, t.pwsh.sha256, 'pwsh.tgz'),
    'sudo -n mkdir -p /opt/pwsh; sudo -n tar -xzf "$T/pwsh.tgz" -C /opt/pwsh; sudo -n chmod 755 /opt/pwsh/pwsh; sudo -n ln -sfn /opt/pwsh/pwsh /usr/local/bin/pwsh',
    get(`https://github.com/typst/typst/releases/download/v${t.typst.version}/typst-x86_64-unknown-linux-musl.tar.xz`, t.typst.sha256, 'typst.txz'),
    'tar -xJf "$T/typst.txz" -C "$T"; sudo -n install -m 755 "$T/typst-x86_64-unknown-linux-musl/typst" /usr/local/bin/typst',
    `npx --yes playwright@${t.playwright} install --with-deps chromium`,
    'chrome=$(find "$HOME/.cache/ms-playwright" -type f -name chrome -path "*chromium-*" | head -n 1); test -x "$chrome"; sudo -n ln -sfn "$chrome" /usr/local/bin/chromium',
    // Asked for by video and desktop scenes (12-23). The desktop has no lockfile, and none may be written into the checkout.
    'sudo -n DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ffmpeg',
    '(cd "$S/apps/pwa" && bun install --frozen-lockfile); (cd "$S/apps/desktop" && bun install --no-save --ignore-scripts); test -z "$(git -C "$S" status --porcelain)"',
    'pwsh -NoLogo -NoProfile -Command exit; typst --version >/dev/null; chromium --version; ffmpeg -version >/dev/null; ffprobe -version >/dev/null',
    'I="$HOME/.local/share/elanous"; live=$(readlink -f "$I/current"); case "$live" in "$I"/versions/*) ;; *) echo "Unknown install layout: $live" >&2; exit 1;; esac',
    `(cd "$live/node_modules/elanous" && bun src/kit/server-bun/index.ts); test "$("$HOME/.bun/bin/bun" --version)" = ${quote(serverBunPolicy().version)}`,
    'find "$I/versions" -mindepth 1 -maxdepth 1 ! -path "$live" -exec rm -rf {} +; eln --version',
    'rm -rf "$T" "$HOME/.bun/install/cache" "$HOME/.npm"',
    'echo "IMAGE-TOOLS ok"',
  ].join('\n');
}
interface Pinned { version: string; sha256: string }

export function workerSetup(staged: string) {
  const ranges = JSON.parse(readFileSync(join(import.meta.dir, '../../package.json'), 'utf8')).elanousOptionalIntegrations;
  const packages = policy.native.map(m => quote(ranges[m] ? m + '@' + ranges[m] : m));
  return [
    'set -eo pipefail', 'cd "$HOME"', 'export PATH="$HOME/.bun/bin:$HOME/.local/bin:$PATH"',
    ...tools.map(f => `install -Dm755 <(printf %s ${readFileSync(join(staged, f)).toString('base64')} | base64 -d) "$HOME/${f}"`),
    reviewSlotSetup(),
    'if ! command -v gh >/dev/null; then sudo -n apt-get update -qq; sudo -n apt-get install -y gh; fi',
    workerCodexSetup(),
    `[ -z "$GOLDEN_BUILDER" ] && [ -n "$(git config --global user.name)" ] || git config --global user.name ${quote(identity!.name)}`,
    `[ -z "$GOLDEN_BUILDER" ] && [ -n "$(git config --global user.email)" ] || git config --global user.email ${quote(identity!.email)}`,
    compilerSetup(),
    `M="$HOME/${mirror}"; S="$HOME/${source.checkout}"; A="$HOME/${ready}"`,
    'mkdir -p "$(dirname "$M")" "$(dirname "$S")" "$(dirname "$A")"',
    `[ -d "$M" ] || git clone --bare ${source.origin} "$M"`,
    // A line in .git/shallow whose commit is gone makes `fetch --unshallow` stop (12-23: every x86 spot).
    'full(){ if [ "$(git -C "$1" rev-parse --is-shallow-repository)" = true ]; then f=$(git -C "$1" rev-parse --path-format=absolute --git-path shallow); while read -r c; do git -C "$1" cat-file -e "$c" 2>/dev/null && echo "$c" || true; done < "$f" > "$f.kept"; if [ -s "$f.kept" ]; then mv "$f.kept" "$f"; git -C "$1" fetch --unshallow origin main; else rm "$f.kept" "$f"; git -C "$1" fetch origin main; fi; fi; }',
    'full "$M"',
    'test -d "$HOME/mirror/elanous-agent.git" || git clone -q --bare "$M" "$HOME/mirror/elanous-agent.git"',
    'test "$(git -C "$M" rev-parse --is-shallow-repository)" = false',
    'git -C "$M" show-ref --verify --quiet refs/remotes/origin/main || git -C "$M" update-ref refs/remotes/origin/main "$(git -C "$M" rev-parse --verify refs/heads/main)"',
    'if [ ! -e "$S" ]; then',
    '  git clone --branch main "$M" "$S"',
    `  git -C "$S" remote set-url origin ${source.origin}`,
    '  touch "$S/.git/elanous-source-tree-managed"',
    'fi',
    'cd "$S"; test -f .git/elanous-source-tree-managed; full "$S"',
    `test "$(git config remote.origin.url)" = ${source.origin}`,
    'test "$(git rev-parse --is-shallow-repository)" = false',
    // The pinned, checksum-verified Bun first. A machine that keeps another one is set up to its end: the readiness check closes it and repairs it.
    `( ${serverBunShell(serverBunPolicy())}\n) || echo 'server Bun: not the pinned one'`,
    'bun install --frozen-lockfile',
    `bun add --no-save --trust ${packages.join(' ')}`,
    `sha256sum ${source.lockFile} | cut -d' ' -f1 > ${source.installStamp}`,
    '[ -e "$A" ] || ln -s "$S" "$A"',
    'full "$A"',
    'test "$(git -C "$A" rev-parse --is-inside-work-tree)" = true',
    'if [ ! -s "$HOME/.local/share/elanous/current/node_modules/elanous/apps/pwa/out/index.html" ]; then',
    '  (cd apps/pwa && bun install --frozen-lockfile)',
    '  bun bin/elanous.mjs nexus build',
    '  ELANOUS_ACTOR=GUARDIAN ELANOUS_INSTALL_INTERACTIVE=1 ELANOUS_INSTALL_ANSWER=y ELANOUS_INSTALL_SETUP_EXEC=/usr/bin/true eln self-update --from "$S" --dev',
    'fi',
    'if [ -n "${GOLDEN_BUILDER:-}" ]; then',
    builderSetup(),
    'fi',
  ].join('\n');
}

export function workerProbe() {
  return [
    'cd "$HOME" || exit 1; export PATH="$HOME/.local/bin:$PATH"', probeScript(policy),
    `S="$HOME/${source.checkout}"`,
    `for d in "$S" "$HOME/${ready}" "$HOME/${mirror}"; do test "$(git -C "$d" rev-parse --is-shallow-repository)" = false || exit 1; done`,
    `test "$(git -C "$HOME/${ready}" rev-parse --is-inside-work-tree)" = true || exit 1`,
    `git -C "$HOME/${mirror}" rev-parse --verify refs/heads/main >/dev/null || exit 1`,
    'test -f "$S/.git/elanous-source-tree-managed" && test -x "$S/node_modules/.bin/tsc" || exit 1',
    `test "$(git -C "$S" config remote.origin.url)" = ${source.origin} || exit 1`,
    `test "$(sha256sum "$S/${source.lockFile}" | cut -d' ' -f1)" = "$(cat "$S/${source.installStamp}")" || exit 1`,
    'test -s "$HOME/.local/share/elanous/current/node_modules/elanous/apps/pwa/out/index.html" || exit 1',
    ...policy.gateRuntimeFiles.map(f => `test -x "$HOME/${f}" && test -s "$HOME/${f}" || exit 1`),
    'echo worker_layout=ok',
    // The check every new worker gets, with its own list of names. An image that carries a login would hand it to each machine made from it.
    `l=$(echo ${Buffer.from(readFileSync(join(import.meta.dir, '../res/spot-logins.sh'), 'utf8')).toString('base64')} | base64 -d | bash -s -- "$S") || l='LOGINS unread'; echo "logins=$(printf '%s' "$l" | tr '\\n' ';')"`,
  ].join('\n');
}

/** What was asked of the image and what it answered. The image gets its family name, the only way to be bought, when nothing failed. */
export interface ImageChecks { readonly at: string; readonly version: string; readonly failed: readonly string[]; readonly checks: readonly { id: string; ok: boolean; value: string }[] }

export function checkImage(output: string, tip: number, version: string, now = Date.now()): ImageChecks {
  const p = parseProbe(output);
  const contract = loadReadinessContract();
  if (!(tip > 0) || !Number.isFinite(tip)) throw Error('Missing origin/main tip');
  // An image is no server at work: what is asked of it counts from the first one on, not after two servers passed it.
  const asked = { ...policy, required: new Set([...policy.required, ...READINESS_CHECKS.filter(id => policy.when?.[id]?.includes('bake'))]) };
  const row = judgeReadiness(p, asked, Math.abs(now / 1000 - Number(p.epoch)), tip,
    { hqVersion: version, maxPatchLag: contract.maxPatchLag, mirrorMaxMainAgeS: contract.mirrorMaxMainAgeS }, 'bake');
  const failed: string[] = [...row.failed];
  const sceneTools = ['typst', 'pwsh'] as const;
  for (const tool of sceneTools) if (row.toolchain?.tools[tool] !== true) failed.push(`scene tool: ${tool}`);
  for (const action of ['gate-pregate', 'test-shard', 'fleet-goal', 'hand-tab']) {
    const lane = contract.placement?.actions[action]?.runtime;
    if (!lane || !contract.lanes.has(lane)) throw Error('Missing readiness lane for ' + action);
    // The image has no pool assignment or dispatch peer until registration.
    const lanes = new Map([[lane, new Set([...contract.lanes.get(lane)!].filter(id => !contract.registryChecks?.has(id)))]]);
    const why = laneBlocks(row, lane, { ...contract, lanes });
    // What each check read: «not passed» alone hid for three days that the check had been given no limit.
    if (why) failed.push([why, ...row.checks.filter(c => !c.ok && lanes.get(lane)!.has(c.id)).map(c => `${c.id}: ${c.value}`)].join(' · '));
  }
  if (p.git_name !== identity!.name || p.git_email !== identity!.email) failed.push('capsule identity');
  if (p.worker_layout !== 'ok') failed.push('worker layout');
  if (p.logins !== 'LOGINS none') failed.push(`logins: ${p.logins || 'unread'}`);
  const said = (id: string, ok: boolean, value: string) => ({ id, ok, value });
  return { at: new Date(now).toISOString(), version, failed, checks: [...row.checks.filter(c => c.required).map(c => said(c.id, c.ok, c.value)),
    said('worker_layout', p.worker_layout === 'ok', p.worker_layout || 'unread'), said('no_login', p.logins === 'LOGINS none', p.logins || 'unread')] };
}

export function verifyWorker(output: string, tip: number, version: string, now = Date.now()): ImageChecks {
  const said = checkImage(output, tip, version, now);
  if (said.failed.length) throw Error('Golden verification failed: ' + said.failed.join(', '));
  return said;
}

function stageWorker(dir: string) {
  for (const file of tools) {
    const dest = join(dir, file);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(join(process.env.ELANOUS_SEAT_STATE || join(process.env.HOME!, seat), file.slice(seat.length)), dest);
  }
}

if (import.meta.main) {
  const [, , mode, arg, version] = process.argv;
  switch (mode) {
    case 'stage': stageWorker(arg!); break;
    case 'prepare': {
      stageWorker(arg!);
      const scan = spawnSync('bash', [join(import.meta.dir, 'golden-secret-scan.sh'), arg!], { stdio: ['ignore', 'ignore', 'inherit'] });
      if (scan.status !== 0) throw Error('Worker secret scan failed');
      console.log(workerSetup(arg!));
      break;
    }
    case 'setup': console.log(workerSetup(arg!)); break;
    case 'probe': console.log(workerProbe()); break;
    case 'user': console.log(spot.providers.gcp.user); break;
    case 'join': console.log(spot.providers.joinKeySecret, spot.providers.tailnetTag); break;
    case 'verify': {
      const said = checkImage(await Bun.stdin.text(), Number(arg), version!);
      console.log(JSON.stringify(said));
      if (said.failed.length) { console.error('Golden verification failed: ' + said.failed.join(', ')); process.exitCode = 1; }
      break;
    }
    default: throw Error('Unknown golden worker command');
  }
}
