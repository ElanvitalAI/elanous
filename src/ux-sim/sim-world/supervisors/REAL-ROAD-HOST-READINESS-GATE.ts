// The public GUARDIAN entry runs in a separate, isolated instance. Only the world registry,
// ssh transport and the remote machine's external devices are fixtures; probe output is never fabricated.
import { strict as assert } from 'node:assert';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { resourceFacts, resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { eligibility } from '../../../kit/resource-facts/route.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { hostReadinessUnmeasurable, realNode } from '../ops/host-readiness-core.js';
import { checkout, exe, REPO, sysbin } from '../ops/host-readiness-sandbox.js';
import type { SimWorldScenario } from '../types.js';

const entry = resolve(REPO, 'graphs/loop-agents/guardian/nodes/host-readiness.ts');
const id = 'REAL-ROAD-HOST-READINESS-GATE';
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id, title: 'The real readiness sweep holds work until a real measurement and a durable verdict', async run(ctx) {
  const why = hostReadinessUnmeasurable(loadReadinessPolicy().nodeMinMajor);
  if (why) throw new Error(`could not measure: ${why}`);
  const node = realNode(loadReadinessPolicy().nodeMinMajor)!;
  const pty = spawnSync(node.path, ['-e', "require('node-pty').spawn('/bin/sh',['-c','exit 0']).onExit(e=>process.exit(e.signal?1:e.exitCode))"], { cwd: REPO, timeout: 10000 });
  if (pty.status !== 0) throw new Error('could not measure: the real node-pty cannot spawn a terminal');
  // Keep the checkout outside this repository so Node cannot resolve a missing module from its ancestors.
  const temp = process.platform === 'linux' ? '/tmp' : tmpdir();
  const root = mkdtempSync(join(temp, 'real-readiness-'));
  if (isInsideOpsRoot(root)) throw new Error('could not measure: no isolated temporary directory');
  const saved = { ...process.env };
  try {
    const state = join(root, 'state'), policy = join(root, 'facts-policy.json');
    const defaultHosts = ['minim5', 'msb1', 'minih', 'mshq', 'aws1', 'aws2', 'gcp1'];
    writeFileSync(policy, JSON.stringify({ hosts: Object.fromEntries(defaultHosts.map(h => [h, { roles: [], health: 'unhealthy' }])) }));
    mkdirSync(state, { recursive: true });
    // The live writer uses its state-root ledger; resolve its actual filename rather than inventing one.
    const { resourceLedgerPath } = await import('../../../resource-ledger/resource-ledger.js');
    const world = resourceLedgerPath(state);
    const bin = sysbin(root); symlinkSync(node.path, join(bin, 'node'));
    const transport = join(root, 'transport'); mkdirSync(transport);
    exe(join(transport, 'ssh'), `[ "$ELANOUS_STATE_DIR_SOURCE" = test ] || exit 254\nwhile [ "$#" -gt 2 ]; do shift; done\nhost="$1"; shift\nif [ -f "${root}/slow-mode" ]; then case "$host" in fixture-slow-*) echo "$host" >> "${root}/turns"; exec sleep 30;; *) exit 255;; esac; fi\nexport HOME="${root}/hosts/$host/home"\nexport PATH="${bin}:$HOME/.bun/bin"\nexport TMPDIR="${root}/tmp"\ncd "$HOME" || exit 255\nbash -c "$1"\nrc=$?\nif [ -f "${root}/break-write" ]; then mkdir "${world}.lock" 2>/dev/null || :; fi\nexit "$rc"`);
    mkdirSync(join(root, 'tmp'));
    // The disk and tailnet are devices. All node, dependency and terminal operations are real.
    exe(join(bin, 'tailscale'), `case "$*" in *--json*) echo '{"Self":{"DNSName":"sandbox.example."},"Peer":{}}';; esac\nexit 0`);
    if (existsSync(join(bin, 'df'))) rmSync(join(bin, 'df'));
    exe(join(bin, 'df'), `echo 'Filesystem 1024-blocks Used Available Capacity Mounted on'\ncase "$*" in *fleet-work*|*${root}/tmp*) d=/dev/data;; *) d=/dev/root;; esac\necho "$d 500000000 1 400000000 1% /"`);
    const env = { ...process.env, ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'test', ELANOUS_SEAT_STATE: join(root, 'seats'), RESOURCE_FACTS_LEDGER: world, RESOURCE_FACTS_POLICY: policy, PATH: `${transport}:${process.env.PATH}`, HOME: join(root, 'hq-home') };
    mkdirSync(env.HOME, { recursive: true }); mkdirSync(env.ELANOUS_SEAT_STATE, { recursive: true });
    process.env.ELANOUS_STATE_DIR = state; process.env.ELANOUS_STATE_DIR_SOURCE = 'test'; process.env.RESOURCE_FACTS_LEDGER = world; process.env.RESOURCE_FACTS_POLICY = policy;
    const host = 'fixture-readiness';
    const home = join(root, 'hosts', host, 'home'); mkdirSync(home, { recursive: true }); mkdirSync(join(home, 'fleet-work'));
    mkdirSync(join(home, '.bun', 'bin'), { recursive: true }); symlinkSync(process.execPath, join(home, '.bun', 'bin', 'bun'));
    const repo = checkout(home, 'source/elanous-agent');
    for (const [key, value] of [['user.name', 'sim'], ['user.email', 'sim@example.invalid']]) spawnSync('git', ['-C', repo, 'config', key!, value!]);
    spawnSync('git', ['-C', repo, 'remote', 'add', 'origin', 'https://example.invalid/repo.git']);
    // The gate's local mirror is a real bare repository; the probe really pushes and removes its test ref.
    const mirror = join(home, 'mirror', 'elanous-agent.git'); mkdirSync(dirname(mirror), { recursive: true });
    assert.equal(spawnSync('git', ['init', '--bare', '-q', mirror]).status, 0);
    assert.equal(spawnSync('git', ['-C', repo, 'push', '-q', mirror, 'HEAD:refs/heads/main']).status, 0);
    for (const f of loadReadinessPolicy().gateRuntimeFiles) { const path = join(home, f); mkdirSync(dirname(path), { recursive: true }); if (!existsSync(path)) writeFileSync(path, ''); }
    const modules = join(repo, 'node_modules'); mkdirSync(modules);
    for (const name of readdirSync(join(REPO, 'node_modules'))) symlinkSync(join(REPO, 'node_modules', name), join(modules, name));
    const at = new Date(Date.now() - 10000).toISOString();
    const event = (meta: Record<string, unknown>) => recordWorldEvents([{ event: 'world-actor', at: new Date().toISOString(), by: 'SIM', actor: { id: `host:${host}`, kind: 'host', host, mode: 'owner', registered: true, meta } }], world);
    event({ roles: ['gate'], tags: ['role:gate', 'billing:spot'], preemptible: true, paid: true, paidApproved: true, health: 'healthy', registryHealth: 'ready', registryHealthAt: at, registryHealthRevision: 1, ncpu: 8, diskFreeMb: 400000 });
    const run = () => {
      const p = spawnSync(process.execPath, [entry, 'sweep'], { cwd: REPO, env, encoding: 'utf8', timeout: 120000 });
      assert.equal(p.status, 0, `entry failed: ${p.stderr}`);
      const lines = p.stdout.trim().split('\n');
      const out = JSON.parse(lines.at(-1)!);
      const report = JSON.parse(readFileSync(join(state, 'host-readiness', 'last.json'), 'utf8'));
      return { out, report };
    };
    const first = run();
    ctx.recorder.event('real-sweep', { outcome: first.out.outcome, host: first.report.results.find((r: any) => r.host === host)?.outcome });
    assert.equal(first.report.results.find((r: any) => r.host === host)?.outcome, 'ready');
    assert.equal(first.out.outcome, 'ok');
    const fact = () => { resetResourceFactsCache(); return resourceFacts({ fresh: true }).hosts.find(h => h.host === host)!; };
    assert.equal(fact().readiness?.verdict, 'ready');
    const eligible = () => eligibility(fact(), 'pregate', undefined, undefined, Date.now(), { stateRoot: state });
    assert.equal(eligible().ok, true, `the healthy server must be a real work candidate: ${eligible().why}`);
    // An earlier actual successful measurement stays on the registry when the host returns.
    const { writeHost } = await import('../../../resource-ledger/host-registry.js');
    const transition = (health: 'onboarding' | 'ready') => {
      const result = writeHost({ op: 'set', host, by: 'loop:guardian', health, reason: 'synthetic return from service' }, { ledgerPath: world });
      assert.equal(result.result, 'applied', result.why);
    };
    transition('onboarding'); transition('ready');
    const returning = fact();
    assert.equal(returning.readiness?.verdict, 'ready');
    const returnReason = eligibility(returning, 'pregate', undefined, undefined, Date.now(), { stateRoot: state });
    assert.equal(returnReason.ok, false, 'a previous incarnation is held');
    assert.ok(returnReason.why.includes('unmeasured') || returnReason.why.includes('void'), returnReason.why);
    rmSync(join(state, 'host-readiness', 'last.json'));
    const rechecked = run();
    assert.equal(rechecked.out.outcome, 'ok');
    assert.equal(rechecked.report.results.find((r: any) => r.host === host)?.outcome, 'ready');
    assert.equal(fact().readiness?.probeHealthRevision, fact().registryHealthRevision);
    assert.equal(eligible().ok, true, `the new check must admit the returning server: ${eligible().why}`);
    ctx.recorder.event('return-rechecked', { old: returning.readiness?.at, transition: returning.registryHealthAt, measured: fact().readiness?.at });
    // External event: a module disappears and the ledger lock device refuses the next write.
    rmSync(join(modules, 'node-pty'));
    rmSync(join(state, 'host-readiness', 'last.json'));
    writeFileSync(join(root, 'break-write'), '1');
    const failed = run();
    ctx.recorder.event('write-refused', { outcome: failed.out.outcome, writeFailed: failed.report.writeFailed });
    assert.equal(failed.out.outcome, 'fail');
    assert.ok(failed.report.writeFailed.some((s: string) => s.startsWith(host + ':')));
    assert.equal(fact().readiness?.verdict, 'ready', 'the old row really remains');
    assert.equal(eligibility(fact(), 'pregate', undefined, undefined, Date.now(), { stateRoot: join(root, 'no-hold') }).ok, true, 'the old row would admit this host without the hold');
    assert.equal(eligibility(fact(), 'pregate', undefined, undefined, Date.now(), { stateRoot: state }).why, 'readiness measurement pending');
    // The same persisted hold is visible to the public hand/batch hold and named-lane readers.
    const { readinessPending } = await import('../../../kit/host-readiness/inflight.js');
    assert.equal(readinessPending(host, state), true);
    rmSync(join(root, 'break-write')); rmSync(`${world}.lock`, { recursive: true });
    rmSync(join(state, 'host-readiness', 'last.json'));
    const missing = run();
    const measured = missing.report.results.find((r: any) => r.host === host);
    ctx.recorder.event('missing-module', { outcome: measured?.outcome, failed: measured?.failed });
    assert.equal(measured?.outcome, 'not-ready');
    assert.ok(measured?.failed.includes('node_modules'));
    assert.equal(eligibility(fact(), 'pregate', undefined, undefined, Date.now(), { stateRoot: state }).ok, false);

    // Nine devices stall longer than a sweep's external cutoff. Kill the real entry
    // after its first eight requests, just as the graph's deadline can do.
    const fleet = Array.from({ length: 9 }, (_, i) => `fixture-slow-${i + 1}`);
    for (const name of fleet) recordWorldEvents([{ event: 'world-actor', at: new Date().toISOString(), by: 'SIM', actor: {
      id: `host:${name}`, kind: 'host', host: name, mode: 'owner', registered: true,
      meta: { roles: ['gate'], tags: ['role:gate', 'billing:spot'], paid: true, paidApproved: false, health: 'healthy', registryHealth: 'ready', ncpu: 8 },
    } }], world);
    // Stop the earlier server participating in this independent event.
    event({ health: 'unhealthy' });
    writeFileSync(join(root, 'slow-mode'), '1');
    const turns = join(root, 'turns');
    const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
    const cut = async () => {
      const child = spawn(process.execPath, [entry, 'sweep'], { cwd: REPO, env, detached: true, stdio: 'ignore' });
      let names: string[] = [];
      try {
        for (let i = 0; i < 300; i++) {
          names = existsSync(turns) ? readFileSync(turns, 'utf8').trim().split('\n').filter(Boolean) : [];
          if (names.length >= 8) break;
          if (child.exitCode !== null) throw new Error(`sweep exited before the slow wave: ${child.exitCode}`);
          await wait(100);
        }
        assert.equal(names.length, 8, 'eight concurrent slow requests must start');
      } finally {
        try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* already exited */ }
        await new Promise<void>(resolve => child.once('close', () => resolve()));
      }
      return names;
    };
    rmSync(join(state, 'host-readiness', 'last.json'), { force: true });
    const one = await cut();
    // The sweep was killed mid-way: only the servers whose probe was cut off wait; the rest keep taking work, and the cut-off
    // ones come back by themselves one sweep later (policy sweep.verdict_hold_s).
    const holdMs = loadReadinessPolicy().sweep.verdictHoldS! * 1000;
    const untouched = fleet.filter(name => !one.includes(name));
    const killed = { held: one.filter(name => readinessPending(name, state)), free: untouched.filter(name => !readinessPending(name, state)),
      back: one.filter(name => !readinessPending(name, state, Date.now() + holdMs + 1000)) };
    ctx.recorder.event('killed-sweep-holds', { cutOff: one.length, held: killed.held.length, untouched: untouched.length, free: killed.free.length, backAfterOneSweep: killed.back.length });
    assert.equal(killed.held.length, one.length, 'every server whose probe was cut off waits for its lost verdict');
    assert.ok(untouched.length > 0 && killed.free.length === untouched.length, 'a server the killed sweep never reached is not held');
    assert.equal(killed.back.length, one.length, 'the cut-off servers come back by themselves after one sweep');
    rmSync(turns);
    const two = await cut();
    ctx.recorder.event('slow-waves', { one, two });
    assert.deepEqual(new Set([...one, ...two]), new Set(fleet));
    return { ok: true };
  } finally { for (const key of ['ELANOUS_STATE_DIR', 'ELANOUS_STATE_DIR_SOURCE', 'RESOURCE_FACTS_LEDGER', 'RESOURCE_FACTS_POLICY']) { const v = saved[key]; if (v === undefined) delete process.env[key]; else process.env[key] = v; } resetResourceFactsCache(); rmSync(root, { recursive: true, force: true }); }
} }];
