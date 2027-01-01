// HARVEST-CHECK-LOOKS-AT-THE-COPY-IT-FETCHES — Readiness checks the copy headquarters fetches
// Drives the real sweepHostSync -> probeScript -> parseProbe -> judgeReadiness -> rowFor -> healMeasurements -> capabilityView -> missionPad path
// against fake hosts in ctx.universeRoot, and verifies HQ's liveFetchCheckpoints using its product-constructed <host>:<repo> URL over SSH.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { missionPad } from '../../../kit/fleet-conductor/mission-pad.js';
import { liveFetchCheckpoints } from '../../../kit/fleet-conductor/spot-checkpoint-hq.js';
import { capabilityView, healMeasurements } from '../../../kit/host-readiness/capability.js';
import { judgeReadiness, loadReadinessPolicy, parseProbe, probeScript, type ReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { rowFor, sweepHostSync, type SshResult } from '../../../kit/host-readiness/live.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { hostPathAbsolute } from '../../../worker/host-layout.js';
import { loadSpotCheckpointPolicy, spotCheckpointPolicyPath } from '../../../worker/spot-checkpoint.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const NOW_ISO = '2026-12-23T00:00:00.000Z';
const NOW_MS = Date.parse(NOW_ISO);
const TODAY_HQ_HARVEST_LINE =
  'command -v git-upload-pack >/dev/null 2>&1 && [ -n "$R" ] && git -C "$R" rev-parse --verify -q "HEAD^{commit}" >/dev/null 2>&1 && echo hq_harvest=ok';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-C', cwd, '-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function makeRepo(dir: string, message: string): string {
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'work.txt'), `${message}\n`);
  git(dir, 'add', '.');
  git(dir, 'commit', '-qm', message);
  return git(dir, 'rev-parse', 'HEAD');
}

function makeFakeHost(root: string, name: string, opts: { withUploadPack?: boolean } = {}) {
  const home = join(root, name);
  const binDir = join(root, `${name}-bin`);
  mkdirSync(home, { recursive: true });
  mkdirSync(binDir, { recursive: true });
  for (const dir of ['/bin', '/usr/bin']) {
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir)) {
      if (opts.withUploadPack === false && entry === 'git-upload-pack') continue;
      if (['gh', 'tailscale', 'eln', 'elanous', 'codex'].includes(entry)) continue;
      const dest = join(binDir, entry);
      if (!existsSync(dest)) try { symlinkSync(join(dir, entry), dest); } catch { /* ignore */ }
    }
  }
  for (const tool of ['bun', 'node', 'git', ...(opts.withUploadPack === false ? [] : ['git-upload-pack'])]) {
    const found = Bun.which(tool);
    if (found && !existsSync(join(binDir, tool))) symlinkSync(found, join(binDir, tool));
  }
  // Server without a GitHub login: gh auth status always fails
  writeFileSync(join(binDir, 'gh'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  writeFileSync(join(binDir, 'tailscale'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  writeFileSync(join(binDir, 'eln'), '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "0.5.1-dev.0 abcdef1"; exit 0; fi\nif [ "$1" = "mission" ] && [ "$2" = "--usage" ]; then echo \'{"commands":{"run":{"flags":["--agent <name>"]}}}\'; exit 0; fi\nexit 0\n', { mode: 0o755 });
  writeFileSync(join(binDir, 'elanous'), '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "0.5.1-dev.0 abcdef1"; exit 0; fi\nif [ "$1" = "mission" ] && [ "$2" = "--usage" ]; then echo \'{"commands":{"run":{"flags":["--agent <name>"]}}}\'; exit 0; fi\nexit 0\n', { mode: 0o755 });
  writeFileSync(join(binDir, 'codex'), '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "codex 0.1.0"; exit 0; fi\nexit 0\n', { mode: 0o755 });

  mkdirSync(join(home, '.bun', 'bin'), { recursive: true });
  const bunBin = Bun.which('bun');
  if (bunBin) symlinkSync(bunBin, join(home, '.bun', 'bin', 'bun'));
  const mirrorDir = join(home, '.elanous', 'remote-parent-credentials', 'cli-mirror');
  const codexHome = join(mirrorDir, 'codex-default');
  mkdirSync(join(home, '.codex'), { recursive: true });
  mkdirSync(codexHome, { recursive: true });
  writeFileSync(join(codexHome, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: 'sim-token' } }));
  writeFileSync(join(mirrorDir, 'auth.json'), JSON.stringify({
    providers: {
      'openai-codex': {
        source: 'mirror',
        codexHome,
        tokens: { accessToken: 'sim-token', expiresAt: Date.now() + 3600_000 },
      },
    },
  }));
  writeFileSync(join(home, '.gitconfig'), '[user]\n\tname = Sim\n\temail = sim@example.invalid\n');

  const sourceDir = join(home, 'source', 'elanous-agent');
  const sourceHead = makeRepo(sourceDir, 'other-copy');
  git(sourceDir, 'remote', 'add', 'origin', 'https://example.invalid/elanous-agent.git');
  const repoNodeModules = join(REPO_ROOT, 'node_modules');
  if (existsSync(repoNodeModules)) symlinkSync(repoNodeModules, join(sourceDir, 'node_modules'));

  const host: HostFact = {
    host: 'sim-no-gh',
    health: 'healthy',
    roles: ['hand'],
    tags: ['role:hand'],
    paid: true,
    paidApproved: true,
    hq: false,
    priority: 1,
    ncpu: 8,
    memAvailGb: 16,
    note: null,
    source: 'policy',
    preemptible: false,
  };
  return { home, binDir, sourceDir, sourceHead, host };
}

function runSweep(home: string, binDir: string, host: HostFact, basePolicy: ReadinessPolicy, scriptOverride?: (s: string) => string) {
  const now = new Date(NOW_ISO);
  const policy: ReadinessPolicy = {
    ...basePolicy,
    nodeMinMajor: 18,
    required: new Set(['ssh', 'tailnet', 'bun', 'node', 'git', 'repo', 'disk', 'memory', 'clock']),
    sweep: { ...basePolicy.sweep, pathPrefix: binDir },
  };
  const ssh = (_h: string, script: string, timeoutMs: number): SshResult => {
    const startMs = Date.now();
    const effective = scriptOverride ? scriptOverride(script) : script;
    const r = spawnSync('sh', ['-c', effective], {
      env: { ...process.env, HOME: home, PATH: binDir, SHELL: join(binDir, 'sh'), CODEX_HOME: join(home, '.elanous', 'remote-parent-credentials', 'cli-mirror', 'codex-default') },
      encoding: 'utf8',
      timeout: timeoutMs,
    });
    // Disk capacity is outside this checkout/fetch scenario; give every fake host the policy minimum.
    const stdout = r.status === 0 ? `${r.stdout ?? ''}\nroot_free_kb=${policy.minFreeGb * 1048576}\n` : r.stdout ?? '';
    return { status: r.status, stdout, stderr: r.stderr ?? '', startMs, endMs: Date.now() };
  };
  const res = sweepHostSync({ policy, done: null, now: () => now, tipEpoch: Math.floor(now.getTime() / 1000), role: { hqVersion: '0.5.1-dev.0', maxPatchLag: 1 } }, host, ssh);
  const row = rowFor(res, host, policy, true);
  if (!row) throw new Error(`rowFor returned null for ${host.host}: ${JSON.stringify(res)}`);
  const fact: HostFact = { ...host, readiness: row, capability: healMeasurements(row, null) };
  return { res, row, fact, view: capabilityView(fact, NOW_MS), pad: missionPad(fact, false, null, NOW_MS) };
}

const harvestScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HARVEST-CHECK-LOOKS-AT-THE-COPY-IT-FETCHES',
    title: 'Readiness checks the copy headquarters fetches',
    async run(ctx) {
      const fail = (why: string, x?: unknown) => simWorldFailure(x === undefined ? why : `${why} · ${JSON.stringify(x).slice(0, 500)}`);
      const policy = loadReadinessPolicy();
      const fleetPolicy = loadFleetConductorPolicy();
      const ckPolicy = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(REPO_ROOT));

      // E1 · Another copy (~/source/elanous-agent) is in order, while the copy HQ fetches from (~/fleet-repo) is missing.
      // Uses the actual sweep row -> healMeasurements -> capabilityView -> missionPad (no constructed readiness row).
      const e1 = makeFakeHost(ctx.universeRoot, 'e1-missing');
      const e1Sweep = runSweep(e1.home, e1.binDir, e1.host, policy);
      const e1Harvest = e1Sweep.res.checks.find(c => c.id === 'hq_harvest');
      if (!e1Harvest || e1Harvest.ok !== false || !e1Harvest.value.includes('~/fleet-repo')) {
        return fail('E1 missing fleet-repo did not fail with path in reason', e1Harvest);
      }
      if (e1Sweep.res.checks.find(c => c.id === 'gh_auth')?.ok !== false) {
        return fail('E1 expected host without GitHub login', e1Sweep.res.checks.find(c => c.id === 'gh_auth'));
      }
      if (e1Sweep.view.bundles.includes('B-MISSION') || e1Sweep.pad.door !== 'none') {
        return fail('E1 server without gh_auth and missing fleet-repo must not be ready for mission', { bundles: e1Sweep.view.bundles, pad: e1Sweep.pad });
      }

      // U1 · Two copies differ: ~/source/elanous-agent is in order, ~/fleet-repo is an empty git repo with no commit
      const u1 = makeFakeHost(ctx.universeRoot, 'u1-empty-head');
      mkdirSync(join(u1.home, 'fleet-repo'), { recursive: true });
      git(join(u1.home, 'fleet-repo'), 'init', '-q', '-b', 'main');
      const u1Sweep = runSweep(u1.home, u1.binDir, u1.host, policy);
      const u1Harvest = u1Sweep.res.checks.find(c => c.id === 'hq_harvest');
      if (!u1Harvest || u1Harvest.ok !== false || !u1Harvest.value.includes('~/fleet-repo')) {
        return fail('U1 empty fleet-repo did not fail with path in reason', u1Harvest);
      }
      if (u1Sweep.pad.door !== 'none') {
        return fail('U1 server with empty fleet-repo must not open mission pad', u1Sweep.pad);
      }

      // E2 · One copy for both (~/fleet-repo symlinked to ~/source/elanous-agent): answer is the same as today
      const e2 = makeFakeHost(ctx.universeRoot, 'e2-one-copy');
      symlinkSync(e2.sourceDir, hostPathAbsolute(fleetPolicy.placement.remoteRepo, e2.home));
      const e2Sweep = runSweep(e2.home, e2.binDir, e2.host, policy);
      const todaySweep = runSweep(e2.home, e2.binDir, e2.host, policy, s =>
        s.split('\n').map(l => (l.includes('hq_harvest=') ? TODAY_HQ_HARVEST_LINE : l)).join('\n'),
      );
      const e2Harvest = e2Sweep.res.checks.find(c => c.id === 'hq_harvest');
      const todayHarvest = todaySweep.res.checks.find(c => c.id === 'hq_harvest');
      if (!e2Harvest || JSON.stringify(e2Harvest) !== JSON.stringify(todayHarvest)
        || e2Sweep.res.outcome !== todaySweep.res.outcome
        || JSON.stringify(e2Sweep.view.bundles) !== JSON.stringify(todaySweep.view.bundles)
        || e2Sweep.pad.door !== todaySweep.pad.door) {
        return fail('E2 one-copy answer differed from today', { e2Harvest, todayHarvest, e2Outcome: e2Sweep.res.outcome, todayOutcome: todaySweep.res.outcome, e2Pad: e2Sweep.pad, todayPad: todaySweep.pad });
      }

      // C1 · Server without a GitHub login: readiness and HQ liveFetchCheckpoints both read the same product-selected path
      // (sim-no-gh:fleet-repo, no scene-supplied url) via git-upload-pack.
      const c1 = makeFakeHost(ctx.universeRoot, 'c1-same-path-and-way');
      const c1Fleet = hostPathAbsolute(fleetPolicy.placement.remoteRepo, c1.home);
      const c1Head = makeRepo(c1Fleet, 'harvest-copy');
      git(c1.sourceDir, 'update-ref', `${ckPolicy.capsule.refPrefix}G-OTHER`, c1.sourceHead);
      git(c1Fleet, 'update-ref', `${ckPolicy.capsule.refPrefix}G-HARVEST`, c1Head);
      const c1Sweep = runSweep(c1.home, c1.binDir, c1.host, policy);
      if (c1Sweep.res.checks.find(c => c.id === 'gh_auth')?.ok !== false || c1Sweep.res.passed?.includes('gh_auth')) {
        return fail('C1 expected server without GitHub login', c1Sweep.res.checks.find(c => c.id === 'gh_auth'));
      }
      if (c1Sweep.res.checks.find(c => c.id === 'hq_harvest')?.ok !== true || c1Sweep.pad.door !== 'native') {
        return fail('C1 readiness did not open native door via hq_harvest', { harvest: c1Sweep.res.checks.find(c => c.id === 'hq_harvest'), pad: c1Sweep.pad, bMission: c1Sweep.view.bundleStatus['B-MISSION'], failed: c1Sweep.res.failed, passed: c1Sweep.res.passed });
      }
      const c1Hop = join(ctx.universeRoot, 'c1-ssh');
      writeFileSync(c1Hop, `#!/bin/sh\nfor arg do last=$arg; done\ncd "${c1.home}" && HOME="${c1.home}" PATH="${c1.binDir}" exec sh -c "$last"\n`, { mode: 0o700 });
      const fetched = liveFetchCheckpoints('sim-no-gh', {
        policy: { ...ckPolicy, hq: { ...ckPolicy.hq, gitSsh: c1Hop } },
        storeAbs: join(ctx.universeRoot, 'hq-store'),
        objectsFromAbs: c1Fleet,
        remoteRepo: fleetPolicy.placement.remoteRepo,
      });
      if (!fetched.ok || fetched.refs.length !== 1 || fetched.refs[0]?.goal !== 'G-HARVEST' || fetched.refs[0]?.head !== c1Head) {
        return fail('C1 HQ liveFetchCheckpoints did not fetch exclusively from the checked fleet-repo copy', fetched);
      }

      // C1b · Same way (git-upload-pack): when git-upload-pack is absent from PATH, both readiness and HQ fetch fail
      const noPack = makeFakeHost(ctx.universeRoot, 'c1-no-upload-pack', { withUploadPack: false });
      const noPackFleet = hostPathAbsolute(fleetPolicy.placement.remoteRepo, noPack.home);
      const noPackHead = makeRepo(noPackFleet, 'no-pack-copy');
      git(noPackFleet, 'update-ref', `${ckPolicy.capsule.refPrefix}G-NOPACK`, noPackHead);
      const noPackSweep = runSweep(noPack.home, noPack.binDir, noPack.host, policy);
      const noPackCheck = noPackSweep.res.checks.find(c => c.id === 'hq_harvest');
      const noPackHop = join(ctx.universeRoot, 'nopack-ssh');
      writeFileSync(noPackHop, `#!/bin/sh\nfor arg do last=$arg; done\ncd "${noPack.home}" && HOME="${noPack.home}" PATH="${noPack.binDir}" exec sh -c "$last"\n`, { mode: 0o700 });
      const noPackFetch = liveFetchCheckpoints('sim-no-gh', {
        policy: { ...ckPolicy, hq: { ...ckPolicy.hq, gitSsh: noPackHop } },
        storeAbs: join(ctx.universeRoot, 'hq-store-nopack'),
        objectsFromAbs: noPackFleet,
        remoteRepo: fleetPolicy.placement.remoteRepo,
      });
      if (!noPackCheck || noPackCheck.ok !== false || !noPackCheck.value.includes('~/fleet-repo') || noPackFetch.ok !== false) {
        return fail('C1 missing git-upload-pack must fail both readiness and HQ fetch', { noPackCheck, noPackFetch });
      }

      // Keep parseProbe + probeScript referenced so direct unit helpers stay exercised
      const directCheck = judgeReadiness(parseProbe(probeScript(policy)), policy, 0).checks.find(c => c.id === 'hq_harvest');
      if (!directCheck) return fail('direct probe check missing hq_harvest');

      ctx.recorder.event('harvest-check:verified', {
        e1: e1Harvest.value,
        u1: u1Harvest.value,
        e2: e2Harvest.value,
        c1Head,
        noPack: noPackCheck.value,
      });
      return { ok: true };
    },
  },
];

export const repairSimWorldScenarios: readonly SimWorldScenario[] = [
  { ...harvestScenarios[0]!, id: 'GOAL-LAND-REPAIR-66295-PROOF' },
];
export const simWorldScenarios: readonly SimWorldScenario[] = [...harvestScenarios, ...repairSimWorldScenarios];
