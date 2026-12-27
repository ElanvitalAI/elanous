import { noticeOneDispatch } from './external-event-one-verdict.js';

/** One queued notice as entry took it off the idle queue. */
export interface QueuedExternalEventOne {
  readonly id: string;
  readonly text: string;
  readonly source?: string;
  /** When the event existed, if the producer knows. Absent is unknown. */
  readonly occurredAt?: number;
  /** The ledger message id a seat-mail notice carries — keeps the #38804 eventId chain through a held re-dispatch. */
  readonly msgId?: number;
  /** Queued items still behind this one (already off the queue). */
  readonly remaining: number;
}

export interface QueuedExternalEventDispatchInput {
  readonly notice: QueuedExternalEventOne;
  /** OP #129546 ① — bundle drain이면 묶음 전체: 각 항목이 plan link 에 각각 결속된다(머리만이 아니라). */
  readonly bundled?: readonly QueuedExternalEventOne[];
  /** Test seam for the import; production imports the real leaf. */
  readonly wire?: Promise<typeof import('./external-event-one-wire.js')>;
  /** The plan link learns which turn owns this notice (seat-mail only). */
  readonly onSeatMail?: (id: string, text: string) => void;
  readonly injectKey: () => void;
  readonly keepOpen: (opened: import('./external-event-one-wire.js').ExternalEventOneOpened) => void;
  readonly startChatTurn: (text: string, status: string) => void;
  readonly log: (event: string, fields: Record<string, unknown>) => void;
  /** CAPSULE-C2 (flag on): false once a person took the door during the import — the notice is kept, not opened. */
  readonly held?: () => boolean;
  readonly onSuperseded?: () => void;
  /** A refused head must not discard other notices already drained with it. */
  readonly onNotInjected?: () => void;
  /** CAPSULE-C2 (flag on): the chain is over (a turn started, or nothing to start) — the door frees an unstarted hold. */
  readonly afterDispatch?: () => void;
}

/**
 * The one chain entry runs when a notice leaves the idle queue: import the
 * wire leaf, open the row, and follow the dispatch verdict through the
 * leaf. One chain: the import failure alone is recovered (the refusal cell
 * of the common verdict), and an exception after the import rejects this
 * chain instead of being swallowed into a second queue wake.
 */
export function dispatchQueuedExternalEventOne(input: QueuedExternalEventDispatchInput): Promise<void> {
  const { id, text, source, occurredAt, remaining } = input.notice;
  const receivedAt = Date.now();
  // OP #129546 ① — 묶음이면 묶음 전체가 plan link 에 각각 결속되고(제 머리 우편 포함), 한 통이면 제 한 통이:
  // 나머지의 결속이 빠지면 plan 이 본문에 이미 실린 우편을 재배달(중복 턴)할 수 있다.
  const seatMailOnes = input.bundled !== undefined
    ? input.bundled.filter((one) => one.source === 'seat-mail')
    : source === 'seat-mail' ? [input.notice] : [];
  for (const one of seatMailOnes) input.onSeatMail?.(one.id, one.text);
  const wire = input.wire ?? import('./external-event-one-wire.js');
  return wire
    // r4: the catch is for the import alone, on this chain. The leaf did not
    // load, so this is the refusal cell of the common verdict: no turn, and
    // a later queued item still wakes. #38501 fields stay on the new chain:
    // the failed receipt is observed with the id and the error, not silent.
    .catch((error) => {
      input.log('queue-notice-open-failed', {
        source, id, remaining, receipt: 'failed', error: String(error).slice(0, 200) });
      input.afterDispatch?.();
      if (noticeOneDispatch({ injected: false, remaining }).wakeQueue) input.injectKey();
      return null;
    })
    .then((leaf) => {
      if (!leaf) return;
      if (input.held && !input.held()) {
        // The ledger has not seen this id: keeping it is loss 0, and it opens after the person's turn.
        input.log('queue-notice-superseded', { source, id, remaining });
        input.onSuperseded?.();
        return;
      }
      // CAPSULE-C2-FU: afterDispatch in finally — a throw in open/dispatch/startChatTurn still frees an unstarted
      // hold (once), and the chain still rejects.
      let notInjected = false;
      try {
        const opened = leaf.openExternalEventOne({
          id,
          text,
          ...(source === undefined ? {} : { source }),
          ...(occurredAt === undefined ? {} : { occurredAt }),
          receivedAt,
        });
        // A duplicate or a refusal is not a turn. The leaf already posted the
        // failed receipt. The item is already off the queue, so the next queued
        // notice must still wake. Entry follows the verdict through the leaf.
        leaf.dispatchExternalEventOne({
          opened,
          dispatch: noticeOneDispatch({ injected: opened.injected, remaining }),
          remaining,
          injectKey: input.injectKey,
          keepOpen: input.keepOpen,
          startChatTurn: input.startChatTurn,
          log: input.log,
          onNotInjected: () => { notInjected = true; },
        });
      } finally {
        input.afterDispatch?.();
        if (notInjected) input.onNotInjected?.();
      }
    });
}
