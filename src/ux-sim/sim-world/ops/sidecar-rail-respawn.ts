import { deepStrictEqual, equal, ok } from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { homeoRoot, readJson } from '../../../kit/homeostasis/ledger.js';
import { currentElnBin, outerPorts } from '../../../kit/homeostasis/live.js';
import { outerPass } from '../../../kit/homeostasis/outer.js';
import { parseKitPolicy, readKitPolicyRaw } from '../../../kit/homeostasis/spec.js';
import { liveInstallProbe } from '../../../kit/serve-upgrade-watch/index.js';
import { spawnSceneChild } from '../scene-children.js';
import type { SimWorldScenario } from '../types.js';

async function until(ready: () => boolean, message: string) {
  const deadline = Date.now() + 10_000;
  while (!ready()) {
    ok(Date.now() < deadline, message);
    await new Promise(r => setTimeout(r, 10));
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIDECAR-RAIL-RESPAWN',
  title: 'One rail pass replaces 0.4.8 homeostasis sidecars with 0.4.10 and leaves zero drift',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'rail-'));
    const inner = join(homeoRoot(root), 'inner');
    const agents = ['guardian', 'run-doctor', 'train-manager'];
    const policy = parseKitPolicy(readKitPolicyRaw()).policy!;
    const ports = outerPorts(root, policy);
    const current = join(root, 'current');
    const driver = resolve(import.meta.dir, '../../../kit/homeostasis/scene-respawn-sidecar.ts');
    function install(version: string, commit: string) {
      const dir = join(root, 'versions', version);
      const pkg = join(dir, 'node_modules', 'elanous');
      mkdirSync(join(pkg, 'bin'), { recursive: true });
      writeFileSync(join(dir, 'install.json'), JSON.stringify({ version, commit }));
      writeFileSync(join(pkg, 'bin', 'elanous.mjs'), `import ${JSON.stringify(driver)};\n`);
      return pkg;
    }
    const old = install('0.4.8', 'a'.repeat(40));
    symlinkSync('versions/0.4.8', current);
    const probe = liveInstallProbe(old)!;
    const children = new Map<string, ReturnType<typeof spawnSceneChild>>();
    const incidents: string[] = [];
    const drained: string[] = [];
    const started = Date.now();
    function start(id: string, delay = 0) {
      const bin = realpathSync(currentElnBin(old));
      const child = spawnSceneChild(process.execPath, [bin, root, id, resolve(bin, '../..'), String(delay)], { stdio: 'ignore' });
      children.set(id, child);
      ok(child.pid);
      return { ok: true, line: `pid ${child.pid}` };
    }
    const pending = () => readJson<number>(join(inner, 'guardian.in-sample')) ?? 0;
    try {
      for (const id of agents) start(id, id === 'guardian' ? 150 : 0);
      await until(() => agents.every(id => ports.heartbeat(id)?.build === '0.4.8@aaaaaaaaaaaa')
        && pending() > ports.heartbeat('guardian')!.seq, 'waiting for 0.4.8 guardian mid-sample');
      const previous = new Map(children);
      install('0.4.10', 'b'.repeat(40));
      symlinkSync('versions/0.4.10', join(root, 'next'));
      renameSync(join(root, 'next'), current);

      const pass = outerPass('OP', agents, policy, {
        ...ports,
        currentBuild: () => probe.installed()?.id ?? null,
        isInner: (id, pid) => previous.get(id)?.pid === pid,
        drainInner(id, pid) {
          const seq = pending();
          if (id === 'guardian') ok(seq > ports.heartbeat(id)!.seq);
          ok(previous.get(id)!.kill('SIGTERM'));
          const deadline = Date.now() + 5000;
          const wait = new Int32Array(new SharedArrayBuffer(4));
          while (!existsSync(join(inner, `${id}.${pid}.exited`))) {
            ok(Date.now() < deadline, `${id} did not drain`);
            Atomics.wait(wait, 0, 0, 10);
          }
          // Read before the replacement can overwrite the old process's lease.
          if (id === 'guardian') {
            const lease = readJson<{ phase: string; seq: number; build: string; pid: number }>(
              join(homeoRoot(root), 'sample-lease-guardian.json'));
            ok(lease);
            deepStrictEqual([lease.phase, lease.seq, lease.build, lease.pid], ['committed', seq, '0.4.8@aaaaaaaaaaaa', pid]);
          }
          drained.push(id);
          return true;
        },
        spawnInner(id) { ok(drained.includes(id)); return start(id); },
        reportIncident(row) { if (!row.resolved) incidents.push(row.key); },
        fact: () => ({ atMs: Date.now(), why: 'ok' }),
        peerBeat: () => new Date().toISOString(),
        seatPulse: () => null, triggerRegistered: () => true,
        door: () => { throw new Error('Unexpected external door'); },
        kill: () => { throw new Error('Expected a graceful drain'); },
        record: () => {}, finding: () => {}, facts: () => {}, card: () => false,
      });
      equal(pass.inner.length, 3);
      deepStrictEqual(incidents.sort(), [
        'loops.sidecar-stale-install:guardian', 'loops.sidecar-stale-install:run-doctor', 'loops.sidecar-stale-install:train-manager',
      ]);
      await until(() => agents.every(id => previous.get(id)!.exitCode === 0
        && ports.heartbeat(id)?.pid === children.get(id)!.pid), 'waiting for old exits and replacement heartbeats');
      const drift = agents.filter(id => ports.heartbeat(id)?.build !== '0.4.10@bbbbbbbbbbbb');
      ctx.recorder.event('sidecar.rail-respawn', { drained, incidents, drift });
      deepStrictEqual(drift, []);
      ctx.recorder.event('simkit.metric', { calls: pass.inner.length, completed: drained.length, hints: 0, tasks: 3, timeMs: Date.now() - started });
      return { ok: true };
    } finally {
      for (const child of children.values()) if (child.exitCode === null) child.kill('SIGTERM');
    }
  },
}];
