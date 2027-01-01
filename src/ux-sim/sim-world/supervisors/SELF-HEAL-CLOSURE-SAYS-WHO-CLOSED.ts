import assert from 'node:assert/strict';
import { setElanousConfigDir, resetElanousConfigDir } from '../../../elanous-config-dir.js';
import { resetEffectiveInstanceRoot } from '../../../instance/resolve.js';
import { runFedKpiCli } from '../../../fed-state/fed-cli.js';
import { failures, recordFailure } from '../../../kit/failure-inbox/index.js';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { liveWriteRows, sweepReadiness } from '../../../kit/host-readiness/live.js';
import { handoffGaps } from '../../../kit/host-readiness/gap-loop.js';
import { resourceLedgerPath, recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'SELF-HEAL-CLOSURE-SAYS-WHO-CLOSED', title: 'A measured host recovery says who closed it',
  async run({ universeRoot: root }) {
    const env = process.env.ELANOUS_STATE_DIR, source = process.env.ELANOUS_STATE_DIR_SOURCE;
    process.env.ELANOUS_STATE_DIR = root; process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
    resetEffectiveInstanceRoot(); setElanousConfigDir(root);
    try {
      let now = Date.now() - 60_000, available = false;
      const host: HostFact = { host: 'scene-server', roles: ['test-shard'], paid: true, paidApproved: true, hq: false, health: 'healthy', priority: 1, ncpu: 8, note: null, source: 'ledger', preemptible: true };
      recordWorldEvents([{ event: 'world-actor', at: new Date(now).toISOString(), by: 'loop:guardian', actor: { id: `vm:${host.host}`, kind: 'vm', mode: 'owner', host: host.host, meta: { roles: ['test-shard'], paid: true, paidApproved: true, preemptible: true, health: 'healthy' } } }], resourceLedgerPath(root));
      const policy = loadReadinessPolicy();
      const pass = () => sweepReadiness({ policy, done: null, hosts: [host], inboxRoot: root, role: { hqVersion: null, maxPatchLag: 0, mirrorMaxMainAgeS: 3600 }, now: () => new Date(now),
        ssh: async () => ({ status: 0, stdout: [
          'os=Linux', 'arch=aarch64', 'bun=1.3.4', 'node=v25.8.2', 'git=git version 2.43.0', 'tailnet=ok', 'repo=/srv/w/r', 'modules=/srv/w/r', 'native=ok',
          `disk_free_kb=${200 * 1048576}`, `mem_total_kb=${32 * 1048576}`, `root_free_kb=${200 * 1048576}`,
          'root_scratch=ok', 'gate_mirror=ok', 'gate_mirror_main=' + 'a'.repeat(40), 'gate_mirror_main_epoch=1000', 'gate_mirror_now=1001', `pty_spawn=${available ? 'ok' : 'failed'}`,
          `epoch=${Math.round(now / 1000)}`,
        ].join('\n'), stderr: '', startMs: now, endMs: now }),
        writeRows: rows => liveWriteRows(rows, resourceLedgerPath(root), new Date(now)),
      });
      await pass();
      const gap = failures(root).find(r => r.line.startsWith('Capability gap scene-server/B-SHARD:') && r.closed === undefined);
      assert.ok(gap, 'loss opens the shard gap');
      // An old measurement must not be promoted just because the caller asks for closure.
      await assert.rejects(handoffGaps(root, host.host, [], ['B-SHARD'], now + 1));
      assert.equal(failures(root).find(r => r.id === gap.id)?.closed, undefined);
      available = true; now += 10_000;
      await pass();
      const healed = failures(root).find(r => r.id === gap.id)!;
      assert.equal(healed.closureSource, 'automatic');
      assert.match(healed.proof!, /^host ready scene-server\/B-SHARD measured /);
      const output: string[] = [];
      assert.equal(await runFedKpiCli({ json: true }, { now: () => new Date(now), observeIdle: async () => null, print: s => output.push(s) }), 0);
      assert.equal(JSON.parse(output.at(-1)!).self_healing_rate_pct, 100);
      // A person uses the actual command, even with a host-ready proof.
      recordFailure('Manual host incident', { kind: 'host', ref: host.host, by: 'HEAL' }, root, now - 1);
      const manual = failures(root).find(r => r.line === 'Manual host incident')!;
      const result = spawnElanousSync(['fail', 'close', manual.id, '--evidence', `host ready ${host.host}`], { cwd: process.cwd(), stateDir: root, encoding: 'utf8' });
      const cmd = { ...result, stderr: result.stderr?.toString() };
      assert.equal(cmd.status, 0, cmd.stderr);
      assert.equal(failures(root).find(r => r.id === manual.id)?.closureSource, 'explicit');
      const old = structuredClone(failures(root).find(r => r.id === manual.id)!);
      available = false; now += 10_000; await pass();
      available = true; now += 10_000; await pass();
      assert.deepEqual(failures(root).find(r => r.id === old.id), old);
      return { ok: true };
    } finally {
      resetElanousConfigDir();
      if (env === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = env;
      if (source === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE; else process.env.ELANOUS_STATE_DIR_SOURCE = source;
      resetEffectiveInstanceRoot();
    }
  },
}];
