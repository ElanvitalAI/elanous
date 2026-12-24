import { DecisionLedger } from '../decisions/decision-ledger.js';
import { applyCliConfirm, cliConfirmPayload, CLI_CONFIRM_VIA } from '../decisions/cli-oob-confirm.js';
import { telegramDecisionOwner } from '../decisions/telegram-decision-cards.js';
import { getUserConfig } from '../user-config/reader.js';

/** The proposal is not authority: only the owner's confirmed exact choice enables it. */
export function scheduledProductLimit(stateDir: string, proposal: unknown, ownerOverride?: string, period: 'film' | 'day' = 'film'): number | undefined {
  if (typeof proposal !== 'number' || !Number.isFinite(proposal) || proposal <= 0) return undefined;
  const cents = Math.round(proposal * 100);
  if (!Number.isSafeInteger(cents) || cents <= 0 || Math.abs(proposal * 100 - cents) > Number.EPSILON * Math.max(1, Math.abs(proposal * 100)) * 2) return undefined;
  const amount = (cents / 100).toFixed(2);
  const title = period === 'day' ? `Scheduled product daily total: USD ${amount}` : `Scheduled product film limit: USD ${amount}`;
  const label = period === 'day' ? `Allow USD ${amount} per day for scheduled product films` : `Allow USD ${amount} per scheduled product film`;
  try {
    const owner = ownerOverride ?? telegramDecisionOwner(getUserConfig());
    if (!owner) return undefined;
    const ledger = new DecisionLedger({ stateDir });
    if (!ledger.verifyChain().ok) return undefined;
    const all = ledger.list({ status: 'all' });
    for (const entry of all) {
      if (entry.status !== 'decided' || entry.category !== 'money' || entry.title !== title
        || entry.choice !== 'a' || entry.options.find(o => o.key === 'a')?.label !== label
        || entry.decidedBy?.kind !== 'human' || entry.decidedBy.via !== CLI_CONFIRM_VIA || entry.decidedBy.platformUserId !== owner) continue;
      for (const card of all) {
        if (card.status !== 'decided' || card.choice !== 'a' || card.decidedBy?.kind !== 'human'
          || card.decidedBy.via !== 'telegram' || card.decidedBy.platformUserId !== owner) continue;
        const payload = cliConfirmPayload(card);
        if (!payload || payload.items.filter(item => item.id === entry.id && item.choice === 'a').length !== 1) continue;
        const checked = applyCliConfirm({ show: (id: string) => ledger.show(id), decideWithDelivery: () => { throw new Error('unexpected write'); } } as never, card, owner);
        if (checked.results.some(item => item.id === entry.id && item.choice === 'a' && item.ok)) return proposal;
      }
    }
  } catch { /* unreadable or invalid ledger is never permission */ }
  return undefined;
}
