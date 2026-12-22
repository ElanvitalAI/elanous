import { createScreenLedger } from '../../../../apps/desktop/src/computer-use-ledger.js';
import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { createComputerUseProvider } from '../../../graph-runner/capability-providers/computer-use.js';
import { createNativeComputerUseHost } from '../../../graph-runner/capability-providers/computer-use-host-native.js';
import { cmd, supervisedBrain } from '../elan/rtcu-elan-supervisor.js';
import type { SimWorldScenario } from '../types.js';

// Synthetic interruption at the real provider -> native host -> input boundary.
// Process lifecycle edges (setsid, double-fork, sync-busy, reaper, Windows process
// handling, inherited-fd): n/a; this change owns no child process lifecycle.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RTCU-LONG-TASK-CHECKPOINT-PROOF',
  title: 'Interrupted native screen task resumes once without repeating acknowledged input',
  async run(ctx) {
    const plan = [cmd('click 12 34', 1), cmd('type hello', 2)];
    const applied: string[] = [];
    let attempt = 0;
    const graphId = 'checkpoint-scene';
    const nodeId = 'screen';
    const runId = 'interrupted-task';
    async function invoke(resume: boolean, mode: 'interrupt' | 'resume' | 'uncertain' = 'resume', changed = false, root = ctx.universeRoot) {
      const controller = new AbortController();
      const brain = supervisedBrain(root, changed ? [cmd('click 99 99', 1), plan[1]!] : plan);
      if (mode === 'interrupt') {
        const commands = brain.session.commands;
        let reads = 0;
        brain.session.commands = async () => {
          if (reads++) { controller.abort(); return []; }
          const envelopes = await commands();
          return envelopes.map(e => ({ ...e, data: { cmds: [plan[0]] } }));
        };
      }
      const host = createNativeComputerUseHost({
        gateway: brain.host.gateway, policy: brain.host.policy, supervisor: brain.host.supervisor,
        transport: brain.host.transport, brain: (request, signal) => brain.host.bind(request, signal),
        screen: { ledger: createScreenLedger({ dir: join(root, `screen-${attempt++}`), allowedApps: ['FixtureApp'] }),
          // The frame covers the planned click (12, 34): main stops out-of-frame clicks as a scope violation.
          capture: async () => ({ app: 'FixtureApp', width: 64, height: 64, pixels: new Uint8Array(64 * 64 * 4), regions: [] }) },
        backend: { platform: 'synthetic', async apply(command) {
          applied.push(command.line);
          if (mode === 'uncertain') { controller.abort(); throw Error('Interrupted during input'); }
          return { applied: true };
        } },
      });
      return createComputerUseProvider(host)({ graphId, nodeId, runId, outputs: {}, signal: controller.signal,
        input: { goal: 'Complete the screen form', target_app: 'FixtureApp', mode: 'drive', resume } });
    }
    assert.equal((await invoke(false, 'interrupt')).outcome, 'failed');
    assert.deepEqual(applied, ['click 12 34']);
    assert.equal((await invoke(false)).outcome, 'needs-human');
    assert.equal((await invoke(true, 'resume', true)).outcome, 'needs-human');
    assert.deepEqual(applied, ['click 12 34']);
    assert.equal((await invoke(true)).outcome, 'done');
    assert.deepEqual(applied, ['click 12 34', 'type hello']);
    assert.equal((await invoke(true)).outcome, 'done');
    assert.deepEqual(applied, ['click 12 34', 'type hello']);
    const uncertainRoot = join(ctx.universeRoot, 'uncertain');
    assert.equal((await invoke(false, 'uncertain', false, uncertainRoot)).outcome, 'failed');
    const before = [...applied];
    assert.equal((await invoke(true, 'resume', false, uncertainRoot)).outcome, 'needs-human');
    assert.deepEqual(applied, before);
    ctx.recorder.event('rtcu.checkpoint.resumed', { resumed: 1, duplicateInputs: 0, uncertainBlocked: true });
    return { ok: true };
  },
}];
