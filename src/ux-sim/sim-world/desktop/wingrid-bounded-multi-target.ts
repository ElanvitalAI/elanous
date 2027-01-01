import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runOfficeJob, type OfficeHost } from '../../../rtcu/office-fanout-job.js';
import { stopOfficeFromNativeHand } from '../../../office/stop-all.js';
import { restorePrlSnapshot, type PrlRun } from '../../../land-graph/win-scenario-prlctl-transport.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WINGRID-SENTENCE-TO-MANY-HAS-A-LIMIT',
  title: 'Bound and stop work across Windows carriers',
  async run(ctx) {
    // source: graphs/policies/office-fanout.yaml (throttleLimit); the contract asks for ten PCs on three carriers.
    const ids = Array.from({ length: 10 }, (_, i) => `pc-${i + 1}`);
    const carrier = (id: string) => `carrier-${(ids.indexOf(id) % 3) + 1}`;
    const limit = 2;
    async function exercise(failRestore: boolean) {
      const targets = failRestore ? [ids[0]!] : ids;
      const started = new Set<string>();
      const restored = new Set<string>();
      let releases = 0;
      const active = new Map<string, number>();
      const peaks = new Map<string, number>();
      const lockRun: PrlRun = args => ({ status: 0, stdout: `ID: 00000000-0000-0000-0000-${String(ids.indexOf(args[2]!) + 1).padStart(12, '0')}` });
      const host: OfficeHost = {
        owner: `scene-${ctx.engine}-${ctx.seed}`,
        target: pc => ({ handle: pc.id, stopInputs: async () => true, cancelJobs: async () => true, onReconnect: () => () => {} }),
        ledger: async () => targets.map(id => ({ id, tags: ['office'] })),
        plan: async task => [{ layer: 'cim', task, readOnly: true }],
        stopped: () => false,
        screenAdmission: async () => 'needs-human',
        remoteAct: async () => { throw Error('Unexpected screen action'); },
        subCaptain: async pc => {
          if (!failRestore && pc.id === 'pc-4') {
            // Stop the real office run after the fourth fake PC starts; its work never returns.
            void stopOfficeFromNativeHand();
            return await new Promise<never>(() => {});
          }
          const file = join(ctx.universeRoot, `${pc.id}.txt`);
          writeFileSync(file, 'result');
          return { status: 'done', reason: 'Finished', file };
        },
        guests: {
          fits: () => limit, owned: () => true,
          // source: src/land-graph/win-scenario-prlctl-transport.ts prlVmLock minimum TTL.
          lock: { run: lockRun, sh: command => {
            if (command.includes('owner=$(cat')) releases++;
            return { status: 0, stdout: command.includes('mkdir -p') ? 'got' : '' };
          }, dir: 'sim-locks', ttlSec: 60 },
          wake: async pc => {
            started.add(pc.id);
            const c = carrier(pc.id), count = (active.get(c) ?? 0) + 1;
            active.set(c, count); peaks.set(c, Math.max(peaks.get(c) ?? 0, count));
            return true;
          },
          sleep: async pc => {
            const device: PrlRun = args => args[0] === 'snapshot-switch'
              ? { status: failRestore ? 1 : 0, stdout: '' }
              : { status: 0, stdout: `VM ${pc.id} suspended` };
            const result = restorePrlSnapshot({ host: carrier(pc.id), vm: pc.id, snapshot: 'base' }, device);
            active.set(carrier(pc.id), active.get(carrier(pc.id))! - 1);
            if (result.ok) restored.add(pc.id);
            return result.ok ? true : { restoreFailed: true as const };
          },
          combine: async () => 'Combined',
        },
        publish: async () => {},
      };
      const receipt = await runOfficeJob({ kind: 'office-fanout', targetTags: ['office'], task: 'Run job' }, host, undefined, limit);
      return { receipt, started, restored, peaks, active, releases };
    }
    const stopped = await exercise(false);
    assert(stopped.started.has('pc-4'), 'Fourth PC must start and hang before stop');
    assert.equal(stopped.peaks.size, 3, 'Started PCs span all three carriers');
    assert([...stopped.peaks.values()].every(peak => peak <= 2), 'No carrier exceeds two concurrent PCs');
    assert.deepEqual(stopped.receipt.deviceReceipts?.map(row => row.device), ids, 'All ten PCs have final rows');
    assert.deepEqual([...stopped.restored].sort(), [...stopped.started].sort(), 'Every started PC is restored');
    assert([...stopped.active.values()].every(count => count === 0), 'No PC remains active after cleanup');
    const unstarted = ids.filter(id => !stopped.started.has(id));
    assert(unstarted.length > 0, 'Stop leaves unstarted targets');
    for (const id of unstarted) assert.equal(stopped.receipt.failures.find(row => row.pc === id)?.reason, 'Stopped before starting');
    const failed = await exercise(true);
    assert(failed.started.has('pc-1'));
    assert(!failed.restored.has('pc-1'));
    assert.equal(failed.releases, 0, 'A failed restore retains the VM lock');
    assert.equal(failed.receipt.status, 'needs-human');
    assert.equal(failed.receipt.failures[0]?.reason, 'Could not restore guest snapshot');
    ctx.recorder.event('office.bounded-stop', { started: [...stopped.started], restored: [...stopped.restored], peaks: [...stopped.peaks] });
    return { ok: true };
  },
}];
