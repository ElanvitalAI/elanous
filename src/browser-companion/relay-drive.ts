import { createHash } from 'node:crypto';
import type { DecisionLedger } from '../decisions/decision-ledger.js';

/** A signed-in companion operation asks for approval, then retries that exact operation once with its card ID. */
export interface RelayDriveRequest {
  relayDrive: true;
  consentCardId?: string;
}

export interface RelayDriveCard {
  cardId: string;
  text: string;
}


export const RELAY_DRIVE_CARD_AGENT = 'browser-companion';

export type RelayDriveLedger = Pick<DecisionLedger, 'raise' | 'show' | 'withdraw'>;

interface Operation {
  action: string;
  tabId: number;
  currentUrl: string;
  target: unknown;
}

/** Approval is scoped to a live hub, one tab and the exact operation. The ledger carries only card metadata. */
export class RelayDriveConsent {
  private readonly pending = new Map<string, { fingerprint: string; expires: number }>();

  constructor(
    private readonly ledger: RelayDriveLedger,
    private readonly ttl: number,
    private readonly now: () => number,
    private readonly log: (line: string) => void,
  ) {}

  check(op: Operation, id?: string): { card?: RelayDriveCard; refused?: string } {
    for (const [card, row] of this.pending) {
      if (row.expires <= this.now()) this.close(card, 'The browser step expired.');
    }
    const fingerprint = createHash('sha256').update(JSON.stringify(op)).digest('hex');
    if (id) {
      if (this.pending.get(id)?.fingerprint !== fingerprint) {
        return { refused: 'This approval does not match a pending browser step. Request a new approval.' };
      }
      const decision = this.ledger.show(id);
      if (decision.status === 'open') return { card: this.view(id) };
      this.pending.delete(id);
      if (decision.status === 'decided' && decision.choice === 'a' && decision.decidedBy?.kind === 'human' && decision.decidedBy.via === 'pwa') return {};
      return { refused: 'The browser step was declined. Nothing ran.' };
    }
    const expires = this.now() + this.ttl;
    const origin = new URL(op.currentUrl).origin;
    const destination = op.action === 'navigate' && typeof op.target === 'string' ? new URL(op.target).origin : null;
    const card = this.ledger.raise({
      title: `Allow browser step: ${op.action}`,
      category: 'other',
      raisedBy: { agent: RELAY_DRIVE_CARD_AGENT },
      scqa: {
        s: `Elanous requests one ${op.action} on shared tab ${op.tabId} at ${origin}.`.slice(0, 240),
        c: destination ? `Destination: ${destination}`.slice(0, 240) : 'The tab is signed in. This approval applies to one operation.',
      },
      dueAt: new Date(expires).toISOString(),
      options: [
        { key: 'a', label: 'Approve once', consequence: 'Allow this operation once.' },
        { key: 'b', label: 'Decline', consequence: 'Leave the tab as it is.', refuses: true },
      ],
      recommendation: { skipped: true, reason: 'Only you can authorize use of your signed-in tab.' },
    });
    this.pending.set(card.id, { fingerprint, expires });
    this.log(`[companion] relay approval requested card=${card.id} action=${op.action} tab=${op.tabId}`);
    return { card: this.view(card.id) };
  }

  stop(): void {
    for (const id of this.pending.keys()) this.close(id, 'Driving stopped in the browser.');
  }

  private close(id: string, reason: string): void {
    this.pending.delete(id);
    try {
      if (this.ledger.show(id).status === 'open') this.ledger.withdraw(id, reason);
    } catch {
      this.log(`[companion] relay card cleanup failed card=${id}`);
    }
  }

  private view(cardId: string): RelayDriveCard {
    return { cardId, text: 'Approve this step on your phone, then retry the same operation with its approval card ID.' };
  }
}
