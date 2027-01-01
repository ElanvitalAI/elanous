// RAIL-LEFT-HOSTS: 12-22 15:45 the rail installed HQ and 9 other hosts, lost 3, and stopped there. No canary, no window update, no els
// restart ran on the 10 that were installed, and a host that had stopped answering held the whole rail for 800 s.
import { afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { railLedgerRun, railLedgerView } from '../../../cli/rail-ledger-cli.js';
import { runGitCommand } from '../../../git-fs/runner.js';
import { defaultProductionInProcessHandlers } from '../../../graph-runner/in-process-registry.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { loadReadinessContract } from '../../../kit/host-readiness/contract.js';
import { loadReadinessPolicy, probeScript, readinessBlocks } from '../../../kit/host-readiness/index.js';
import { liveRoleCtx, sweepHostSync } from '../../../kit/host-readiness/live.js';
import { liveShell, liveStepDeps, readStepContext, runOpsStep } from '../../../kit/ops-work/step.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { RAIL_PARTIAL_RC } from '../../../kit/stage-ledger/rail.js';
import { createRailInstallDevice } from '../../../kit/stage-ledger/rail-world-install.js';
import { decisions, inspectLanding } from '../../../loops/rail-landing.js';
import { canaryLedger } from '../../../worker/fleet-canary-ledger.js';
import { railCanaryNode } from '../../../worker/rail-canary-nodes.js';
import { mainCheck } from './GOAL-RAIL-EVENT-DRIVEN-INSTALL-PROOF.test.js';

const runtime = resolve(import.meta.dir, '../../../..');
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const temp = () => { const d = mkdtempSync(join(isInsideOpsRoot(tmpdir()) ? '/tmp' : tmpdir(), 'rail-left-')); dirs.push(d); return d; };

/** The production graph, rail command, canary and step runner. Only the hosts and the fleet commands after the install are replaced. */
function world(approved = true, spot = false) {
  const root = temp(), hq = 'sim-' + process.pid;
  const git = (...args: string[]) => {
    const r = runGitCommand(root, ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args]);
    if (r.status) throw Error(r.stderr);
    return r.stdout.trim();
  };
  git('init', '-qb', 'main');
  const commit = (content: string) => {
    writeFileSync(join(root, 'runtime.ts'), content);
    git('add', 'runtime.ts'); git('commit', '-qm', content); git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    return git('rev-parse', 'HEAD');
  };
  let installed = commit('base');
  const base = installed, sha = commit('next');
  mainCheck(root, 'green', approved ? sha : base);
  mkdirSync(join(root, 'loops'));
  if (approved) writeFileSync(decisions(root), JSON.stringify({ ...inspectLanding(root, base, sha), decision: 'auto' }) + '\n');
  const facts = resolveFacts({ policy: null, actors: [hq, 'left-1', 'ok-2', 'ok-3'].map(host => ({ id: 'host:' + host, kind: 'host' as const, host,
    declaredState: 'on' as const, state: 'on' as const, reason: null, meta: { tags: ['os:linux', 'role:hand'], registryHealth: 'ready', health: 'healthy', ...(spot && host === 'left-1' ? { paid: true, paidApproved: true, preemptible: true } : {}) } })) });
  const calls: string[] = [];
  const incident = { stateRoot: root, policy: loadIncidentPolicy().policy!, fanout: () => {} };
  const run = (failing: readonly string[], hosts?: string) => runGraph(join(runtime, 'graphs/ops/rail.yaml'), { quiet: true, deps: { root,
    inProcessHandlers: { ...defaultProductionInProcessHandlers(), 'rail-canary': railCanaryNode(root, { facts, incident }) },
    runBash: async (_body, opts) => {
      const env = { ...process.env, ...opts.env, ELANOUS_STATE_DIR: root, ELANOUS_SEAT_STATE: join(root, 'seat') };
      const { ctx, doc } = readStepContext(env);
      const step = await runOpsStep(ctx, doc, { ...liveStepDeps(doc, env), raise: () => 'sim', shell: async (body, o) => {
        const lines: string[] = [];
        if (body.includes('eln rail ledger')) {
          railLedgerView({ json: true }, { stateRoot: root, out: line => lines.push(line) });
          return liveShell('eln() { echo "$SIM_LEDGER"; }\n' + body, { ...o, env: { ...o.env, SIM_LEDGER: lines.join('\n') } });
        }
        const rc = o.env.OPS_NODE !== 'install' ? 0 : await railLedgerRun([], { stateRoot: root, host: hq, out: l => lines.push(l), err: () => {},
          installedCommit: () => installed, env: { OPS_GRAPH: 'rail', ELANOUS_ACTOR: 'graph:rail' }, railAllowed: () => true, readWorldFacts: () => facts,
          installHost: async call => {
            calls.push(call.host);
            if (failing.includes(call.host)) return { ok: false, installedSha: null, detail: 'self-update failed (255)', transportRc: 255 };
            if (call.host === hq) installed = call.sha;
            return { ok: true, installedSha: call.sha };
          } }, { worldHosts: true, railDir: join(root, 'rail'), pinRepo: root, ...(hosts ? { hosts, pin: sha } : {}) });
        return { rc, stdout: lines.join('\n'), stderr: '', timedOut: false };
      } });
      return { stdout: JSON.stringify(step), stderr: '', exitCode: 0 };
    } } });
  const canaries = () => { const db = canaryLedger(root); try { return db.query('SELECT installSha FROM events').values().flat(); } finally { db.close(); } };
  return { root, facts, hq, sha, base, calls, run, canaries, installed: () => installed, locked: () => existsSync(join(root, 'ops-graphs/locks/rail')) };
}
const hqSteps = ['canary', 'canary-verify', 'trigger-register', 'ledger-rc', 'update-all', 'els-restart'];

test('a host left behind does not stop the steps of the hosts that were installed, and the clock comes back for it', async () => {
  const s = world();
  const first = await s.run(['left-1']);
  for (const step of hqSteps) expect(first.path).toContain(step);
  expect(s.canaries()).toEqual([s.sha]);
  expect(first.path).not.toContain('done-mark');
  expect(first.path.slice(-3)).toEqual(['all-hosts', 'unlock-fail', 'failed']);
  expect(first.status).toBe('failed');
  expect(s.locked()).toBe(false);
  s.calls.length = 0;
  const second = await s.run([]);
  expect(s.calls).toContain('left-1');
  expect(second.status).toBe('done');
  expect(second.path).toContain('done-mark');
}, 60000);

test('HQ is the ledger\'s HQ, whatever the machine calls itself: two hosts left behind keep the pin, a failed HQ does not', async () => {
  const s = world(), pin = join(s.root, 'rail/DESIRED.json');
  const facts = resolveFacts({ policy: null, hqHost: 'hq-1', actors: ['hq-1', 'left-1', 'left-2', 'ok-1', 'ok-2', 'ok-3'].map(host => ({ id: 'host:' + host, kind: 'host' as const, host,
    declaredState: 'on' as const, state: 'on' as const, reason: null, meta: { tags: ['os:linux', 'role:hand'], registryHealth: 'ready', health: 'healthy' } })) });
  const rail = (sha: string, failing: string[]) => railLedgerRun([], { stateRoot: s.root, host: 'machine-name', out: () => {}, err: () => {}, env: { OPS_GRAPH: 'rail', ELANOUS_ACTOR: 'graph:rail' },
    railAllowed: () => true, readWorldFacts: () => facts, raiseIncident: () => 'raised', observeHostFailure: () => {},
    installHost: async call => failing.includes(call.host) ? { ok: false, installedSha: null, detail: 'no' } : { ok: true, installedSha: call.sha } },
  { worldHosts: true, railDir: join(s.root, 'rail'), pin: sha, pinRepo: s.root, rollbackOnFail: true });
  const pinned = () => (JSON.parse(readFileSync(pin, 'utf8')) as { sha: string }).sha;
  expect(await rail(s.base, [])).toBe(0);
  expect(await rail(s.sha, ['left-1', 'left-2'])).toBe(RAIL_PARTIAL_RC);
  expect(pinned()).toBe(s.sha);
  expect(await rail(s.base, ['hq-1'])).toBe(1);
}, 60000);

// SPOT-LEFT-IS-REPLACED: 12-23 14:23 HQ and 11 servers had the new build, 13 spots did not, and the rail called the build broken.
test('most of the servers are spots that cannot take the build: the rail goes on, keeps the pin and says why', async () => {
  const s = world(), errs: string[] = [], told: string[] = [];
  const spots = ['spot-1', 'spot-2', 'spot-3', 'spot-4'];
  const facts = resolveFacts({ policy: null, actors: [s.hq, 'ok-1', 'ok-2', ...spots].map(host => ({ id: 'host:' + host, kind: 'host' as const, host,
    declaredState: 'on' as const, state: 'on' as const, reason: null, meta: { tags: ['os:linux', 'role:hand'], registryHealth: 'ready', health: 'healthy',
      ...(spots.includes(host) ? { paid: true, paidApproved: true, preemptible: true } : {}) } })) });
  const real = createRailInstallDevice(s.hq, undefined, { origin: async () => 'https://example.invalid/repo.git', async run(host, argv) {
    if (spots.includes(host) && (argv.includes('checkout') || argv.includes('cat-file'))) throw new Error('git failed (128)');
    if (argv[0] === 'cat') return JSON.stringify({ commit: s.sha });
    return argv[0] === 'eln' || argv.includes('HEAD') ? s.sha : '';
  } }, { restMs: 1 });
  const rail = (sha: string, installHost: typeof real) => railLedgerRun([], { stateRoot: s.root, host: s.hq, out: () => {}, err: l => errs.push(l), env: { OPS_GRAPH: 'rail', ELANOUS_ACTOR: 'graph:rail' },
    railAllowed: () => true, readWorldFacts: () => facts, raiseIncident: i => { told.push(i.detail); return 'raised'; }, observeHostFailure: () => {}, installHost },
  { worldHosts: true, railDir: join(s.root, 'rail'), pin: sha, pinRepo: s.root, rollbackOnFail: true });
  expect(await rail(s.base, async c => ({ ok: true, installedSha: c.sha }))).toBe(0);
  expect(await rail(s.sha, real)).toBe(0);
  expect((JSON.parse(readFileSync(join(s.root, 'rail/DESIRED.json'), 'utf8')) as { sha: string }).sha).toBe(s.sha);
  expect(errs.join('\n')).toContain('spot-4: install failed (its copy of the source does not have this commit: replace the server)');
  expect(told.join()).toContain('spot-1');
  // The servers that stay still decide: most of them failing is the build.
  expect(await rail(s.base, async c => ['ok-1', 'ok-2'].includes(c.host) ? { ok: false, installedSha: null, detail: 'no' } : { ok: true, installedSha: c.sha })).toBe(1);
}, 60000);

test('when HQ itself fails the rail stops, runs none of the later steps and releases the lock', async () => {
  const s = world();
  const run = await s.run([s.hq]);
  expect(s.installed()).toBe(s.base);
  expect(run.path.slice(-4)).toEqual(['install', 'incident', 'unlock-fail', 'failed']);
  for (const step of hqSteps) expect(run.path).not.toContain(step);
  expect(s.canaries()).toEqual([]);
  expect(s.locked()).toBe(false);
}, 60000);

test('a refused rail installed nothing and stops at once', async () => {
  const s = world(false);
  const run = await s.run([]);
  expect(s.calls).toEqual([]);
  expect(run.path.slice(-4)).toEqual(['install', 'left-hosts', 'unlock-fail', 'failed']);
  expect(s.locked()).toBe(false);
}, 60000);

test('every remote step asks ssh to give up on a silent host after 30 seconds', async () => {
  const dir = temp(), log = join(dir, 'args'), ssh = join(dir, 'ssh'), repo = join(dir, 'pin');
  mkdirSync(repo);
  runGitCommand(repo, ['init', '-q']); runGitCommand(repo, ['remote', 'add', 'origin', 'https://example.invalid/r.git']);
  writeFileSync(ssh, `#!/bin/sh\nprintf '%s\\n' "$*" | head -1 >> '${log}'\nexit 255\n`, { mode: 0o755 });
  const r = await createRailInstallDevice('hq', repo, undefined, { sshCommand: ssh })({ host: 'gone-1', sha: 'a'.repeat(40), env: {} });
  expect(r).toMatchObject({ ok: false, transportRc: 255 });
  const lines = readFileSync(log, 'utf8').trim().split('\n').filter(l => l.startsWith('-n'));
  expect(lines).not.toEqual([]);
  for (const l of lines) {
    const n = (k: string) => Number(new RegExp(k + '=(\\d+)').exec(l)?.[1]);
    expect(n('ServerAliveInterval') * n('ServerAliveCountMax')).toBe(30);
  }
});

test('a host that goes away while its old checkout is being saved is a transport failure, not a checkout that needs a person', async () => {
  const dir = temp(), ssh = join(dir, 'ssh'), repo = join(dir, 'pin');
  mkdirSync(repo);
  runGitCommand(repo, ['init', '-q']); runGitCommand(repo, ['remote', 'add', 'origin', 'https://example.invalid/r.git']);
  const at = async (rc: number) => {
    writeFileSync(ssh, `#!/bin/sh\ncase "$*" in *rail-preserve*) exit ${rc};; *porcelain*) echo ' M a.ts';; *) echo .git;; esac\n`, { mode: 0o755 });
    return createRailInstallDevice('hq', repo, undefined, { sshCommand: ssh })({ host: 'gone-1', sha: 'a'.repeat(40), env: {} });
  };
  expect(await at(255)).toMatchObject({ ok: false, transportRc: 255 });
  const kept = await at(1);
  expect(kept.transportRc).toBeUndefined();
  expect(kept.detail).toContain('save its changes');
});

test('the rail command records that loss as a transport failure of the host, in its ledger and to the host watcher', async () => {
  const s = world(), dir = temp(), ssh = join(dir, 'ssh'), root = s.root, seen: [string, number | null][] = [];
  runGitCommand(root, ['remote', 'add', 'origin', 'https://example.invalid/r.git']);
  writeFileSync(ssh, `#!/bin/sh\ncase "$*" in *rail-preserve*) exit 255;; *porcelain*) echo ' M a.ts';; *) echo .git;; esac\n`, { mode: 0o755 });
  const device = createRailInstallDevice(s.hq, root, undefined, { sshCommand: ssh });
  const rc = await railLedgerRun([], { stateRoot: root, host: s.hq, out: () => {}, err: () => {}, env: { OPS_GRAPH: 'rail', ELANOUS_ACTOR: 'graph:rail' },
    railAllowed: () => true, readWorldFacts: () => s.facts, raiseIncident: () => 'raised', observeHostFailure: (host, _detail, code) => { seen.push([host, code]); },
    installHost: async call => call.host === 'left-1' ? device(call) : { ok: true, installedSha: call.sha } }, { worldHosts: true, railDir: join(root, 'rail'), pin: s.sha, pinRepo: root });
  expect(rc).toBe(RAIL_PARTIAL_RC);
  expect(seen).toEqual([['left-1', 255]]);
  const row = readFileSync(join(root, 'stage-ledger/rail.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { phase?: string; meta?: { isolatedHosts?: unknown } }).filter(r => r.phase === 'result').at(-1);
  expect(row?.meta?.isolatedHosts).toMatchObject([{ host: 'left-1', transportRc: 255 }]);
}, 60000);

test('a spot that misses the install does not hold it back, and gets no elanous work until an install reaches it', async () => {
  const s = world(true, true);
  expect(s.facts.hosts.find(h => h.host === 'left-1')?.preemptible).toBe(true);
  const first = await s.run(['left-1']);
  expect(first.status).toBe('done');
  for (const step of [...hqSteps, 'done-mark']) expect(first.path).toContain(step);
  const policy = loadReadinessPolicy(), contract = loadReadinessContract(), spot = s.facts.hosts.find(h => h.host === 'left-1')!;
  const probe = probeScript(policy).split('\n').find(l => l.includes('eln_version='))!; // the real probe line; only the eln binary is replaced
  const refused = (sha: string) => {
    const bin = temp(), role = liveRoleCtx(s.root);
    writeFileSync(join(bin, 'eln'), `#!/bin/sh\necho '${role.hqVersion} 261222_1630 ${sha}'\n`, { mode: 0o755 });
    const eln = spawnSync('sh', ['-c', probe], { encoding: 'utf8', env: { ...process.env, PATH: bin + ':' + process.env.PATH } }).stdout;
    const ok = ['native', 'tailnet', 'remote_peer', 'tailnet_name', 'gate_mirror', 'pty_spawn', 'data_disk', 'brain_auth', 'relay_status', 'brain_login'];
    const r = sweepHostSync({ policy, done: null, now: () => new Date(), role }, spot, () => ({ status: 0, startMs: 1000, endMs: 1000, stderr: '',
      stdout: eln + ok.map(k => k + '=ok\n').join('') + 'gate_mirror_main=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\ngate_mirror_main_epoch=1000\ngate_mirror_now=1001\nepoch=1\nnode=v26.0.0\nbun=1\ngit=git\nrepo=/r\nmodules=/r\nwork_tree=true\norigin_url=https://example.invalid/r.git\ngit_name=w\ngit_email=w@x\ngit_identity=ok\nroot_free_kb=209715200\ndisk_free_kb=209715200\nmem_total_kb=33554432\n' }));
    if (r.outcome === 'unreachable') throw Error(r.why);
    const readiness = { verdict: r.outcome, at: new Date().toISOString(), failed: [...r.failed], passed: [...r.passed ?? []], kind: r.kind, reason: r.why };
    return (lane: string) => readinessBlocks({ ...spot, readiness }, lane, policy, null, contract);
  };
  expect(refused(s.base)('ta-launch')).toContain('eln_version');
  expect(refused(s.base)('test-run')).toBeNull(); // a check runs the PR's own code, not the installed build
  expect(refused(s.sha)('ta-launch')).toBeNull();
  s.calls.length = 0;
  expect((await s.run([], 'left-1')).status).toBe('done');
  expect(s.calls).toContain('left-1');
  expect(refused(s.base)('ta-launch')).toBeNull();
}, 60000);
