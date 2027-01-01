import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { vmProbe, withSnapshot, type CarrierSh } from '../../../land-graph/win-scenario-prlctl-transport.js';
import { fakePrl, fakeCarrierWith } from '../desktop/win-scenario-prlctl-transport.js';
import { adaptiveMemoryHost } from '../desktop/adaptive-memory-host.js';
import type { SimWorldScenario } from '../types.js';

// Admission and the actual carrier-side watcher, with only outside devices faked.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MSHQ-VM-ADAPTIVE-MEMORY-PROOF',
  title: 'VM probe defers on low or unreadable host memory',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'memory-probe'); mkdirSync(dir, { recursive: true });
    const target = { host: 'local', vm: 'sim-vm', snapshot: '{sim-snap}' };
    for (const [answer, allowed] of [['35', false], ['39.9', false], ['40', true], ['85', true], ['unknown', false]] as const) {
      const fake = fakePrl(answer === '40' ? { memoryMb: 8192, cpus: 4 } : {});
      const carrier: CarrierSh = fakeCarrierWith(() => ({ status: 0, stdout: `System-wide memory free percentage: ${answer}%\n` }));
      const result = await vmProbe(target, dir, fake.run, 1000, { carrier });
      assert.equal(fake.calls.some(call => call[0] === 'resume' || call[0] === 'start'), allowed, `start ${answer}`);
      assert.equal(result.result, allowed ? 'pass' : 'fail', `result ${answer}`);
      if (!allowed) assert.equal('error' in result && result.error, 'host-memory-unavailable');
    }
    for (const [percent, memory, cpus] of [[85, '16384', '6'], [60, '16384', '6'], [59.9, '8192', '4'], [50, '8192', '4'], [40, '8192', '4']] as const) {
      const stopped = fakePrl({ snapshotState: 'stopped' });
      const trace: string[] = [];
      const shell = fakeCarrierWith(() => { trace.push('measure'); return { status: 0, stdout: `System-wide memory free percentage: ${percent}%\n` }; });
      const carrier: CarrierSh = cmd => { if (cmd.startsWith('# ELANOUS_ADAPTIVE_WATCH_ACTIVATE')) trace.push('activate'); return shell(cmd); };
      const run: typeof stopped.run = (args, timeout) => { trace.push(args[0]!); return stopped.run(args, timeout); };
      const result = await vmProbe(target, dir, run, 1000, { carrier });
      assert.equal(result.result, 'pass', `stopped ${percent}`);
      assert.deepEqual(stopped.calls.filter(c => c[0] === 'set'), [['set', 'sim-vm', '--memsize', memory, '--cpus', cpus]], `allocation ${percent}`);
      assert.deepEqual(trace.slice(trace.indexOf('start') - 2, trace.indexOf('start') + 1), ['measure', 'activate', 'start'], `fresh measurement immediately precedes start ${percent}`);
      assert.ok(stopped.calls.findIndex(c => c[0] === 'set') < stopped.calls.findIndex(c => c[0] === 'start'), `set before start ${percent}`);
    }
    {
      const suspended = fakePrl();
      const trace: string[] = [];
      const shell = fakeCarrierWith(() => { trace.push('measure'); return { status: 0, stdout: 'System-wide memory free percentage: 60%' }; });
      const carrier: CarrierSh = cmd => { if (cmd.startsWith('# ELANOUS_ADAPTIVE_WATCH_ACTIVATE')) trace.push('activate'); return shell(cmd); };
      const run: typeof suspended.run = (args, timeout) => { trace.push(args[0]!); return suspended.run(args, timeout); };
      const result = await vmProbe(target, dir, run, 1000, { carrier });
      assert.equal(result.result, 'pass', 'matching suspended VM resumes');
      assert.deepEqual(trace.slice(trace.indexOf('resume') - 2, trace.indexOf('resume') + 1), ['measure', 'activate', 'resume'], 'fresh measurement immediately precedes resume');
      assert.equal(suspended.calls.some(c => c[0] === 'set'), false, 'suspended VM is never resized');
    }
    for (const nonStopped of ['running', 'suspended', 'paused', 'starting', 'resuming', 'suspending', 'pausing', 'stopping', 'restoring', 'snapshoting', 'reverting', 'unknown']) {
      const raced = fakePrl({ snapshotState: 'stopped' });
      let statusReads = 0;
      const run: typeof raced.run = (args, timeout) => args[0] === 'status' && ++statusReads === 2
        ? { status: 0, stdout: `VM x exist ${nonStopped}` } : raced.run(args, timeout);
      const result = await vmProbe(target, dir, run, 1000, { carrier: fakeCarrierWith(() => ({ status: 0, stdout: 'System-wide memory free percentage: 60%' })) });
      assert.equal('error' in result && result.error, 'vm-not-stopped', `state ${nonStopped} is not stopped`);
      assert.equal(raced.calls.some(c => ['set', 'start', 'resume'].includes(c[0]!)), false, `non-stopped ${nonStopped} is never resized or started`);
    }
    const oversized = fakePrl({ memoryMb: 16384 });
    const smallerTier: CarrierSh = fakeCarrierWith(() => ({ status: 0, stdout: 'System-wide memory free percentage: 50%' }));
    const blocked = await vmProbe(target, dir, oversized.run, 1000, { carrier: smallerTier });
    assert.equal('error' in blocked && blocked.error, 'suspended-memory-unavailable');
    assert.equal(oversized.calls.some(c => c[0] === 'set' || c[0] === 'resume'), false, 'oversized suspended VM stays untouched');
    const occupied = fakePrl();
    const census: typeof occupied.run = (args, ms) => args[0] === 'list' && args.includes('-a')
      ? { status: 0, stdout: '[{"status":"suspended"},{"status":"running"}]' } : occupied.run(args, ms);
    const busy = await vmProbe(target, dir, census, 1000, { carrier: smallerTier });
    assert.equal('error' in busy && busy.error, 'host-vm-busy');
    assert.equal(occupied.calls.some(c => ['snapshot-switch', 'set', 'resume', 'start'].includes(c[0])), false, 'another VM running blocks snapshot switching and startup');
    const changed = fakePrl({ snapshotState: 'stopped' }); let measurements = 0;
    const falling: CarrierSh = fakeCarrierWith(() => ({ status: 0, stdout: `System-wide memory free percentage: ${measurements++ === 0 ? 85 : 35}%` }));
    const changedResult = await vmProbe(target, dir, changed.run, 1000, { carrier: falling });
    assert.equal('error' in changedResult && changedResult.error, 'host-memory-changed', 'changed measurement is not used to start');
    assert.equal(changed.calls.some(call => call[0] === 'start'), false, 'no start after the memory tier changes');
    const failed = fakePrl();
    const result = await vmProbe(target, dir, failed.run, 1000, { carrier: fakeCarrierWith(() => ({ status: null, stdout: 'System-wide memory free percentage: 85%' })) });
    assert.equal('error' in result && result.error, 'host-memory-unavailable');
    assert.equal(failed.calls.some(call => call[0] === 'resume' || call[0] === 'start'), false);
    // Enter the production snapshot path; the watcher executes the fake carrier's
    // memory_pressure, sysctl and prlctl programs in the universe, not a copied policy.
    const safe = adaptiveMemoryHost(join(dir, 'safe'));
    const safeResult = await withSnapshot(target, fakePrl().run, async () => {
      safe.free('30');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2200);
    }, undefined, undefined, safe.sh);
    assert.equal(safe.calls(), '', '30% free with unchanged swap does not suspend');
    assert.equal('error' in safeResult && safeResult.error, false, 'safe pressure reading is accepted');
    for (const event of ['free', 'swap'] as const) {
      const host = adaptiveMemoryHost(join(dir, event));
      const machine = fakePrl();
      const outcome = await withSnapshot(target, machine.run, async () => {
        if (event === 'free') host.free('29'); else host.swap('3.00');
        const until = Date.now() + 6000;
        while (!host.calls().includes('suspend sim-vm') && Date.now() < until)
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
      }, undefined, undefined, host.sh);
      assert.match(host.calls(), /suspend sim-vm/, `${event} pressure suspends the VM`);
      assert.equal('error' in outcome && outcome.error, 'host-memory-pressure', `${event} pressure is not success`);
      assert.equal(outcome.restore.ok, true, `${event} snapshot restored`);
    }
    const host = adaptiveMemoryHost(join(dir, 'concurrent'));
    let entered!: () => void; let release!: () => void;
    const ready = new Promise<void>(r => { entered = r; });
    const hold = new Promise<void>(r => { release = r; });
    const one = fakePrl(); const two = fakePrl();
    const first = withSnapshot(target, one.run, async () => { entered(); await hold; }, undefined, undefined, host.sh);
    await ready;
    try {
      const other = await withSnapshot({ ...target, vm: 'other-vm' }, two.run, async () => {}, undefined, undefined, host.sh);
      assert.equal('error' in other && other.error, 'host-lock-unavailable', 'another process cannot start during the first VM run');
      assert.deepEqual(two.calls, [], 'competing VM is not touched');
    } finally { release(); }
    assert.equal((await first).restore.ok, true, 'first VM restores before releasing the host lock');
    const replacedOwner = adaptiveMemoryHost(join(dir, 'replaced-owner'));
    const ownership = await withSnapshot(target, fakePrl().run, async () => {
      writeFileSync(join(replacedOwner.lock, 'owner'), 'different-owner');
    }, undefined, undefined, replacedOwner.sh);
    assert.equal('error' in ownership && ownership.error, 'host-lock-release', 'another owner is never released');
    assert.equal(existsSync(join(replacedOwner.lock, 'owner')), true, 'replacement lock survives');
    ctx.recorder.event('vm-memory-policy', { cases: 9 });
    return { ok: true };
  },
}];
