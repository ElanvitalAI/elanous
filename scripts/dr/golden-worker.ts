// Controller side only. The guest receives a shell script, never the controller's credentials.
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadReadinessPolicy, probeScript, judgeReadiness, parseProbe } from '../../src/kit/host-readiness/index.js';
import { laneBlocks, loadReadinessContract } from '../../src/kit/host-readiness/contract.js';
import { loadCloudVmHandReadyPolicy, loadSourceTreePolicy } from '../../src/kit/remote-hand/cloud-vm-ready.js';
import { DEFAULT_HQ_REPO_SEGMENTS, DEFAULT_SEAT_STATE_SEGMENTS } from '../../src/kit/resource-facts/defaults.js';
import { loadSpotPolicy } from '../../src/res-graphs/spot-workers.js';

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

export function workerSetup(staged: string) {
  const ranges = JSON.parse(readFileSync(join(import.meta.dir, '../../package.json'), 'utf8')).elanousOptionalIntegrations;
  const packages = policy.native.map(m => quote(ranges[m] ? m + '@' + ranges[m] : m));
  return [
    'set -eo pipefail', 'cd "$HOME"', 'export PATH="$HOME/.bun/bin:$HOME/.local/bin:$PATH"',
    ...tools.map(f => `install -Dm755 <(printf %s ${readFileSync(join(staged, f)).toString('base64')} | base64 -d) "$HOME/${f}"`),
    'if ! command -v gh >/dev/null; then sudo -n apt-get update -qq; sudo -n apt-get install -y gh; fi',
    'command -v codex >/dev/null || { mkdir -p "$HOME/.local"; bun install -g @openai/codex; }',
    `[ -z "$GOLDEN_BUILDER" ] && [ -n "$(git config --global user.name)" ] || git config --global user.name ${quote(identity!.name)}`,
    `[ -z "$GOLDEN_BUILDER" ] && [ -n "$(git config --global user.email)" ] || git config --global user.email ${quote(identity!.email)}`,
    compilerSetup(),
    `M="$HOME/${mirror}"; S="$HOME/${source.checkout}"; A="$HOME/${ready}"`,
    'mkdir -p "$(dirname "$M")" "$(dirname "$S")" "$(dirname "$A")"',
    `[ -d "$M" ] || git clone --bare ${source.origin} "$M"`,
    'full(){ if [ "$(git -C "$1" rev-parse --is-shallow-repository)" = true ]; then git -C "$1" fetch --unshallow origin main; fi; }',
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
  ].join('\n');
}

export function verifyWorker(output: string, tip: number, version: string, now = Date.now()) {
  const p = parseProbe(output);
  const contract = loadReadinessContract();
  if (!(tip > 0) || !Number.isFinite(tip)) throw Error('Missing origin/main tip');
  const row = judgeReadiness(p, policy, Math.abs(now / 1000 - Number(p.epoch)), tip,
    { hqVersion: version, maxPatchLag: contract.maxPatchLag });
  const failed = [...row.failed];
  for (const action of ['gate-pregate', 'test-shard', 'fleet-goal', 'hand-tab']) {
    const lane = contract.placement?.actions[action]?.runtime;
    if (!lane || !contract.lanes.has(lane)) throw Error('Missing readiness lane for ' + action);
    // The image has no pool assignment or dispatch peer until registration.
    const lanes = new Map([[lane, new Set([...contract.lanes.get(lane)!].filter(id => !contract.registryChecks?.has(id)))]]);
    const why = laneBlocks(row, lane, { ...contract, lanes });
    if (why) failed.push(why);
  }
  if (p.git_name !== identity!.name || p.git_email !== identity!.email) failed.push('capsule identity');
  if (p.worker_layout !== 'ok') failed.push('worker layout');
  if (failed.length) throw Error('Golden verification failed: ' + failed.join(', '));
}

if (import.meta.main) {
  const [, , mode, arg, version] = process.argv;
  switch (mode) {
    case 'stage':
      for (const file of tools) {
        const dest = join(arg!, file);
        mkdirSync(dirname(dest), { recursive: true });
        copyFileSync(join(process.env.ELANOUS_SEAT_STATE || join(process.env.HOME!, seat), file.slice(seat.length)), dest);
      }
      break;
    case 'setup': console.log(workerSetup(arg!)); break;
    case 'probe': console.log(workerProbe()); break;
    case 'user': console.log(spot.providers.gcp.user); break;
    case 'join': console.log(spot.providers.joinKeySecret, spot.providers.tailnetTag); break;
    case 'verify': verifyWorker(await Bun.stdin.text(), Number(arg), version!); break;
    default: throw Error('Unknown golden worker command');
  }
}
