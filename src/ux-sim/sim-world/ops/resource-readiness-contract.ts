// RESOURCE-READINESS-CONTRACT scene — the REAL probe script (kit/host-readiness probeScript) run by a real shell in a sandbox HOME
// (a real git checkout · a stubbed installed `eln`), judged by the real judgeReadiness ⊕ the contract's probe registry, admitted by the
// real readinessBlocks under the SHIPPED graphs/policies/resource-readiness.yaml. Fakes = the machine (HOME · installed tools · eln answer) only.
//   S1 new spot, no git identity → out of release-prepare and fleet (ta-launch) · still a pregate candidate
//   S2 identity set → candidate in every lane
//   S3 installed elanous behind the HQ beyond the lag → out of the hand lane only
//   S4 (12-21 gate host) the official pregate guard missing → out of pregate (OFFICIAL_GUARD_MISSING) · other lanes unchanged · restored → back
//   S5 the root fix: the REAL spot catch-up (scripts/res/spot-actuator.sh version · catchupArg from the shipped spot policy) on a fresh
//      identity-less worker (fake ssh = a shell in that worker's HOME) sets the policy commit identity → the next probe admits it
//   S6 the version line jumps (0.4.33 is followed by 0.5.1): a server one release away, installed before or after the HQ, keeps the hand lane;
//      one release more, or a line that no jump joins, stays out
//   M1 mutation: the contract taken away (null) → the S1 host would enter release-prepare — the gate, not luck, holds it
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadReadinessContract } from '../../../kit/host-readiness/contract.js';
import { catchupArg, loadSpotPolicy } from '../../../res-graphs/spot-workers.js';
import { judgeReadiness, loadReadinessPolicy, parseProbe, probeScript, readinessBlocks, type ReadinessCheckId, type ReadinessHostFact, type ReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HQ_VERSION = '0.4.22-dev.0';
const LANES = ['pregate', 'test-run', 'release-prepare', 'ta-launch', 'hand-placement'] as const;

function machine(root: string, guardFiles: readonly string[]): { home: string; co: string; eln: (v: string) => void } {
  const home = mkdtempSync(join(root, 'home-'));
  const co = join(home, 'source', 'elanous-agent'); mkdirSync(co, { recursive: true });
  const env = { ...process.env, HOME: home, GIT_CONFIG_GLOBAL: join(home, '.gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
  spawnSync('git', ['init', '-q', co], { env });
  spawnSync('git', ['-C', co, 'remote', 'add', 'origin', 'https://example.invalid/repo.git'], { env });
  const bin = join(home, '.bun', 'bin'); mkdirSync(bin, { recursive: true });
  for (const f of guardFiles) { mkdirSync(dirname(join(home, f)), { recursive: true }); writeFileSync(join(home, f), ''); }
  // The probe checks tool presence. Keep the simulated worker independent of the runner's PATH.
  for (const tool of ['gh', 'codex']) writeFileSync(join(bin, tool), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const cli = join(bin, 'elanous');   // the installed CLI's second name (the probe asks the first, then this)
  const eln = (v: string) => { writeFileSync(cli, `#!/bin/sh\necho "${v} 261221_0700 0000000"\n`); chmodSync(cli, 0o755); };
  return { home, co, eln };
}

function measure(m: { home: string }, policy: ReadinessPolicy, maxPatchLag: number, hqVersion = HQ_VERSION): ReadinessHostFact {
  // system PATH only — this machine's own installed elanous must not answer for the sandbox host
  const env = { NODE_ENV: 'test' as const, PATH: '/usr/bin:/bin', HOME: m.home, GIT_CONFIG_GLOBAL: join(m.home, '.gitconfig'), GIT_CONFIG_NOSYSTEM: '1', LANG: 'C' };
  const out = spawnSync('sh', ['-c', probeScript(policy)], { env, encoding: 'utf8' });
  const j = judgeReadiness({ ...parseProbe(out.stdout), root_free_kb: '209715200', tailnet_name: 'ok', unheld: 'ok',
    // the mirror's main is one second old: its age is GATE-MIRROR-MAIN-IS-FRESH's question, not this scene's
    gate_role: 'ok', gate_mirror: 'ok', gate_mirror_main: 'a'.repeat(40), gate_mirror_main_epoch: '1000', gate_mirror_now: '1001', pty_spawn: 'ok', impl_role: 'ok', worker_identity: 'ok' }, policy, 0, null, { hqVersion, maxPatchLag, mirrorMaxMainAgeS: loadReadinessContract().mirrorMaxMainAgeS });
  return { host: 'spot-sim', readiness: { verdict: j.verdict, at: new Date().toISOString(), failed: j.failed, passed: j.passed } };
}

export function resourceReadinessScene(root: string) {
  const live = loadReadinessPolicy(); const contract = loadReadinessContract();
  // base thresholds are the HOST-READINESS-GATE scene's (node · node_modules · disk on a sandbox host) — here the role checks are measured
  const policy: ReadinessPolicy = { ...live, required: new Set<ReadinessCheckId>(['ssh', 'git', 'repo']) };
  const lanes = (f: ReadinessHostFact, c = contract) => Object.fromEntries(LANES.map(l => [l, readinessBlocks(f, l, policy, null, c)]));
  const m = machine(root, live.gateRuntimeFiles); m.eln(HQ_VERSION);
  const s1 = measure(m, policy, contract.maxPatchLag);
  const mutant = readinessBlocks(s1, 'ta-launch', policy, null, null);
  for (const [k, v] of [['user.name', 'sim'], ['user.email', 'sim@example.invalid']]) spawnSync('git', ['-C', m.co, 'config', k!, v!]);
  const s2 = measure(m, policy, contract.maxPatchLag);
  m.eln('0.4.19');
  const s3 = measure(m, policy, contract.maxPatchLag);
  m.eln(HQ_VERSION);
  const guard = join(m.home, live.gateRuntimeFiles.at(-1)!); rmSync(guard);
  const s4 = measure(m, policy, contract.maxPatchLag);
  writeFileSync(guard, '');
  const s4back = measure(m, policy, contract.maxPatchLag);
  // S5 — a second, fresh worker caught up by the real actuator
  const w = machine(root, live.gateRuntimeFiles); w.eln(HQ_VERSION);
  const before = measure(w, policy, contract.maxPatchLag);
  // the actuator puts $HOME/.bun/bin first on its PATH — the ssh boundary is stubbed there (as the SPOT-GATE-TOOLS-ZSH scene does)
  const hqHome = mkdtempSync(join(root, 'hq-')); const stub = join(hqHome, '.bun', 'bin'); mkdirSync(stub, { recursive: true }); const sshLog = join(hqHome, 'ssh.log');
  writeFileSync(join(stub, 'ssh'), ['#!/bin/bash', 'cmd="${@: -1}"',
    `if [[ $cmd == "eln --version" ]]; then echo "${HQ_VERSION} x ${"0".repeat(40)}"; exit 0; fi`,
    `if [[ $cmd == *"git config --global"* ]]; then echo "$cmd" >> "${sshLog}"; HOME="${w.home}" GIT_CONFIG_GLOBAL="${join(w.home, '.gitconfig')}" bash -c "$cmd"; exit $?; fi`,
    'exit 0', ''].join('\n'));
  chmodSync(join(stub, 'ssh'), 0o755);
  const offer = catchupArg(loadSpotPolicy(), null);
  const act = spawnSync('bash', [join(import.meta.dir, '../../../../scripts/res/spot-actuator.sh'), 'version', 'worker-sim',
    JSON.stringify({ gitIdentity: offer.gitIdentity, aptPackages: [] })], { encoding: 'utf8', env: { ...process.env, HOME: hqHome, PATH: `${stub}:${process.env.PATH ?? ''}` }, timeout: 60_000 }); // 출처: R-TST36 장면 한도(fake ssh 즉답)
  const after = measure(w, policy, contract.maxPatchLag);
  const s5 = { actuator: act.status, out: `${act.stdout}${act.stderr}`.slice(-300), before: lanes(before)['release-prepare'], after: lanes(after)['release-prepare'], identity: offer.gitIdentity ?? null };
  const hand = (hq: string, server: string) => { m.eln(server); return lanes(measure(m, policy, contract.maxPatchLag, hq))['hand-placement']; };
  const s6 = { atCut: hand('0.5.1', '0.4.34-dev.0'), behind: hand('0.5.2-dev.0', '0.4.34-dev.0'), ahead: hand('0.4.34-dev.0', '0.5.2-dev.0'), tooOld: hand('0.5.2-dev.0', '0.4.33'), otherLine: hand('0.6.1-dev.0', '0.5.2') };
  return { s1: lanes(s1), s2: lanes(s2), s3: lanes(s3), s4: lanes(s4), s4back: lanes(s4back), s5, s6, mutant, rows: { s1: s1.readiness, s2: s2.readiness, s3: s3.readiness } };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'RESOURCE-READINESS-CONTRACT', title: 'A new spot without git identity is out of release-prepare and fleet lanes (still a gate candidate) · identity set → every lane · installed elanous behind the HQ → out of the hand lane · contract removed → the mutant admits', async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'resource-readiness-'));
    try {
      const r = resourceReadinessScene(root);
      ctx.recorder.event('resource.readiness', r);
      const want: [string, boolean][] = [
        [`S1 release-prepare held on git_identity: ${r.s1['release-prepare']}`, !!r.s1['release-prepare']?.includes('git_identity')],
        [`S1 ta-launch held on git_identity: ${r.s1['ta-launch']}`, !!r.s1['ta-launch']?.includes('git_identity')],
        [`S1 pregate admitted: ${r.s1.pregate}`, r.s1.pregate === null],
        [`S2 every lane admitted: ${JSON.stringify(r.s2)}`, Object.values(r.s2).every(v => v === null)],
        [`S3 hand-placement held on eln_version: ${r.s3['hand-placement']}`, !!r.s3['hand-placement']?.includes('eln_version')],
        [`S3 release-prepare · ta-launch admitted: ${r.s3['release-prepare']} · ${r.s3['ta-launch']}`, r.s3['release-prepare'] === null && r.s3['ta-launch'] === null],
        [`S4 pregate held OFFICIAL_GUARD_MISSING: ${r.s4.pregate}`, !!r.s4.pregate?.includes('gate_runtime')],
        [`S4 other lanes admitted: ${JSON.stringify(r.s4)}`, Object.entries(r.s4).every(([l, v]) => l === 'pregate' || v === null)],
        [`S4 guard restored → pregate admitted: ${r.s4back.pregate}`, r.s4back.pregate === null],
        [`S5 real catch-up sets the identity: rc ${r.s5.actuator} · before ${r.s5.before} · after ${r.s5.after} · ${r.s5.out}`, r.s5.actuator === 0 && !!r.s5.before?.includes('git_identity') && r.s5.after === null && !!r.s5.identity],
        [`S6 at the jump of the line a server one release away works on: ${JSON.stringify(r.s6)}`, r.s6.atCut === null && r.s6.behind === null && r.s6.ahead === null],
        [`S6 further away or on a line no jump joins, it is held: ${JSON.stringify(r.s6)}`, !!r.s6.tooOld?.includes('eln_version') && !!r.s6.otherLine?.includes('eln_version')],
        [`M1 contract removed → the fleet lane admits the S1 host: ${r.mutant}`, r.mutant === null],
      ];
      const bad = want.filter(([, ok]) => !ok).map(([d]) => d);
      return bad.length ? simWorldFailure(bad.join('\n'), bad[0]) : { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  } },
];
