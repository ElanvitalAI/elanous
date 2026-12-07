import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { handleElanRemote } from '../../../nexus/api/elan-remote.js';
import { createElanRemoteClient } from '../../../loop-agent/v5/remote-client.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SIGNAL-REMOTE',
  title: 'Elans share Nexus signals and memory after a disconnect and restart',
  async run(ctx) {
    const root = ctx.universeRoot;
    const token = 'synthetic-world-token';
    const tokenFile = join(root, 'token');
    writeFileSync(tokenFile, token, { mode: 0o600 });
    let loseReply = true;
    const transport: NonNullable<Parameters<typeof createElanRemoteClient>[0]['fetch']> = async (url, init) => {
      const response = await handleElanRemote(new Request(url, init), {
        stateRoot: join(root, 'nexus'), token, universe: 'test',
      });
      if (loseReply) {
        loseReply = false;
        if (!response.ok) throw new Error(`Unexpected Nexus rejection ${response.status}`);
        throw new Error('synthetic lost acknowledgement');
      }
      return response;
    };
    const options = { base: 'https://nexus.invalid', tokenFile, fetch: transport };
    const senderOptions = { ...options, stateRoot: join(root, 'sender') };
    const sender = createElanRemoteClient(senderOptions);
    const receiver = createElanRemoteClient({ ...options, stateRoot: join(root, 'receiver') });
    const address = { template: 'demo', area: 'shared', instance: 'same-local-id' };
    sender.signal({
      seq: 1, at: new Date(0).toISOString(), kind: 'state.health', elan: address.instance, template: address.template,
      body: 'pulse', owner: null, subscribers: [], held: true, to: 'nexus',
    });
    const memory = sender.memory(address, 1);
    await memory.record('episode', 'Only the sender should recall this');
    await memory.record('lesson.rung', 'Shared lesson');
    await memory.promote(['lesson.rung'], 'done-when');
    let disconnected = false;
    try { await sender.flush(); }
    catch (error) { disconnected = error instanceof Error && error.message === 'synthetic lost acknowledgement'; }
    const pending = sender.status();

    const restarted = createElanRemoteClient(senderOptions);
    await restarted.flush();
    const signals = await receiver.signals(0);
    const delivered = signals.length === 1 && signals[0]?.signal.body === 'pulse' && signals[0].signal.source === restarted.source;
    const nextPage = await receiver.signals(signals[0]?.cursor ?? 0);
    const shared = await receiver.memory(address, 1).recall('lesson', 10, 10);
    const otherArea = await receiver.memory({ ...address, area: 'other' }, 1).recall('lesson', 10, 10);
    const own = await restarted.memory(address, 1).recall('episode', 10, 10);
    const remaining = restarted.status();
    const observed = { disconnected, pending, remaining, delivered, shared, otherArea, own, nextPage };
    ctx.recorder.event('elan.remote.replay', observed);
    const ok = disconnected && pending.display === 'Nexus delivery pending (4)' && remaining.display === null
      && delivered && nextPage.length === 0 && shared.length === 1
      && shared[0]?.scope === 'template' && shared[0].text === 'Shared lesson'
      && otherArea.length === 0 && own.some(row => row.key === 'episode' && row.scope === 'instance');
    return ok ? { ok: true } : { ok: false, reason: 'Nexus replay, pending display or memory isolation failed', diff: JSON.stringify(observed) };
  },
}];
