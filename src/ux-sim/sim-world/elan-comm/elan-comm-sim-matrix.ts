// Done when: 100 body × verb × situation comparisons find exactly one matching
// publication and receiver acknowledgement in the organ ledger for every case.
import {
  communicationBodies, communicationVerbs, openOrganCommunication, type OrganMessage,
} from '../../../kit/elan-organ/communication.js';
import { readOrganEvents } from '../../../kit/elan-organ/store.js';
import type { SimWorldScenario } from '../types.js';

const situations = ['normal', 'duplicate', 'receiver-offline-wake', 'sender-replaced', 'relay-retry'] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-COMM-SIM-MATRIX',
  title: 'Communication contracts across four bodies, five verbs and five situations',
  async run(ctx) {
    const organ = 'comm-matrix';
    const gen = 1;
    const at = '2026-12-04T00:00:00.000Z';
    const open = () => openOrganCommunication(ctx.universeRoot, organ, gen);
    const ledger = () => readOrganEvents(ctx.universeRoot, organ, gen);
    const failures: string[] = [];
    let cases = 0;
    for (const body of communicationBodies) {
      for (const verb of communicationVerbs) {
        for (const situation of situations) {
          const seq = ++cases * 2 - 1;
          const from = 'sender';
          const to = 'receiver';
          const idem = `${organ}:${gen}:${from}:${seq}`;
          const message: OrganMessage = {
            v: 1, organ, gen, seq, at, type: 'comm.sent', from, to, idem, verb, body: { kind: body },
          };
          const sender = open();
          const receiver = open();
          const receive = () => receiver.receive(to, idem, at);
          const hasAck = () => ledger().some(row => row.type === 'ack' && row.ack === idem);
          let transition = true;
          try {
            switch (situation) {
              case 'normal':
                sender.send(message);
                transition = receive()?.idem === idem;
                break;
              case 'duplicate':
                sender.send(message);
                transition = receive()?.idem === idem;
                sender.send(message);
                transition = receive() === undefined && transition;
                break;
              case 'receiver-offline-wake':
                sender.send(message);
                transition = !hasAck();
                // The restarted receiver pulls its unacknowledged address from disk.
                const waking = open();
                const queued = waking.pending(to).find(row => row.idem === idem);
                transition = !!queued && waking.receive(to, queued.idem, at)?.idem === idem && transition;
                break;
              case 'sender-replaced':
                sender.send(message);
                transition = !hasAck();
                // Replacement holder uses the same logical address and envelope.
                open().send(message);
                transition = receive()?.idem === idem && transition;
                break;
              case 'relay-retry': {
                // The synthetic link drops the first publish. Reconnect retries the
                // unchanged envelope against the real ledger.
                const transmit = (connected: boolean) => {
                  ctx.recorder.event('comm.relay', { idem, connected });
                  if (connected) sender.send(message);
                };
                transmit(false);
                transition = !hasAck() && !receiver.pending(to).some(row => row.idem === idem);
                transmit(true);
                transition = receive()?.idem === idem && transition;
                break;
              }
            }
            const rows = ledger();
            const sent = rows.filter(row => row.type === 'comm.sent' && row.idem === idem);
            const acks = rows.filter(row => row.type === 'ack' && row.ack === idem);
            const acked = acks.length === 1 && acks[0].from === to && acks[0].to === from;
            const matched = sent.length === 1 && sent[0].from === from && sent[0].to === to && sent[0].verb === verb;
            const ok = transition && matched && acked && receiver.pending(to).length === 0;
            ctx.recorder.event('comm.matrix', {
              body, verb, situation, idem, transition, publications: sent.length, acknowledgements: acks.length, acked, ok,
            });
            if (!ok) failures.push(`body=${body} verb=${verb} situation=${situation} transition=${transition} publication=${matched} ack=${acked}`);
          } catch (error) {
            const detail = String(error);
            ctx.recorder.event('comm.matrix', { body, verb, situation, idem, ok: false, detail });
            failures.push(`body=${body} verb=${verb} situation=${situation}: ${detail}`);
          }
        }
      }
    }
    ctx.recorder.step('compare-ledger');
    ctx.recorder.event('comm.summary', { cases, ledgerRows: ledger().length, failures: failures.length, firstFailure: failures[0] ?? null });
    if (cases !== 100 || failures.length !== 0) {
      return { ok: false, reason: 'Communication matrix did not reconcile', diff: `${cases} comparisons, ${failures.length} failures: ${failures[0] ?? 'expected 100 comparisons'}` };
    }
    return { ok: true };
  },
}];
