import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createScreenLedger, NOT_STARTED, type ScreenFrame } from '../../../../apps/desktop/src/computer-use-ledger.js';
import { createWindowsActReceiver, runRemoteWindowsActs, type RemoteActStep, type WindowsActBroker } from '../../../rtcu/remote-win-act.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const sceneIds = ['GOAL-SKYDIVE-REMOTE-WIN-ACT-PROOF', 'SKYDIVE-REMOTE-WIN-OFFLINE',
  'SKYDIVE-REMOTE-WIN-STOP', 'SKYDIVE-REMOTE-WIN-RETRY', 'SKYDIVE-REMOTE-WIN-UNCERTAIN'];
function office(ctx: SimWorldScenarioContext) {
  const facts = [{ id: 'synthetic-member-a', online: true }, { id: 'synthetic-member-b', online: true }];
  const members = facts.map(fact => {
    const ledger = createScreenLedger({ dir: join(ctx.universeRoot, fact.id), allowedApps: ['Fixture app'] });
    const state = { verdicts: 0, inputs: 0, captures: 0, fail: 0, deny: false, secure: false, stopOnVerdict: false, uncertain: false, captureFail: false };
    const frame: ScreenFrame = { app: 'Fixture app', width: 1, height: 1, pixels: new Uint8Array([1, 2, 3, 255]), regions: [] };
    const broker: WindowsActBroker = {
      async secureDesktop() { return state.secure; },
      async capture() { state.captures++; if (state.captureFail && state.inputs) throw Error('capture unavailable'); return frame; },
      async verdict() {
        state.verdicts++;
        if (state.stopOnVerdict) ledger.stop('synthetic-stop-during-verdict');
        return state.deny ? 'block' : 'allow';
      },
      async input(step, signal) {
        assert.equal(step.member, fact.id);
        assert.equal(signal.aborted, false);
        state.inputs++;
        if (state.uncertain) throw Error('input reply lost');
        return state.inputs <= state.fail ? NOT_STARTED : 'done';
      },
    };
    return { fact, ledger, state, receive: createWindowsActReceiver(fact.id, ledger, broker) };
  });
  const steps: RemoteActStep[] = [0, 1, 0].map((member, index) => ({
    run: 'synthetic-run', id: `step-${index}`, member: facts[member]!.id,
    intent: { window: 'Fixture app', element: `Fixture element ${index}`, action: 'Invoke' },
  }));
  let sends = 0;
  const transport = {
    async ready(id: string) { return facts.some(f => f.id === id && f.online); },
    async send(step: RemoteActStep) { sends++; return members.find(m => m.fact.id === step.member)!.receive(step); },
  };
  return { members, steps, transport, sends: () => sends,
    run: () => runRemoteWindowsActs(steps[0]!.run, steps, transport) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = sceneIds.map((id, index) => ({
  id, title: `L2 remote Windows act: ${['two members, three receipts', 'offline wait and resume', 'stop and secure desktop', 'bounded pre-input retry', 'uncertain delivery'][index]}`,
  async run(ctx) {
    const world = office(ctx);
    const [a, b] = world.members;
    if (index === 0) {
      const receipt = await world.run();
      assert.equal(receipt.status, 'done');
      assert.deepEqual(receipt.receipts.map(r => [r.member, r.id, r.attempts]), world.steps.map(s => [s.member, s.id, 1]));
      assert(receipt.receipts.every(r => r.screenshot?.frame.pixels.length === 4));
      assert.deepEqual(world.members.map(m => [m.state.inputs, m.state.verdicts]), [[2, 2], [1, 1]]);
      // Concurrent replay uses the same in-flight receipt, never another input.
      const replay = await Promise.all([a!.receive(world.steps[0]!), a!.receive(world.steps[0]!)]);
      assert.deepEqual(replay[0], replay[1]);
      assert.equal(a!.state.inputs, 2);
      const conflict = await a!.receive({ ...world.steps[0]!, intent: { ...world.steps[0]!.intent, action: 'Focus' } });
      assert.equal(conflict.status, 'needs-human');
      assert.equal(a!.state.inputs, 2);
    } else if (index === 1) {
      b!.fact.online = false;
      const waiting = await world.run();
      assert.equal(waiting.status, 'waiting');
      assert.equal(waiting.receipts.length, 2);
      assert.equal(world.sends(), 1);
      assert.equal(b!.state.inputs, 0);
      b!.fact.online = true;
      assert.equal((await world.run()).status, 'done');
      assert.deepEqual(world.members.map(m => m.state.inputs), [2, 1]);
    } else if (index === 2) {
      a!.state.stopOnVerdict = true;
      assert.equal((await world.run()).status, 'needs-human');
      assert.equal(a!.state.verdicts, 1);
      assert.equal(a!.state.inputs, 0);
      b!.state.secure = true;
      assert.equal((await b!.receive(world.steps[1]!)).status, 'needs-human');
      assert.equal(b!.state.verdicts, 0);
      assert.equal(b!.state.inputs, 0);
      b!.state.secure = false;
      b!.state.deny = true;
      assert.equal((await b!.receive({ ...world.steps[1]!, id: 'denied' })).status, 'needs-human');
      assert.equal(b!.state.inputs, 0);
    } else if (index === 3) {
      a!.state.fail = 1;
      const receipt = await world.run();
      assert.equal(receipt.status, 'done');
      assert.equal(receipt.receipts[0]!.attempts, 2);
      assert.equal(a!.state.verdicts, 3);
      b!.state.fail = 99;
      const exhausted = await b!.receive({ ...world.steps[1]!, id: 'retry-exhausted' });
      assert.equal(exhausted.status, 'needs-human');
      assert.equal(exhausted.attempts, 2);
    } else {
      a!.state.uncertain = true;
      assert.equal((await world.run()).status, 'needs-human');
      assert.equal(a!.state.inputs, 1);
      assert.equal(a!.ledger.stopped, true);
      b!.state.captureFail = true;
      assert.equal((await b!.receive(world.steps[1]!)).status, 'needs-human');
      assert.equal(b!.state.inputs, 1);
      const lost = await runRemoteWindowsActs(world.steps[0]!.run, world.steps, {
        ...world.transport, async send() { throw Error('transport lost'); },
      });
      assert.equal(lost.status, 'needs-human');
      assert.equal(lost.receipts.length, 1);
      const mismatched = await runRemoteWindowsActs(world.steps[0]!.run, world.steps, {
        ...world.transport, async send(step) { return { ...step, member: 'synthetic-wrong-member', status: 'done', attempts: 1, reason: 'wrong recipient' }; },
      });
      assert.equal(mismatched.status, 'needs-human');
    }
    ctx.recorder.event('remote-win-act.proof', { id, members: world.members.map(m => ({ member: m.fact.id, ...m.state })) });
    return { ok: true };
  },
}));
