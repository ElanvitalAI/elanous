import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { liveTailnetPresence, liveTailnetProbeError, liveTransientPeer, resetTailnetMemo } from '../../../kit/resource-facts/availability.js';
import { checkHqNetwork, runHostAvailabilityPulse } from '../../../kit/resource-facts/availability-pulse.js';
import { hqNetworkDegraded } from '../../../kit/resource-facts/availability.js';
import { probeHost } from '../../../guardian-agent/hosts.js';
import { readResourceLedger } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { dirname, join } from 'node:path';
import { PATH_REQUIRED_SCENES_POLICY_PATH, runPathRequiredScenesCli } from '../../../../scripts/ratchets/path-required-scenes.js';
import { postFetchRace } from './rail-post-fetch-race.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as railProof } from './GOAL-RAIL-EXPECTED-SHA-RACE-PROOF.js';
import { simWorldScenarios as tailnetProof } from './TAILNET-ERR-TRANSIENT-PRESERVE.js';
import { simWorldScenarios as recoveryProof } from '../ops/fu-recovery-ed73e9cb7f4d3799ac1c-14.js';

// Partial evidence: C1 and C4. The remaining findings need their own real-path cases.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CORE-FINDINGS-OTHER', title: 'Required-scene pending owner and scene',
  async run(ctx) {
    const race = await postFetchRace(ctx.universeRoot);
    assert.deepEqual(race, { rc: 0, fetchedAtInstall: true, hostHas: true, pinHas: true, errors: [] });
    for (const mode of ['unrelated', 'unavailable'] as const) {
      const rejected = await postFetchRace(ctx.universeRoot, mode);
      assert.equal(rejected.rc, 1);
      assert.equal(rejected.fetchedAtInstall, true);
      assert.match(rejected.errors.join(' '), /installed SHA mismatch/);
    }
    ctx.recorder.event('post-fetch-race', race);
    const chain = 'src/ux-sim/sim-world/fleet/capsule-e2e-chain.sim.test.ts';
    const policy = join(ctx.universeRoot, PATH_REQUIRED_SCENES_POLICY_PATH);
    mkdirSync(dirname(policy), { recursive: true });
    const run = (scene: string, cell: string) => {
      writeFileSync(policy, JSON.stringify({ schema: 1, rules: [{ id: 'fleet', paths: ['src/worker/'], scenes: [scene] }],
        pending: [{ scene, cell, on_missing: 'skip-until-present' }] }));
      const lines: string[] = [];
      const code = runPathRequiredScenesCli(['--json', '--changed', 'src/worker/a.ts'], ctx.universeRoot,
        { log: line => lines.push(line), error: line => lines.push(line) });
      return { code, lines };
    };
    const allowed = run(chain, 'FLEET-E2E-INTEGRATION-SCENE');
    assert.equal(allowed.code, 0);
    assert.deepEqual(JSON.parse(allowed.lines[0]!).skipped, [chain]);
    for (const [scene, cell] of [[chain, 'NEXT'], ['z.test.ts', 'FLEET-E2E-INTEGRATION-SCENE']]) {
      const rejected = run(scene!, cell!);
      assert.equal(rejected.code, 1);
      assert.match(rejected.lines[0]!, /Invalid pending scene/);
    }
    ctx.recorder.event('pending-owner-scene', { allowed: 1, rejected: 2 });
    // Preserve the original proof scenarios rather than copying their assertions.
    for (const proof of [railProof[0]!, tailnetProof[0]!]) {
      const outcome = await proof.run(ctx);
      assert.equal(outcome.ok, true, `${proof.id}: ${JSON.stringify(outcome)}`);
    }
    // Run the original recovery proof in its own universe, without changing its assertions.
    const recoveryRoot = join(ctx.universeRoot, 'recovery-original');
    mkdirSync(recoveryRoot, { recursive: true });
    const recoveryExit = process.exitCode;
    try {
      const outcome = await recoveryProof[0]!.run({ ...ctx, universeRoot: recoveryRoot });
      assert.equal(outcome.ok, true, `original recovery proof: ${JSON.stringify(outcome)}`);
    } finally {
      process.exitCode = recoveryExit;
      rmSync(recoveryRoot, { recursive: true, force: true });
    }
    // Use the real status cache, SSH probe and ledger writer. Executables are
    // synthetic external boundaries; neither tailscale nor SSH can reach a network.
    const root = join(ctx.universeRoot, 'cache-enobufs');
    mkdirSync(root, { recursive: true });
    const oldPath = process.env.PATH, oldState = process.env.ELANOUS_STATE_DIR;
    const oldConfig = getElanousConfigDirOverride(), oldSource = getElanousConfigDirOverrideSource();
    const oldClock = Date.now;
    let now = oldClock();
    try {
      setElanousConfigDir(root);
      process.env.ELANOUS_STATE_DIR = root;
      process.env.PATH = root;
      Date.now = () => now;
      const peers = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`p${i}`, {
        HostName: `spot-${i}`, DNSName: `spot-${i}.example.`, TailscaleIPs: [`100.64.0.${i + 1}`], Online: false, Ephemeral: true,
      }]));
      const fixture = join(root, 'status.json');
      writeFileSync(fixture, JSON.stringify({ BackendState: 'Running', Peer: peers }));
      writeFileSync(join(root, 'tailscale'), `#!/bin/sh\n/bin/cat '${fixture}'\n`, { mode: 0o755 });
      writeFileSync(join(root, 'ssh'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      resetTailnetMemo();
      assert.equal(liveTailnetPresence('spot-0'), 'offline');
      assert.equal(liveTransientPeer('spot-0'), true);
      // Overflow the real spawn buffer, rather than calling the parser directly.
      writeFileSync(join(root, 'tailscale'), '#!/bin/sh\n/usr/bin/head -c 70000000 /dev/zero\n', { mode: 0o755 });
      now += 24 * 60 * 60 * 1000;
      const error = liveTailnetProbeError();
      assert.equal(error?.probe, 'tailnet-status');
      assert.equal(error?.reason, 'ENOBUFS');
      assert.equal(liveTailnetPresence('spot-0'), 'unknown');
      assert.equal(Array.from({ length: 12 }, (_, i) => liveTransientPeer(`spot-${i}`)).every(Boolean), true);
      const ssh = ((_command: string, args: readonly string[]) => args.includes('spot-0')
        ? { status: 255, stdout: '', stderr: 'ssh: Connection timed out' }
        : { status: 0, stdout: '8\n2.5\n8388608\n104857600\n', stderr: '' }) as unknown as typeof import('node:child_process').spawnSync;
      const spot = probeHost('spot-0', { ssh });
      assert.equal(spot.reachable, false);
      assert.equal(spot.rc, 255);
      const probes = [spot, ...Array.from({ length: 11 }, (_, i) => probeHost(`spot-${i + 1}`, { ssh: (() => ({ status: 255, stdout: '', stderr: 'ssh: Connection timed out' })) as unknown as typeof import('node:child_process').spawnSync })),
        ...Array.from({ length: 3 }, (_, i) => probeHost(`worker-${i}`, { ssh }))];
      const events: string[] = [];
      const ledger = join(root, 'ledger.jsonl');
      const written = runHostAvailabilityPulse(probes, new Date(now), root, {
        checkHq: () => checkHqNetwork('https://invalid.example', error, () => ({ status: 0 })),
        poolSize: () => 3, publish: event => { events.push(event); }, card: () => null, transientPeer: liveTransientPeer,
      }, ledger);
      assert.equal(events.includes('hq-network-degraded'), false);
      assert.equal(hqNetworkDegraded(root), false, 'transient SSH failures must not open the HQ hold');
      assert.equal(existsSync(join(root, 'loop-agents', 'guardian', 'hq-network.json')), false);
      assert.ok(written >= 3);
      const worker = foldWorld(readResourceLedger(ledger), new Date(now)).actors.find(a => a.id === 'host:worker-0');
      assert.equal(worker?.meta?.health, 'healthy');
      assert.equal(worker?.meta?.load1, 2.5);
      assert.equal(worker?.meta?.ncpu, 8);
      assert.equal(worker?.meta?.factsAt, new Date(now).toISOString());
      assert.deepEqual(JSON.parse(readFileSync(join(root, 'loop-agents', 'guardian', 'tailnet-transient.json'), 'utf8')).includes('spot-0'), true);
      ctx.recorder.event('enobufs-transient-pulse', { status: error?.reason, spot: spot.rc, written, worker: worker?.meta?.load1 });
    } finally {
      Date.now = oldClock;
      if (oldPath === undefined) delete process.env.PATH; else process.env.PATH = oldPath;
      if (oldState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldState;
      if (oldConfig === undefined) resetElanousConfigDir(); else setElanousConfigDir(oldConfig, oldSource);
      resetTailnetMemo();
      rmSync(root, { recursive: true, force: true });
    }
    return { ok: true };
  },
}];
