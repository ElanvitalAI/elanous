import { mkdirSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { acquireTickLock } from '../tick-lock/index.js';
import { appendOrganEvent, organDir, readOrganEvents } from './store.js';
import type { OrganEventLine } from './events.js';

export const communicationBodies = ['subagent', 'child-harness', 'hand-tab', 'pod'] as const;
export const communicationVerbs = ['wake', 'sense', 'steer', 'signal', 'ask'] as const;

export interface OrganMessage extends OrganEventLine {
  readonly type: 'comm.sent';
  readonly from: string;
  readonly to: string;
  readonly idem: string;
  readonly verb: typeof communicationVerbs[number];
  readonly body: unknown;
}

export interface OrganCommunication {
  /** Publish a stable envelope. Retransmission reuses its original idempotency key. */
  send(message: OrganMessage): void;
  /** Read durable, unacknowledged messages addressed to the waking Elan. */
  pending(recipient: string): readonly OrganMessage[];
  /** Accept once as the addressed Elan. Returns the message only on first acceptance. */
  receive(recipient: string, idem: string, at: string): OrganMessage | undefined;
}

/**
 * The organ ledger records both publication and acceptance. Unacknowledged rows
 * are the recovery source after wake or reconnect. A busy writer can retry the
 * same envelope, and a receiver can retry the same acknowledgement request.
 */
export function openOrganCommunication(root: string, organ: string, gen: number): OrganCommunication {
  const read = () => readOrganEvents(root, organ, gen);
  const dir = organDir(root, organ);

  function write<T>(apply: (rows: ReturnType<typeof read>) => T): T {
    mkdirSync(dir, { recursive: true });
    const lock = acquireTickLock(dir, new Date(), { fileName: 'communication.lock' });
    if (lock.held) throw new Error('Organ communication ledger is busy');
    try {
      return apply(read());
    } finally {
      lock.release();
    }
  }

  function pending(rows: ReturnType<typeof read>, recipient: string): OrganMessage[] {
    const acknowledged = new Set(rows.filter(row => row.type === 'ack' && row.from === recipient).map(row => row.ack));
    return rows.filter((row): row is Record<string, unknown> & OrganMessage =>
      row.type === 'comm.sent' && row.to === recipient && !acknowledged.has(row.idem));
  }

  return {
    send(message) {
      if (message.organ !== organ || message.gen !== gen ||
          message.idem !== `${organ}:${gen}:${message.from}:${message.seq}`) {
        throw new Error('Invalid organ communication envelope');
      }
      // Compare the stored JSON representation, including after a process restart.
      const envelope: OrganMessage = JSON.parse(JSON.stringify(message));
      write(rows => {
        const existing = rows.find(row => row.type === 'comm.sent' && row.idem === envelope.idem);
        if (!existing) appendOrganEvent(root, envelope);
        else if (!isDeepStrictEqual(existing, envelope)) throw new Error('Idempotency key already belongs to another envelope');
      });
    },
    pending: recipient => pending(read(), recipient),
    receive(recipient, idem, at) {
      return write(rows => {
        const message = pending(rows, recipient).find(row => row.idem === idem);
        if (!message) return undefined;
        const seq = rows.reduce((last, row) => typeof row.seq === 'number' ? Math.max(last, row.seq) : last, 0) + 1;
        const receipt: OrganEventLine = {
          v: 1, organ, gen, seq, at, type: 'ack',
          from: recipient, to: message.from, ack: idem, idem: `${organ}:${gen}:${recipient}:${seq}`,
        };
        appendOrganEvent(root, receipt);
        return message;
      });
    },
  };
}
