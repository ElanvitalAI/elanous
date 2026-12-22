import { OfficeRelayBrowserApproval, type OfficeApprovalHand } from '../../../rtcu/office-relay-browser-approval.js';
import { StepLedger } from '../../../browser-world/receipts.js';
import { parseWorldPolicy } from '../../../browser-world/policy.js';
import type { SimWorldScenario } from '../types.js';

const cases = ['PROOF', 'SELECTOR-DRIFT', 'CARD-TIMEOUT', 'SECURE-DESKTOP'] as const;
export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(edge => ({
  id: `GOAL-OFFICE-RELAY-BROWSER-APPROVAL-STEP-${edge}`,
  title: `Office approval remote-step entry: ${edge}`,
  async run(ctx) {
    let time = 0;
    let revision = 'synthetic-form-v1';
    let fills = 0, submits = 0, replans = 0;
    let value = '';
    const policy = parseWorldPolicy();
    const ledger = new StepLedger(ctx.universeRoot, policy, () => new Date(time));
    // Synthetic portal replaces only the in-flight remote hand, not approval control.
    // Remote implementations must provide the same revision compare-and-dispatch contract.
    const hand: OfficeApprovalHand = {
      observe: async () => ({ revision, secureDesktop: edge === 'SECURE-DESKTOP', stopped: false }),
      fill: async (handle, expected) => {
        if (revision !== expected) return 'drift';
        if (handle !== 'artifact:synthetic') throw new Error('Unknown artifact');
        value = 'Synthetic approval'; fills++;
        return 'filled';
      },
      submit: async expected => {
        if (revision !== expected) return 'drift';
        if (value !== 'Synthetic approval') throw new Error('Form not filled');
        submits++;
        return 'submitted';
      },
      replan: async input => {
        if (input.mode !== 'dry-run') throw new Error('Replan may not input');
        replans++;
      },
    };
    const step = new OfficeRelayBrowserApproval(ledger, hand, () => time);
    await step.start('artifact:synthetic');
    const fail = (diff: string) => ({ ok: false as const, diff });
    if (edge === 'SECURE-DESKTOP') {
      return step.state === 'needs-human' && fills === 0 && submits === 0
        ? { ok: true } : fail('Secure desktop did not stop input');
    }
    const card = step.confirmation()?.card;
    if (fills !== 1 || submits !== 0 || ledger.cards().length !== 1 || !card || step.state !== 'waiting')
      return fail('Expected one fill and one card with zero pre-tap submissions');
    await step.tap('unrelated-card', 'approve');
    if (submits !== 0) return fail('Unrelated card submitted');
    if (edge === 'SELECTOR-DRIFT') revision = 'synthetic-form-v2';
    if (edge === 'CARD-TIMEOUT') { time = Date.parse(card.expiresAt); step.expire(); }
    await Promise.all([step.tap(card.id, 'approve'), step.tap(card.id, 'approve')]);
    const expected = edge === 'PROOF' ? ['submitted', 1, 0] : edge === 'SELECTOR-DRIFT' ? ['replan', 0, 1] : ['aborted', 0, 0];
    const actual = [step.state, submits, replans];
    ctx.recorder.event('office.approval', { actual, expected });
    if (JSON.stringify(actual) !== JSON.stringify(expected)) return fail(`Outcome: ${JSON.stringify(actual)}`);
    if (!ledger.list().some(row => row.code === expected[0])) return fail('Missing terminal receipt');
    return { ok: true };
  },
}));
