// Done when: Free and paid members can access third-party paid items; paid members receive member pricing.
// Done when: First-party premium is included for paid members and limited to trial for free members.
// Done when: Member-only access is closed to free members, open to paid members, and sellers receive tiered fee treatment.
// Done when: Unapproved fee rates and prices are rejected without exposing the figures in the response.
// This exercises the desktop access-verification ladder and recommendation table, not a real purchase or payment.
import { createMarketAccessTiers, MARKET_ACCESS_TIERS_TABLE } from '../../../../apps/desktop/src/market-access-tiers.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MARKET-ACCESS-TIERS',
  title: 'Marketplace access, premium membership and unpublished fees',
  async run(ctx) {
    const checks: { name: string; ok: boolean; observed: unknown }[] = [];
    const row = (name: string) => MARKET_ACCESS_TIERS_TABLE.find((entry) => entry.row === name);
    const attempt = (plan: 'free' | 'paid', premium: string, member: string, feeText = 'Terms pending', sellerFeeText = 'Terms pending') => {
      const ladder = createMarketAccessTiers();
      const result = ladder.run([
        { market: 'desktop-market', plan, ramGb: 16 },
        { row: 'free-plugins-packs-templates', access: 'open' },
        { row: 'third-party-paid-per-item', access: 'open', feeText },
        { row: 'first-party-premium', plan, access: premium, trialUses: 1 },
        { row: 'member-only-early-access', plan, access: member },
        { row: 'sell-upload', access: 'open', feeText: sellerFeeText },
      ]);
      return { result, stage: ladder.state.stage, verdict: ladder.verdict() };
    };
    const free = attempt('free', 'trial', 'closed');
    const paid = attempt('paid', 'included', 'open');
    const third = row('third-party-paid-per-item');
    checks.push({ name: 'third-party access and member price', ok: third?.freeMember === 'open (fee)' && third?.paidMember === 'open (fee) + member-price' && free.result.ok && paid.result.ok, observed: { third, free, paid } });
    const premium = row('first-party-premium');
    const badFree = attempt('free', 'included', 'closed');
    const badPaid = attempt('paid', 'trial', 'open');
    checks.push({ name: 'first-party premium tiers', ok: premium?.freeMember === 'trial (limited)' && premium?.paidMember === 'included' && !badFree.result.ok && !badPaid.result.ok, observed: { premium, badFree, badPaid } });
    const member = row('member-only-early-access');
    const seller = row('sell-upload');
    const badMember = attempt('free', 'trial', 'open');
    checks.push({ name: 'member-only and seller tiers', ok: member?.freeMember === 'closed' && member?.paidMember === 'open' && seller?.freeMember === 'open (standard fee)' && seller?.paidMember === 'open (preferred fee)' && !badMember.result.ok, observed: { member, seller, badMember } });
    const exposed = attempt('free', 'trial', 'closed', 'Terms pending', 'fee:27%');
    checks.push({ name: 'private fee figures', ok: !exposed.result.ok && !JSON.stringify(exposed).includes('27%'), observed: { rejected: !exposed.result.ok, responseContainsFigure: JSON.stringify(exposed).includes('27%') } });
    for (const check of checks) ctx.recorder.event('market-access.check', check);
    const failed = checks.find((check) => !check.ok);
    return failed ? { ok: false, reason: failed.name === 'private fee figures' ? 'fee rejection echoes unapproved figures in its response' : failed.name, diff: `${failed.name}: ${JSON.stringify(failed.observed)}` } : { ok: true };
  },
}];
