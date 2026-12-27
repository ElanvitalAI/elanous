import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runOfficeJob, type OfficeHost } from '../../../rtcu/office-fanout-job.js';
import type { PrlRun } from '../../../land-graph/win-scenario-prlctl-transport.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MULTIOS-GUESTS-SIDE-BY-SIDE', title: 'Three guests close the month together',
  async run(ctx) {
    const ids = ['Branch A', 'Branch B', 'Branch C'];
    const values = [1200, 800, 450];
    async function exercise(capacity: number, fail: boolean, pressStop: boolean) {
      let stopped = false, active = 0, peak = 0, card = '';
      const starts: string[] = [], wakes: string[] = [], sleeps: string[] = [], tasks: string[] = [];
      const states = new Map(ids.map(id => [id, 'suspended']));
      const run: PrlRun = args => {
        const [verb, id] = args;
        if (verb === 'list') return { status: 0, stdout: `ID: 00000000-0000-0000-0000-00000000000${ids.indexOf(args[2]!) + 1}\n` };
        if (!id || !states.has(id)) return { status: 1, stdout: '' };
        if (verb === 'resume') states.set(id, 'running');
        else if (verb === 'suspend') states.set(id, 'suspended');
        else if (verb !== 'status') return { status: 1, stdout: '' };
        return { status: 0, stdout: `VM ${id} exist ${states.get(id)}\n` };
      };
      const host: OfficeHost = {
          owner: 'fixture', target: pc => ({ handle: pc.id, stopInputs: async () => true, cancelJobs: async () => true, onReconnect: () => () => {} }),
        ledger: async () => ids.map(id => ({ id, tags: ['branch'] })),
        plan: async task => [{ layer: 'cim', task, readOnly: true }],
        stopped: () => stopped,
        screenAdmission: async () => 'needs-human', remoteAct: async () => { throw Error('Unexpected screen access'); },
        subCaptain: async (pc, step) => {
          starts.push(pc.id); tasks.push(step.task); active++; peak = Math.max(peak, active);
          await new Promise(resolve => setTimeout(resolve, 5)); active--;
          if (pressStop) stopped = true;
          if (fail && pc.id === ids[1]) { states.set(pc.id, 'stopped'); return { status: 'failed', reason: 'Switched off while working' }; }
          const file = join(ctx.universeRoot, `amount-${ids.indexOf(pc.id)}-${capacity}-${fail}-${pressStop}`);
          writeFileSync(file, String(values[ids.indexOf(pc.id)]));
          return { status: 'done', reason: 'Finished', file };
        },
        guests: {
          fits: () => capacity, owned: () => true,
          lock: { run, sh: command => ({ status: 0, stdout: command.includes('mkdir -p') ? 'got' : '' }), dir: 'sim-locks', ttlSec: 60 },
          wake: async pc => { wakes.push(pc.id); return run(['resume', pc.id], 1000).status === 0 && states.get(pc.id) === 'running'; },
          sleep: async pc => { sleeps.push(pc.id); return run(['suspend', pc.id], 1000).status === 0 && states.get(pc.id) === 'suspended'; },
          combine: async files => `Total ${files.reduce((sum, entry) => sum + Number(readFileSync(entry.file, 'utf8')), 0)}`,
        },
        publish: async (_receipt, output) => { card = output.result; },
      };
      const receipt = await runOfficeJob({ kind: 'office-fanout', targetTags: ['branch'], task: 'Close the month' }, host);
      return { receipt, card, peak, starts, wakes, sleeps, tasks, states };
    }
    const partial = await exercise(2, true, false);
    assert.equal(partial.peak, 2);
    assert.deepEqual(partial.starts, ids);
    assert.deepEqual(partial.tasks, ['Close the month', 'Close the month', 'Close the month']);
    assert.deepEqual(partial.receipt.success, [ids[0], ids[2]]);
    assert.equal(partial.receipt.failures[0]?.pc, ids[1]);
    assert.match(partial.card, /2 done, 1 not done: Branch B: Switched off while working/);
    assert.match(partial.card, /Total 1650/);
    assert.deepEqual([...partial.sleeps].sort(), [...partial.wakes].sort());
    const serial = await exercise(1, false, false);
    assert.equal(serial.peak, 1);
    assert.match(serial.card, /3 done, 0 not done; guests ran one at a time/);
    assert.match(serial.card, /Total 2450/);
    assert.deepEqual([...serial.sleeps].sort(), [...serial.wakes].sort());
    assert.ok([...partial.states.values()].every(state => state === 'suspended'));
    const stopped = await exercise(2, false, true);
    assert.deepEqual(stopped.starts, [ids[0], ids[1]]);
    assert.deepEqual([...stopped.sleeps].sort(), [...stopped.wakes].sort());
    assert.ok([...stopped.states.values()].every(state => state === 'suspended'));
    assert.equal(stopped.receipt.success.length, 0);
    ctx.recorder.event('guest.fanout', { card: partial.card, peak: partial.peak, serial: serial.card, stopped: stopped.card });
    ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 3 });
    return { ok: true };
  },
}];
