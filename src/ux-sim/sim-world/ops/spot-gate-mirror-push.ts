// SPOT-GATE-MIRROR-PUSH — role:gate/test readiness requires the gate mirror; hosts without it get no gate/shard work.
// Drives the REAL gate_mirror probe (kit/host-readiness resource-probes · a real shell ⊕ real git in a sandbox HOME), the REAL
// admission under the SHIPPED readiness policy, desk dispatch, train shard execution, and a real `git push` to the mirror path.
// Fakes = the machines (sandbox HOMEs) only. Expected values are literals.
//   U1  synthetic role:test host, no mirror → probe fails → out of tsc (shard) and pregate/full-gate · push to it = rc 128
//   E1a empty bare mirror (no refs/heads/main) → still not-ready for those lanes · seeded with main → probe ok → admitted · push rc 0
//   E1b hand-only host without a mirror → still admitted to hand-placement (outside the gate lanes)
//   D   actual desk assignments and shard command targets contain only the seeded host.
//   M1  mutation: the typecheck kind without gate_mirror → the mirror-less role:test host would be admitted to tsc
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadReadinessContract, parseReadinessContract, readinessContractPath } from '../../../kit/host-readiness/contract.js';
import { loadReadinessPolicy, readinessBlocks, type ReadinessHostFact, type ReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { dispatchOnce, fileDeskStore, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import { livePaths, loadLandTrainPolicyFile, runShard } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { gatePlacement } from '../../../kit/gate-desk/placement.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { resourceProbes } from '../../../kit/host-readiness/resource-probes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const GATE_LANES = ['pregate', 'full-gate', 'tsc'] as const;
const BASE_PASSED = ['base', 'gate_runtime', 'gate_role', 'pty_spawn', 'root_disk', 'data_disk', 'unheld', 'tailnet_name',
  'work_tree', 'git_identity', 'gh', 'codex', 'eln_version', 'impl_role', 'worker_identity'];

function git(home: string, args: string[], cwd?: string) {
  const env = { ...process.env, HOME: home, GIT_CONFIG_GLOBAL: join(home, '.gitconfig'), GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@example.invalid', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@example.invalid', GIT_TERMINAL_PROMPT: '0' };
  return spawnSync('git', args, { cwd, env, encoding: 'utf8' });
}

type MirrorState = 'none' | 'empty' | 'seeded';
function machine(root: string, state: MirrorState) {
  const home = mkdtempSync(join(root, `home-${state}-`));
  const repo = join(home, 'source', 'elanous-agent'); mkdirSync(repo, { recursive: true });
  git(home, ['init', '-q', '-b', 'main', repo]);
  git(home, ['commit', '-q', '--allow-empty', '-m', 'sim'], repo);
  const mirror = join(home, 'mirror', 'elanous-agent.git');
  if (state !== 'none') { mkdirSync(join(home, 'mirror'), { recursive: true }); git(home, ['init', '-q', '--bare', mirror]); }
  if (state === 'seeded') git(home, ['push', '-q', mirror, 'main:refs/heads/main'], repo);
  return { home, repo, mirror };
}

/** The real gate_mirror probe line, run by a real shell in the machine's HOME. */
function probeMirror(m: { home: string; repo: string }): boolean {
  const script = resourceProbes.find(s => s.includes('echo gate_mirror=ok'))!;
  const env = { ...process.env, HOME: m.home, R: m.repo, GIT_CONFIG_GLOBAL: join(m.home, '.gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
  const out = spawnSync('sh', ['-c', script], { env, encoding: 'utf8' });
  return out.stdout.split('\n').includes('gate_mirror=ok');
}

/** What the desk does: push the job commit to the host's gate mirror (rc 128 when the mirror is missing). */
function pushRc(m: { home: string; repo: string; mirror: string }): number {
  return git(m.home, ['push', '-q', m.mirror, 'HEAD:refs/elanous/job/sim'], m.repo).status ?? -1;
}

function fact(host: string, mirrorOk: boolean): ReadinessHostFact {
  return { host, readiness: { verdict: 'ready', at: new Date().toISOString(), failed: [], passed: [...BASE_PASSED, ...(mirrorOk ? ['gate_mirror'] : [])] } };
}

export async function gateMirrorScene(root: string) {
  const policy: ReadinessPolicy = loadReadinessPolicy();
  const contract = loadReadinessContract();
  const text = readFileSync(readinessContractPath(), 'utf8');
  const mutantText = text.replace(/typecheck: \{ enforced: true, requires: \[base, gate_mirror, pty_spawn\]/u, 'typecheck: { enforced: true, requires: [base, pty_spawn]')
    .replace(/(local-mac-gate|spot-shard): \{ enforced: true, requires: \[([^\]]*)\]/gu, (_s, k: string, r: string) => `${k}: { enforced: true, requires: [${r.split(', ').filter(x => x !== 'gate_mirror').join(', ')}]`)
    .replace(/(pregate|full-gate): \[base, ([^\]]*)gate_mirror, /gu, '$1: [base, $2');
  const mutant = parseReadinessContract(mutantText).contract;
  const lanes = (f: ReadinessHostFact, c = contract) => Object.fromEntries([...GATE_LANES, 'hand-placement'].map(l => [l, readinessBlocks(f, l, policy, null, c)]));
  const hosts = (['none', 'empty', 'seeded'] as const).map(state => {
    const m = machine(root, state);
    const probe = probeMirror(m);
    const f = fact(`sim-${state}`, probe);
    return { state, probe, push: pushRc(m), lanes: lanes(f), m, f };
  });
  // E1a: seed the empty mirror (main only) → the next readiness admits it
  const empty = hosts[1]!;
  git(empty.m.home, ['push', '-q', empty.m.mirror, 'main:refs/heads/main'], empty.m.repo);
  const seededProbe = probeMirror(empty.m);
  const afterSeed = lanes(fact('sim-empty', seededProbe));
  const now = Date.now();
  const facts = hosts.map(({ f, state }) => ({ ...f, ...(state === 'none' ? { preemptible: true, paid: true, paidApproved: true } : {}), roles: ['gate', 'test'], hq: false,
    health: 'healthy', priority: 0, ncpu: 32, loadAt: new Date(now).toISOString(), load1: 0, memAvailGb: 256,
    diskFreeMb: 65536, note: null, source: 'ledger', capability: healMeasurements(f.readiness!, null) })) as HostFact[];
  const place = gatePlacement(now, { event() {} }, root, { slots: null, facts, evidence: facts });
  const dispatched = Object.fromEntries(GATE_LANES.map(purpose => [purpose,
    place({ purpose, kind: purpose, candidates: facts.map(f => ({ host: f.host })) })]));
  const desk = fileDeskStore(join(root, 'desk'), () => now);
  const kinds = parseJobKinds(readFileSync('graphs/policies/job-kinds.yaml', 'utf8'));
  submit(desk, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: '1', head: 'a'.repeat(40) } }, now);
  const report = dispatchOnce(desk, kinds, { nowMs: now, runnerHost: 'sim-desk', alive: () => true, kill() {},
    launch: () => 1, registryHosts: () => new Set(facts.map(f => f.host)),
    room: () => facts.map(f => ({ host: f.host, free: 1 })), place });
  const shardHosts: string[] = [];
  const paths = { ...livePaths(), stateRoot: root, ledgerFile: join(root, 'train') };
  const shard = await runShard(paths, parseLandTrainPolicy(loadLandTrainPolicyFile()), 'tsc',
    { host: facts[0]!.host, spot: false }, 'head', 'main', [], undefined, undefined,
    { resources: { facts, ranked: facts.map(f => f.host), slots: null }, execute: async (_cmd, _args, opts) => {
      shardHosts.push(...(opts.env?.LAND_TSC_HOSTS ?? '').split(' ').filter(Boolean));
      return { rc: 0, out: '' };
    } });
  return {
    deskAssignments: report.launched.map(row => row.host), shardHosts, shardVerdict: shard.verdict,
    hosts: hosts.map(h => ({ state: h.state, probe: h.probe, push: h.push, lanes: h.lanes })),
    seededProbe, afterSeed, dispatched,
    bundleShard: contract.bundles?.get('B-SHARD')?.requires ?? [], bundleGate: contract.bundles?.get('B-PREGATE')?.requires ?? [],
    mutantTsc: mutant ? readinessBlocks(hosts[0]!.f, 'tsc', policy, null, mutant) : 'mutant contract refused',
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SPOT-GATE-MIRROR-PUSH',
    title: 'role:gate/test readiness requires the gate mirror; hosts without it get no gate/shard work',
    async run(ctx) {
      const r = await gateMirrorScene(mkdtempSync(join(ctx.universeRoot, 'gate-mirror-')));
      ctx.recorder.event('gate.mirror.readiness', r);
      const [none, empty, seeded] = r.hosts;
      const want: [string, boolean][] = [
        [`B-SHARD (role:test) requires gate_mirror: ${r.bundleShard.join(',')}`, r.bundleShard.includes('gate_mirror')],
        [`B-PREGATE (role:gate) requires gate_mirror: ${r.bundleGate.join(',')}`, r.bundleGate.includes('gate_mirror')],
        [`U1 no mirror: probe fails: ${none!.probe}`, none!.probe === false],
        [`U1 no mirror: every gate lane held on gate_mirror: ${JSON.stringify(none!.lanes)}`, GATE_LANES.every(l => !!none!.lanes[l]?.includes('gate_mirror'))],
        [`U1 no mirror: a desk push would fail rc=128: ${none!.push}`, none!.push === 128],
        [`E1a empty mirror: probe fails: ${empty!.probe}`, empty!.probe === false],
        [`E1a empty mirror: every gate lane held: ${JSON.stringify(empty!.lanes)}`, GATE_LANES.every(l => !!empty!.lanes[l]?.includes('gate_mirror'))],
        [`E1a seed main → probe ok: ${r.seededProbe}`, r.seededProbe === true],
        [`E1a seeded → every gate lane admitted: ${JSON.stringify(r.afterSeed)}`, GATE_LANES.every(l => r.afterSeed[l] === null)],
        [`seeded host: probe ok · push rc 0 · admitted: ${seeded!.probe} ${seeded!.push}`, seeded!.probe === true && seeded!.push === 0 && GATE_LANES.every(l => seeded!.lanes[l] === null)],
        [`E1b hand-only host without a mirror stays in hand-placement: ${none!.lanes['hand-placement']}`, none!.lanes['hand-placement'] === null],
        [`D desk assignments only seeded: ${JSON.stringify(r.deskAssignments)}`, JSON.stringify(r.deskAssignments) === '["sim-seeded"]'],
        [`D shard execution only seeded: ${JSON.stringify(r.shardHosts)} (${r.shardVerdict})`, JSON.stringify(r.shardHosts) === '["sim-seeded"]'],
        [`D gate/shard jobs only to the seeded host: ${JSON.stringify(r.dispatched)}`, GATE_LANES.every(l => JSON.stringify(r.dispatched[l]) === '["sim-seeded"]')],
        [`M1 mutant (no gate_mirror requirement) admits the mirror-less test host to tsc: ${r.mutantTsc}`, r.mutantTsc === null],
      ];
      const bad = want.filter(([, ok]) => !ok).map(([m]) => m);
      ctx.recorder.event('gate.mirror.checks', { checks: want.map(([m, ok]) => ({ m, ok })) });
      return bad.length ? simWorldFailure(bad.join(' | '), 'SPOT-GATE-MIRROR-PUSH: gate mirror readiness') : { ok: true };
    },
  },
];
