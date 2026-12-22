import { officeApprovalMessages } from '../expression/i18n/office-approval.js';
import { StepLedger, stepCardView, type StepCard } from '../browser-world/receipts.js';

/** SKYDIVE-REMOTE-WIN-ACT integration port. The remote hand must enforce supervisor + stop latch
 * per input, prefer API/DOM/UIA, and atomically compare the revision before dispatching.
 * Handles resolve only in user/org storage; no artifact contents cross this controller. */
export interface OfficeApprovalHand {
  observe(): Promise<{ revision: string; secureDesktop: boolean; stopped: boolean }>;
  fill(artifactHandle: string, revision: string): Promise<'filled' | 'drift' | 'needs-human'>;
  submit(revision: string): Promise<'submitted' | 'drift' | 'needs-human'>;
  replan(input: { mode: 'dry-run'; reason: 'selector-drift' }): Promise<void>;
}
export type ApprovalState = 'idle' | 'filling' | 'waiting' | 'submitting' | 'submitted' | 'aborted' | 'replan' | 'needs-human';

/** Desktop Skydive step entry, awaiting the in-flight remote hand adapter.
 * No default transport: missing remote execution cannot become a successful receipt.
 * One controller owns one step. Restart never resumes an irreversible input automatically.
 * The authenticated desktop card handler calls tap; model/tool input must not call it. */
export class OfficeRelayBrowserApproval {
  state: ApprovalState = 'idle';
  private revision = '';
  private card?: StepCard;
  private timer?: ReturnType<typeof setTimeout>;
  constructor(private readonly ledger: StepLedger, private readonly hand: OfficeApprovalHand,
    private readonly now: () => number = Date.now) {}

  private row(state: ApprovalState) {
    this.state = state;
    const receipt = this.ledger.record({ surface: 'desktop', kind: 'act', action: 'office-approval',
      url: '', title: '', input: '', status: state === 'submitted' ? 'ok' : state === 'waiting' ? 'waiting' : 'refused',
      result: state, code: state, ms: 0, ...(this.card ? { card: this.card.id } : {}),
    });
    if (this.card) this.ledger.linkCardReceipt(this.card.id, receipt.id);
    return state;
  }
  private clearTimer() { if (this.timer) clearTimeout(this.timer); }
  private async drift() {
    this.clearTimer();
    if (this.card) this.ledger.answerCard(this.card.id, 'decline', 'selector-drift');
    this.row('replan');
    await this.hand.replan({ mode: 'dry-run', reason: 'selector-drift' });
    return this.state;
  }
  private async check() {
    const observed = await this.hand.observe();
    if (observed.secureDesktop || observed.stopped) return 'needs-human';
    return observed.revision && observed.revision === this.revision ? 'ready' : 'drift';
  }
  async start(artifactHandle: string) {
    if (this.state !== 'idle') return this.state;
    this.state = 'filling'; // lock before awaiting the remote hand
    try {
      if (!artifactHandle.trim()) return this.row('aborted');
      const observed = await this.hand.observe();
      if (observed.secureDesktop || observed.stopped) return this.row('needs-human');
      this.revision = observed.revision;
      if (!this.revision) return this.row('aborted');
      const filled = await this.hand.fill(artifactHandle, this.revision);
      if (filled === 'drift') return await this.drift();
      if (filled === 'needs-human') return this.row('needs-human');
      const checked = await this.check();
      if (checked === 'drift') return await this.drift();
      if (checked === 'needs-human') return this.row('needs-human');
      this.card = this.ledger.raiseCard({ surface: 'desktop', verb: 'office-approval',
        manualBrowserAction: true, question: officeApprovalMessages.question, detail: officeApprovalMessages.detail,
        url: '', title: '', ctx: { url: '', title: '' },
      });
      this.row('waiting');
      const remaining = Date.parse(this.card.expiresAt) - this.now();
      // Recheck long TTLs instead of overflowing the platform timer.
      const arm = () => {
        this.timer = setTimeout(() => { this.expire(); if (this.state === 'waiting') arm(); },
          Math.max(1, Math.min(Date.parse(this.card!.expiresAt) - this.now(), 2 ** 31 - 1)));
        this.timer.unref?.();
      };
      if (remaining <= 0) this.expire(); else arm();
      return this.state;
    } catch { return this.row('aborted'); }
  }
  confirmation() { return this.card ? { card: this.ledger.card(this.card.id), view: stepCardView(this.card) } : null; }
  expire() {
    if (this.state === 'waiting' && this.card && this.now() >= Date.parse(this.card.expiresAt)) {
      this.clearTimer();
      this.ledger.answerCard(this.card.id, 'decline', 'timeout');
      this.row('aborted');
    }
    return this.state;
  }
  async tap(cardId: string, answer: 'approve' | 'decline') {
    this.expire();
    if (this.state !== 'waiting' || cardId !== this.card?.id) return this.state;
    this.clearTimer();
    // Consume the card synchronously before any await; duplicate/concurrent taps cannot dispatch twice.
    const decision = this.ledger.answerCard(cardId, answer, 'desktop');
    if (!decision.ok || answer !== 'approve') return this.row('aborted');
    this.state = 'submitting';
    try {
      const checked = await this.check();
      if (checked === 'drift') return await this.drift();
      if (checked === 'needs-human') return this.row('needs-human');
      if (this.now() >= Date.parse(this.card.expiresAt)) return this.row('aborted');
      const result = await this.hand.submit(this.revision);
      if (result === 'drift') return await this.drift();
      return this.row(result);
    } catch {
      // An uncertain remote acknowledgement must never trigger an automatic retry.
      return this.row('needs-human');
    }
  }
}
