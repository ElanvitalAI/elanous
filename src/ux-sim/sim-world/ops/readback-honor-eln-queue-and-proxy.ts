import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadIncidentPolicy, readIncidents, type IncidentIo } from '../../../kit/incident/index.js';
import { checkDoorOutcomes, loadOutcomeContracts } from '../../../kit/outcome-check/index.js';
import { expectDoorWake, liveOutcomePorts } from '../../../kit/outcome-check/live.js';
import { seatRegistryPath } from '../../../loops/seat-registry.js';
import { MsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

export function wakeWorld(stateRoot: string) {
  const { policy } = loadIncidentPolicy();
  const { contracts } = loadOutcomeContracts();
  if (!policy || !contracts) throw new Error('Wake policies could not be loaded');
  const seatState = join(stateRoot, 'seat-state');
  const dbPath = join(stateRoot, 'mail.db');
  mkdirSync(seatState, { recursive: true });
  writeFileSync(seatRegistryPath(seatState), JSON.stringify({
    version: 1, seats: [{ address: 'TC', host: 'unknown', wake: 'none', runtime: 'eln', replyBody: 'agent', optIn: false }],
  }));
  const epoch = Date.parse('2026-12-07T00:00:00Z');
  const at = (minutes: number) => new Date(epoch + minutes * 60_000);
  let now = at(0);
  const store = new MsgStore(dbPath, { now: () => now });
  const io: IncidentIo = { stateRoot, policy };
  const post = (from: string, to: string, minutes: number) => {
    now = at(minutes);
    return store.post({ from, to, kind: 'info', body: `Synthetic wake evidence at minute ${minutes}` }, { dedupe: false }).id;
  };
  return {
    store, io, post,
    wake(to: string, issued: number, messageId = post('AUD', to, issued)) {
      const receipt = expectDoorWake({ from: 'AUD', to, messageId }, at(issued), stateRoot);
      if (!receipt.startsWith('expect seen by ')) throw new Error(receipt);
      return messageId;
    },
    ack(recipient: string, messageId: number, minute: number) {
      now = at(minute);
      store.ackMessage(recipient, messageId);
      store.recordReceipt({ recipient, messageId, state: 'seen', source: 'cli-ack' });
    },
    startTurn(recipient: string, messageId: number, minute: number) {
      now = at(minute);
      store.recordReceipt({ messageId, recipient, state: 'started', source: 'tui-queue' });
    },
    check(minute: number, readable = true) {
      return checkDoorOutcomes(io, contracts, at(minute), liveOutcomePorts(stateRoot, seatState, readable ? dbPath : join(stateRoot, 'missing.db')));
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'READBACK-HONOR-ELN-QUEUE-AND-PROXY',
  title: 'Wake readback follows the seat contract',
  async run(ctx) {
    const w = wakeWorld(join(ctx.universeRoot, 'wake-readback'));
    try {
      let received = 0;
      // Source: the goal's 12-07 observation had 68 repeated wakes to TC.
      for (let i = 0; i < 68; i++) {
        const minute = i * 10;
        const id = w.wake('TC', minute);
        w.ack('TC', id, minute + 5);
        const check = await w.check(minute + 5);
        received += check.met.filter(row => row.why?.endsWith('evidence ack')).length;
      }
      const repeated = readIncidents(w.io).length;
      const legacyId = w.wake('NO-CONTRACT', 700);
      w.startTurn('NO-CONTRACT', legacyId, 701);
      const legacy = (await w.check(701)).met.some(row => row.why?.endsWith('evidence turn'));

      const oldId = w.post('AUD', 'TC', 710);
      w.ack('TC', oldId, 711);
      w.wake('TC', 712, oldId);
      const oldAck = (await w.check(717)).retry.length;
      const unreadable = (await w.check(722, false)).failed.map(row => row.unmeasured);

      const observed = { received, repeated, legacy, oldAck, unreadable };
      ctx.recorder.event('wake.readback', observed);
      const ok = received === 68 && repeated === 0 && legacy && oldAck === 1 && JSON.stringify(unreadable) === '[true]';
      return ok ? { ok: true } : { ok: false, reason: 'Wake evidence diverged from the seat contract', diff: JSON.stringify(observed) };
    } finally { w.store.close(); }
  },
}];
