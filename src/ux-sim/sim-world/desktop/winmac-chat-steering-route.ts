import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createChatScreenEntry } from '../../../../apps/pwa/src/lib/chat-screen-entry.js';
import { createScreenEntryService } from '../../../rtcu/screen-entry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WINMAC-CHAT-STEERING-ROUTE',
  title: 'Owner chat steering reaches the running session',
  async run(ctx) {
    let started!: () => void, release!: () => void;
    const ready = new Promise<void>(resolve => { started = resolve; });
    const finish = new Promise<void>(resolve => { release = resolve; });
    const owner = { sessionId: 'owner', isLocalDesktop: true, isOperator: true };
    const messages: string[] = [];
    const actions: string[] = [];
    const service = createScreenEntryService({
      platform: () => 'darwin', stateRoot: () => join(ctx.universeRoot, 'state'), stopHand: () => {},
      twoComputerRun: async (_parts, _context, plan) => {
        started();
        await finish;
        return { ok: false, message: `windows=${plan.computerSignals.windows.aborted} mac=${plan.computerSignals.mac.aborted}` };
      },
    });
    const entry = createChatScreenEntry({
      isDesktop: true, sessionId: owner.sessionId, providers: { screen: 'local', voice: 'local' },
      consent: { granted: () => true, grant: () => {} }, confirm: async () => true, askStart: async () => true,
      onCard: () => {}, onMessage: message => messages.push(message),
      acp: { send: async (_method, params) => {
        actions.push(String(params.action));
        if (params.action === 'prepare') return service.prepare(owner, { app: String(params.app), say: String(params.say) });
        if (params.action === 'run') return service.run(owner, { app: String(params.app), say: String(params.say), approvalId: String(params.approvalId), planHash: String(params.planHash), run: String(params.run) });
        if (params.action === 'steer') return service.steer(owner, { run: String(params.run), say: String(params.say) });
        if (params.action === 'stop') return service.stop(owner);
        throw Error('Unexpected screen action');
      } },
    });
    const running = entry.submit({ text: ':screen Notes: Independently: Windows make a table; Mac write a note', via: 'text' });
    try {
      await ready;
      await entry.submit({ text: 'Stop the Windows side, go on with the Mac', via: 'text' });
      assert.deepEqual(actions, ['prepare', 'run', 'steer'], 'typed steering must reach the shipped screen entry');
      assert.notEqual(messages.length, 0, 'the owner must receive an acknowledgement');
      ctx.recorder.event('winmac.chat-steering', { actions, messages });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error), String(error));
    } finally {
      release();
      await running;
    }
  },
}];
