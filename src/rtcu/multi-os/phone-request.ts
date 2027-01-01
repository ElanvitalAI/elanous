import { askFinger, takeFinger, type FingerAsk, type FingerQuestion } from '../../auth/finger-proof.js';
import type { ScreenEntryCallContext } from '../screen-entry.js';

export interface PhoneJobRequest {
  readonly app: string;
  readonly say: string;
}

export interface PhoneJobProof {
  readonly number?: unknown;
  readonly signature?: unknown;
}

export interface PhoneJobStartCard {
  readonly approvalId: string;
  readonly planHash: string;
  readonly approval: FingerAsk;
  readonly plan: unknown;
}

export interface PhoneRequestScreen {
  prepare(ctx: ScreenEntryCallContext, params: PhoneJobRequest): Promise<unknown>;
  run(ctx: ScreenEntryCallContext, params: PhoneJobRequest & { approvalId: string; planHash: string }): Promise<any>;
}

export interface PhoneRequestDeps {
  readonly screen: PhoneRequestScreen;
  readonly stateRoot?: () => string;
  readonly isOwnerLocally?: () => boolean;
  readonly screenControlEnabled?: () => boolean;
  readonly macIdle?: () => boolean;
  readonly now?: () => number;
  readonly takeApproval?: (phoneId: string, question: FingerQuestion, proof: unknown, now: number) => boolean;
}

export function createPhoneRequestService(deps: PhoneRequestDeps) {
  const now = () => deps.now?.() ?? Date.now();
  const localOwner = () => deps.isOwnerLocally?.() ?? false;
  const enabled = () => deps.screenControlEnabled?.() ?? false;
  const idle = () => deps.macIdle?.() ?? false;

  async function request(phoneId: string, params: PhoneJobRequest): Promise<{ ok: true; card: PhoneJobStartCard } | { ok: false; reason: string; message: string }> {
    if (!localOwner()) return { ok: false, reason: 'owner_required', message: 'Only the owner at this Mac may receive phone job requests.' };
    const prepared = await deps.screen.prepare({ sessionId: `phone:${phoneId}`, isLocalDesktop: true, isOperator: true }, params) as {
      ok: boolean; approvalId?: string; planHash?: string; [key: string]: unknown;
    };
    if (!prepared.ok && prepared.reason === 'no_usable_guest' && typeof prepared.message === 'string' && prepared.message.trim()) {
      return { ok: false, reason: 'no_usable_guest', message: prepared.message };
    }
    if (!prepared.ok || typeof prepared.approvalId !== 'string' || typeof prepared.planHash !== 'string') {
      return { ok: false, reason: 'plan_unavailable', message: 'The Mac could not make a start plan.' };
    }
    const question: FingerQuestion = {
      kind: 'workflow', id: prepared.approvalId, answer: 'yes',
      text: `Start the exact Mac and Windows plan ${prepared.planHash}.`,
    };
    const approval = askFinger(phoneId, question, now());
    return { ok: true, card: { approvalId: prepared.approvalId, planHash: prepared.planHash, approval, plan: prepared } };
  }

  async function approve(phoneId: string, request: PhoneJobStartCard, params: PhoneJobRequest, proof: PhoneJobProof): Promise<unknown> {
    if (!localOwner()) return { ok: false, reason: 'owner_required', message: 'Only the owner at this Mac may start phone jobs.' };
    if (!enabled()) return { ok: false, reason: 'phone_start_disabled', message: 'Turn on “My phone may start jobs here” on the Mac first.' };
    if (!idle()) return { ok: false, reason: 'mac_busy', message: 'The Mac must be idle before a phone job can start.' };
    const question: FingerQuestion = {
      kind: 'workflow', id: request.approvalId, answer: 'yes',
      text: `Start the exact Mac and Windows plan ${request.planHash}.`,
    };
    const valid = deps.takeApproval
      ? deps.takeApproval(phoneId, question, proof, now())
      : takeFinger(phoneId, question, proof, { dir: deps.stateRoot?.(), now: now() });
    if (!valid) return { ok: false, reason: 'approval_invalid', message: 'The phone approval is missing, expired, reused, or for another plan.' };
    return deps.screen.run({ sessionId: `phone:${phoneId}`, isLocalDesktop: true, isOperator: true }, {
      ...params, approvalId: request.approvalId, planHash: request.planHash,
    });
  }

  return { request, approve };
}
