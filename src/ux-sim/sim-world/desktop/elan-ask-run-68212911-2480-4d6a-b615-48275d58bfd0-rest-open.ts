import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runOfficeJob, type OfficeHost } from '../../../rtcu/office-fanout-job.js';
import { DEFAULT_CLONE_STORAGE } from '../../../kit/resource-facts/defaults.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-ASK-RUN-68212911-2480-4D6A-B615-48275D58BFD0-REST-OPEN',
  title: 'Bounded office work restores stopped guests and reports restoration failures',
  async run(ctx) {
    const ids = ['PC 1', 'PC 2', 'PC 3', 'PC 4', 'PC 5', 'PC 6', 'PC 7', 'PC 8', 'PC 9', 'PC 10'];
    const carrier = (id: string) => ids.indexOf(id) % 3;
    async function exercise(mode: 'complete' | 'stop' | 'restore-fails') {
      let stop = false, releases = 0;
      const started: string[] = [], restored: string[] = [];
      const active = [0, 0, 0], peak = [0, 0, 0];
      const hostFor = (id: string) => mode === 'restore-fails' ? 0 : carrier(id);
      const host: OfficeHost = {
        owner: `rest-open-${mode}`, stateRoot: ctx.universeRoot,
        target: pc => ({ handle: pc.id, stopInputs: async () => true, cancelJobs: async () => true, onReconnect: () => () => {} }),
        ledger: async () => ids.map(id => ({ id, tags: ['office'] })),
        plan: async () => [{ layer: 'cim', task: 'Read', readOnly: true }], stopped: () => stop,
        screenAdmission: async () => 'needs-human', remoteAct: async () => { throw Error('Unexpected screen'); },
        subCaptain: async pc => {
          if (mode === 'stop' && pc.id === 'PC 4') {
            stop = true;
            return await new Promise<never>(() => {}); // The target ignores cancellation forever.
          }
          await new Promise(resolve => setTimeout(resolve, 5));
          return { status: 'done', reason: 'Read', file: `${pc.id}.txt` };
        },
        guests: {
          fits: () => 2, owned: () => true,
          lock: {
            run: args => ({ status: 0, stdout: `ID: 00000000-0000-0000-0000-${String(ids.indexOf(args[2]!) + 1).padStart(12, '0')}\n` }),
            sh: command => {
              if (command.includes('owner=$(cat')) releases++;
              if (mode !== 'restore-fails') return { status: 0, stdout: command.includes('mkdir -p') ? 'got' : '' };
              const remote = command.replaceAll(dirname(DEFAULT_CLONE_STORAGE.places), join(ctx.universeRoot, 'restore-carrier'));
              const result = spawnSync('sh', ['-c', remote], { env: { ...process.env, HOME: ctx.universeRoot }, encoding: 'utf8' });
              return { status: result.status, stdout: result.stdout ?? '' };
            },
            dir: 'sim-locks', ttlSec: 60,
          },
          wake: async pc => {
            started.push(pc.id);
            const c = hostFor(pc.id); active[c]++; peak[c] = Math.max(peak[c]!, active[c]!);
            return true;
          },
          sleep: async pc => {
            if (mode === 'restore-fails' && pc.id === 'PC 1') return { restoreFailed: true };
            active[hostFor(pc.id)]--; restored.push(pc.id); return true;
          },
          combine: async () => 'Combined',
        },
        publish: async () => {},
      };
      const receipt = await runOfficeJob({ kind: 'office-fanout', targetTags: ['office'], task: 'Read' }, host, undefined, 2);
      return { receipt, started, restored, active, peak, releases };
    }
    const complete = await exercise('complete');
    assert.deepEqual(complete.receipt.deviceReceipts?.map(row => row.device), ids);
    assert.deepEqual(complete.receipt.success, ids);
    assert.equal(complete.receipt.status, 'done');
    assert.deepEqual(complete.started, ids);
    assert(complete.peak.every(peak => peak <= 2));
    assert.deepEqual(complete.active, [0, 0, 0]);

    const stopped = await exercise('stop');
    assert(stopped.started.includes('PC 4'), 'The nonresponding target actually started');
    assert.equal(stopped.receipt.failures.find(row => row.pc === 'PC 4')?.reason, 'Stopped');
    assert.deepEqual(stopped.receipt.deviceReceipts?.map(row => row.device), ids);
    assert.deepEqual([...stopped.restored].sort(), [...stopped.started].sort());
    assert.deepEqual(stopped.active, [0, 0, 0]);
    assert(stopped.peak.every(peak => peak <= 2));
    const unstarted = ids.filter(id => !stopped.started.includes(id));
    assert(unstarted.length > 0);
    for (const id of unstarted) assert.equal(stopped.receipt.failures.find(row => row.pc === id)?.reason, 'Stopped before starting');
    assert.notEqual(stopped.receipt.status, 'done');

    const failed = await exercise('restore-fails');
    assert(failed.started.includes('PC 1'));
    assert(!failed.restored.includes('PC 1'));
    assert.equal(failed.releases, failed.started.length - 1, 'The failed guest keeps its lock');
    assert.equal(failed.peak[0], 2, 'The carrier reaches its limit');
    assert(failed.peak.every(peak => peak <= 2), 'A failed restore still occupies carrier capacity');
    assert(failed.started.length < 10, 'No further PCs are admitted after a failed restore');
    assert.deepEqual(failed.active, [1, 0, 0]);
    for (const id of ids.filter(id => !failed.started.includes(id)))
      assert.equal(failed.receipt.failures.find(row => row.pc === id)?.reason, 'Stopped before starting');
    assert.equal(failed.receipt.status, 'needs-human');
    assert.equal(failed.receipt.failures.find(row => row.pc === 'PC 1')?.reason, 'Could not restore guest snapshot');
    assert.deepEqual(failed.receipt.deviceReceipts?.map(row => row.device), ids);
    assert(existsSync(join(ctx.universeRoot, 'restore-carrier', 'office-carrier')), 'An unsafe carrier retains its reservation');
    const blocked = await exercise('restore-fails');
    assert.deepEqual(blocked.started, []);
    assert.deepEqual(blocked.receipt.deviceReceipts?.map(row => row.device), ids);
    assert(blocked.receipt.failures.every(row => row.reason === 'Carrier busy; not started'));
    ctx.recorder.event('office.rest-open', { complete: complete.peak, stopped: stopped.started, restored: stopped.restored, failure: failed.receipt.failures });
    // Two independent jobs use distinct VMs on the same simulated carrier.
    let active = 0, peak = 0, completed = 0;
    const carrierRoot = dirname(DEFAULT_CLONE_STORAGE.places);
    const simulatedCarrierRoot = join(ctx.universeRoot, 'carrier-shared');
    async function concurrentRun(run: number) {
      const targets = ids.map(id => `${run} ${id}`);
      const accountHome = join(ctx.universeRoot, `account-${run}`);
      mkdirSync(accountHome, { recursive: true });
      const host: OfficeHost = {
        owner: `rest-open-concurrent-${run}`, stateRoot: ctx.universeRoot,
        target: pc => ({ handle: pc.id, stopInputs: async () => true, cancelJobs: async () => true, onReconnect: () => () => {} }),
        ledger: async () => targets.map(id => ({ id, tags: ['office'] })),
        plan: async () => [{ layer: 'cim', task: 'Read', readOnly: true }], stopped: () => false,
        screenAdmission: async () => 'needs-human', remoteAct: async () => { throw Error('Unexpected screen'); },
        subCaptain: async pc => {
          await new Promise(resolve => setTimeout(resolve, 20));
          return { status: 'done', reason: 'Read', file: `${pc.id}.txt` };
        },
        guests: {
          fits: () => 2, owned: () => true,
          lock: {
            run: args => ({ status: 0, stdout: `ID: 00000000-0000-0000-0000-${String(run * 10 + targets.indexOf(args[2]!) + 1).padStart(12, '0')}\n` }),
            sh: command => {
              const remote = command.replaceAll(carrierRoot, simulatedCarrierRoot);
              const result = spawnSync('sh', ['-c', remote], { env: { ...process.env, HOME: accountHome }, encoding: 'utf8' });
              return { status: result.status, stdout: result.stdout ?? '' };
            }, dir: 'sim-locks', ttlSec: 60,
          },
          wake: async () => { active++; peak = Math.max(peak, active); return true; },
          sleep: async () => { active--; return true; },
          combine: async () => 'Combined',
        },
        publish: async () => {},
      };
      const receipt = await runOfficeJob({ kind: 'office-fanout', targetTags: ['office'], task: 'Read' }, host, undefined, 2);
      assert.deepEqual(receipt.deviceReceipts?.map(row => row.device), targets);
      completed += receipt.success.length;
      return receipt;
    }
    const overlapping = await Promise.all([concurrentRun(1), concurrentRun(2)]);
    assert.equal(active, 0);
    assert(completed > 0, 'The carrier must perform work');
    assert.equal(peak, 2);
    assert(overlapping.some(receipt => receipt.failures.length === 10 && receipt.failures.every(row => row.reason === 'Carrier busy; not started')));
    const retried = await concurrentRun(2);
    assert.equal(retried.status, 'done', 'A restored carrier accepts another run');
    assert.equal(retried.success.length, 10);
    ctx.recorder.event('office.concurrent-carrier', { peak, limit: 2 });
    if (peak > 2) {
      const reason = 'Independent office runs exceed carrier capacity';
      return simWorldFailure(`Carrier peak ${peak} exceeds limit 2`, reason);
    }
    return { ok: true };
  },
}];
