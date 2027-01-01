import { createScreenEntryService } from '../../../../src/rtcu/screen-entry.js';
import { createPhoneRequestService } from '../../../../src/rtcu/multi-os/phone-request.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const sentence = { app: 'Excel', say: 'on Windows total the office sheet and put the result into Mac Keynote' };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WINMAC-ASKED-FROM-THE-PHONE',
  title: 'From the phone the owner starts a job on the Mac and Windows PC at the office',
  async run(ctx) {
    let enabled = false;
    let idle = true;
    let starts: number = 0;
    const getStarts = () => starts;
    let seenPlan = '';
    let resultDelivered = '';
    const screen = createScreenEntryService({
      stateRoot: () => ctx.universeRoot,
      platform: () => 'darwin',
      askModel: async () => JSON.stringify({ rows: [['Item', 'Total']] }),
      twoComputerRun: async (parts, _call, plan) => {
        starts++;
        seenPlan = JSON.stringify({ parts, plan });
        resultDelivered = 'office result: 42';
        return { ok: true, card: { kind: 'rtcu.output-card@1', status: 'done', result: resultDelivered, planHash: plan.planHash, ref: { graph: 'phone-scene', run: '1', node: 'handoff' }, buttons: [], evidence: {} } };
      },
    });
    let consumed = false;
    let late = false;
    let cardHash = '';
    const phone = createPhoneRequestService({
      screen: {
        prepare: (call, params) => screen.prepare(call, params),
        run: (call, params) => screen.run(call, { ...params, approvalId: params.approvalId, planHash: params.planHash }),
      },
      isOwnerLocally: () => true,
      screenControlEnabled: () => enabled,
      macIdle: () => idle,
      takeApproval: (phoneId, question, proof) => phoneId === 'owner-phone' && question.text === `Start the exact Mac and Windows plan ${cardHash}.` && (proof as { signature?: unknown }).signature === 'owner-phone-signature' && !late && !consumed && (consumed = true),
    });

    const card = await phone.request('owner-phone', sentence);
    if (!card.ok) return simWorldFailure(JSON.stringify(card), 'owner phone did not receive a start card');
    if (!card.card.planHash || !card.card.approval.number) return simWorldFailure(JSON.stringify(card), 'start card omitted the exact plan approval');
    cardHash = card.card.planHash;

    const noSwitch: any = await phone.approve('owner-phone', card.card, sentence, { number: card.card.approval.number });
    if (noSwitch.ok || getStarts() !== 0) return simWorldFailure(JSON.stringify(noSwitch), 'C1 switch-off denial failed');
    enabled = true;
    idle = false;
    const personAtMac: any = await phone.approve('owner-phone', card.card, sentence, { number: card.card.approval.number });
    if (personAtMac.ok || getStarts() !== 0) return simWorldFailure(JSON.stringify(personAtMac), 'E1 active Mac denial failed');
    idle = true;
    const noProof: any = await phone.approve('owner-phone', card.card, sentence, {});
    if (noProof.ok || getStarts() !== 0) return simWorldFailure(JSON.stringify(noProof), 'C1 missing proof denial failed');
    const otherPlan: any = await phone.approve('owner-phone', { ...card.card, planHash: 'other-digest' }, sentence, { number: card.card.approval.number });
    if (otherPlan.ok || getStarts() !== 0) return simWorldFailure(JSON.stringify(otherPlan), 'C1 other-plan denial failed');
    late = true;
    const lateYes: any = await phone.approve('owner-phone', card.card, sentence, { number: card.card.approval.number });
    if (lateYes.ok || getStarts() !== 0) return simWorldFailure(JSON.stringify(lateYes), 'E2 late approval was accepted');
    late = false;
    consumed = false;
    const yes: any = await phone.approve('owner-phone', card.card, sentence, { number: card.card.approval.number, signature: 'owner-phone-signature' });
    if (!yes.ok || getStarts() !== 1 || !seenPlan.includes(card.card.planHash) || resultDelivered !== 'office result: 42') return simWorldFailure(JSON.stringify(yes), 'C2 exact plan did not run once and return');
    const replay: any = await phone.approve('second-phone', card.card, sentence, { number: card.card.approval.number, signature: 'owner-phone-signature' });
    if (replay.ok || getStarts() !== 1) return simWorldFailure(JSON.stringify(replay), 'U1 second phone replay was accepted');
    ctx.recorder.event('winmac.phone', { seed: ctx.seed, checks: ['switch', 'proof', 'exact-plan-once', 'idle', 'expiry/replay', 'result'] });
    return { ok: true };
  },
}];
