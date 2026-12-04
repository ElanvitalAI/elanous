// Done when: the Nexus organ ledger retains three messages addressed to elan-b across a body replacement.
// Done when: a duplicate organ-event@1 idem is delivered/processed only once.
// Done when: the replacement body pulls exactly its three unacknowledged messages and their acknowledgements persist.
// Done when: after acknowledgement the same Elan's unacknowledged inbox is empty.
import { join } from 'node:path';
import { createArtifactsLedger } from '../../../work-canvas/artifacts-ledger.js';
import { createOrganEventStore } from '../../../work-canvas/organ-event-store.js';
import { handleWorkCanvas } from '../../../work-canvas/work-canvas-api.js';
import { workCanvasPolicy } from '../../../work-canvas/work-policy.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-COMM-BODY-AGNOSTIC',
  title: 'Elan identity and durable organ events survive body sleep and wake',
  async run(ctx) {
    const policy = workCanvasPolicy();
    const ledger = createArtifactsLedger(join(ctx.universeRoot, 'artifacts'), policy);
    const makeStore = () => createOrganEventStore({ dir: join(ctx.universeRoot, 'nexus', 'organs'), policy, ledger });
    let store = makeStore();
    const request = async (path: string, init?: RequestInit) => {
      const response = await handleWorkCanvas(new Request(`http://nexus${path}`, init), {
        authorize: () => true, store, ledger, policy, graphRunsDir: join(ctx.universeRoot, 'graph-runs'),
      });
      if (!response) throw new Error(`Nexus did not handle ${path}`);
      return { status: response.status, body: await response.json() as Record<string, unknown> };
    };
    const base = '/v1/organs/team/events';
    const messages = [1, 2, 3].map(seq => ({ type: 'signal.sent', gen: 1, from: 'elan-a', to: 'elan-b',
      idem: `team:1:elan-a:${seq}`, text: `message ${seq}` }));
    const post = (events: unknown[]) => request(base, { method: 'POST', body: JSON.stringify({ events }) });
    const sent = await post(messages);
    const duplicate = await post([messages[0]]);
    // Reconstruct the real Nexus store to model the old body disappearing, not just an in-memory reader.
    store = makeStore();
    // The existing organ endpoint has no recipient/unacked filter yet; these query parameters express the
    // needed inbox contract against the real endpoint, not a simulated implementation of that filter.
    const read = async () => request(`${base}?after=0&to=elan-b&unacked=true`);
    const waking = await read();
    const events = Array.isArray(waking.body.events) ? waking.body.events as Record<string, unknown>[] : [];
    const keys = events.map(e => e.idem);
    const acks = await post(messages.map(m => ({ type: 'signal.ack', gen: 1, from: 'elan-b', to: 'elan-a', ack: m.idem })));
    store = makeStore();
    const after = await read();
    const remaining = Array.isArray(after.body.events) ? after.body.events as Record<string, unknown>[] : [];
    const ledgerPage = await request(`${base}?after=0`);
    const ledgerEvents = Array.isArray(ledgerPage.body.events) ? ledgerPage.body.events as Record<string, unknown>[] : [];
    const ackKeys = ledgerEvents.filter(e => e.type === 'signal.ack').map(e => e.ack);
    const checks = [
      { name: 'ledger retains addressed messages', ok: sent.status === 200 && messages.every(m => keys.includes(m.idem)) },
      { name: 'duplicate idem processed once', ok: duplicate.status === 200 && keys.filter(k => k === 'team:1:elan-a:1').length === 1 },
      { name: 'wake pulls three and acknowledgements persist', ok: JSON.stringify(keys) === JSON.stringify(['team:1:elan-a:1', 'team:1:elan-a:2', 'team:1:elan-a:3']) && acks.status === 200 && JSON.stringify(ackKeys) === JSON.stringify(['team:1:elan-a:1', 'team:1:elan-a:2', 'team:1:elan-a:3']) },
      { name: 'acknowledged inbox empty', ok: remaining.length === 0 },
    ];
    for (const check of checks) ctx.recorder.event('elan-comm.check', check);
    ctx.recorder.event('elan-comm.observed', { wakingStatus: waking.status, keys, ackKeys, remaining: remaining.map(e => e.idem ?? e.ack) });
    const first = checks.find(c => !c.ok);
    return first ? { ok: false, reason: first.name, diff: `${first.name}: expected true, observed false` } : { ok: true };
  },
}];
