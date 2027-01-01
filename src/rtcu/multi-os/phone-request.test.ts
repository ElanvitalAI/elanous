import { expect, test } from 'bun:test';
import { createPhoneRequestService } from './phone-request.js';

const requestParams = { app: 'Excel', say: 'on the Windows PC, total the office sheet and return the result' };

function screen(run: (ctx: unknown, params: unknown) => Promise<unknown>) {
  return {
    prepare: async () => ({ ok: true, approvalId: 'approval-1', planHash: 'digest-1', shown: 'start card' }),
    run,
  };
}

test('phone request refuses without the Mac switch, without proof, and for another phone', async () => {
  let runs = 0;
  let allowed = false;
  let currentPhone = '';
  const service = createPhoneRequestService({
    screen: screen(async () => { runs++; return { ok: true, result: 'office result' }; }),
    isOwnerLocally: () => true,
    screenControlEnabled: () => allowed,
    macIdle: () => true,
    takeApproval: (phone) => phone === currentPhone,
  });
  const card = await service.request('owner-phone', requestParams);
  expect(card.ok).toBe(true);
  if (!card.ok) return;
  const denySwitch = await service.approve('owner-phone', card.card, requestParams, { number: card.card.approval.number });
  expect(denySwitch).toMatchObject({ ok: false, reason: 'phone_start_disabled' });
  allowed = true;
  const noProof = await service.approve('owner-phone', card.card, requestParams, {});
  expect(noProof).toMatchObject({ ok: false, reason: 'approval_invalid' });
  const otherPhone = await service.approve('second-phone', card.card, requestParams, { number: card.card.approval.number });
  expect(otherPhone).toMatchObject({ ok: false, reason: 'approval_invalid' });
  expect(runs).toBe(0);
});

test('the owner phone starts the exact shown plan once and receives its result', async () => {
  let runs = 0;
  let consumed = false;
  let seen!: unknown;
  const service = createPhoneRequestService({
    screen: screen(async (_ctx, params) => { runs++; seen = params; return { ok: true, result: 'office result' }; }),
    isOwnerLocally: () => true,
    screenControlEnabled: () => true,
    macIdle: () => true,
    takeApproval: (_phone, question) => question.text === 'Start the exact Mac and Windows plan digest-1.' && !consumed && (consumed = true),
  });
  const card = await service.request('owner-phone', requestParams);
  expect(card.ok).toBe(true);
  if (!card.ok) return;
  const result = await service.approve('owner-phone', card.card, requestParams, { number: card.card.approval.number, signature: 'signed-digest-1' });
  expect(result).toEqual({ ok: true, result: 'office result' });
  expect(seen).toEqual({ ...requestParams, approvalId: 'approval-1', planHash: 'digest-1' });
  expect(runs).toBe(1);
  expect(await service.approve('owner-phone', card.card, requestParams, { number: card.card.approval.number })).toMatchObject({ ok: false, reason: 'approval_invalid' });
  expect(runs).toBe(1);
});

test('a person at the Mac or a late yes never starts the phone job', async () => {
  let runs = 0;
  let personPresent = true;
  const service = createPhoneRequestService({
    screen: screen(async () => { runs++; return { ok: true }; }),
    isOwnerLocally: () => true,
    screenControlEnabled: () => true,
    macIdle: () => !personPresent,
    takeApproval: () => true,
  });
  const card = await service.request('owner-phone', requestParams);
  expect(card.ok).toBe(true);
  if (!card.ok) return;
  expect(await service.approve('owner-phone', card.card, requestParams, {})).toMatchObject({ ok: false, reason: 'mac_busy' });
  personPresent = false;
  expect(await service.approve('owner-phone', card.card, requestParams, {})).toMatchObject({ ok: true });
  expect(runs).toBe(1);
});

test('phone reports an unavailable Windows computer without starting work', async () => {
  let runs = 0;
  const service = createPhoneRequestService({
    screen: {
      prepare: async () => ({ ok: false, reason: 'no_usable_guest', message: 'Windows is not available. Nothing was run.' }),
      run: async () => { runs++; return { ok: true }; },
    },
    isOwnerLocally: () => true,
  });
  expect(await service.request('owner-phone', requestParams)).toEqual({
    ok: false, reason: 'no_usable_guest', message: 'Windows is not available. Nothing was run.',
  });
  expect(runs).toBe(0);
});

test('a remote session cannot make a phone start card', async () => {
  const service = createPhoneRequestService({
    screen: screen(async () => ({ ok: true })),
    isOwnerLocally: () => false,
    screenControlEnabled: () => true,
    macIdle: () => true,
  });
  expect(await service.request('owner-phone', requestParams)).toMatchObject({ ok: false, reason: 'owner_required' });
});
