import { expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BUILTIN_MAIL_ADDRESSES_FILE, readMailAddressBook } from '../../../kit/mail-door/addresses.js';
import { answerAuditOwnerInbox } from '../../../loop-agent/v3/audit-owner-inbox.js';
import { organId } from '../../../loop-agent/organ-id.js';
import { MsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './audit-owner-reply-loop.js';

test('AUD-OWNER-REPLY-LOOP: door mail for the demoted audit body goes to its owner loop (ALIAS-OWNER-WAKE 671b62ea95)', () => {
  const store = new MsgStore(':memory:', { addressBook: readMailAddressBook([BUILTIN_MAIL_ADDRESSES_FILE]) });
  try {
    const request = store.post({ from: 'SIM-REQUESTER', to: 'loop:supervisor-auditor', kind: 'request', body: 'Audit the synthetic worker.' });
    expect(request.to).toBe(organId('JUDGE-BUTLER'));
  } finally {
    store.close();
  }
});

test('the existing audit graph answers once across two ticks and leaves judgment pending', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'audit-owner-inbox-'));
  try {
    const scene = simWorldScenarios[0]!;
    const result = await scene.run({ world: 'supervisors', scenarioId: scene.id, seed: 1, engine: 'graph',
      universeRoot, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});

test('the legacy address gets one actionable blocked reply when the requested reading is absent', () => {
  const now = new Date('2026-12-07T00:00:00Z');
  const store = new MsgStore(':memory:', { now: () => now, addressBook: readMailAddressBook([BUILTIN_MAIL_ADDRESSES_FILE]) });
  try {
    const request = store.post({ from: 'SIM-REQUESTER', to: 'SUPERVISOR-AUDITOR', kind: 'request',
      body: 'Audit the missing worker.', refs: ['agent:missing-worker'] });
    expect(request.to).toBe('AUD');
    const input = { store, address: 'AUD', now, verdicts: [] };
    expect(answerAuditOwnerInbox(input)).toBe(1);
    expect(answerAuditOwnerInbox(input)).toBe(0);
    expect(store.list('SIM-REQUESTER').map(mail => [mail.from, mail.replyTo, mail.body])).toEqual([
      ['AUD', request.id, 'Blocked: the current fleet audit has no reading for missing-worker. Verify its registration and last tick, then resubmit.'],
    ]);
  } finally {
    store.close();
  }
});

test('the audit owner repairs a receipt interrupted after the reply was written', () => {
  const now = new Date('2026-12-07T00:00:00Z');
  const store = new MsgStore(':memory:', { now: () => now });
  try {
    const request = store.post({ from: 'SIM-REQUESTER', to: 'AUD', kind: 'request', body: 'Audit the synthetic worker.' });
    const input = { store, address: 'AUD', now, verdicts: [] };
    const recordReceipt = store.recordReceipt.bind(store);
    const failSeen = spyOn(store, 'recordReceipt').mockImplementation(receipt => {
      if (receipt.state === 'seen') throw new Error('simulated seen write failure');
      return recordReceipt(receipt);
    });
    try {
      expect(() => answerAuditOwnerInbox(input)).toThrow('simulated seen write failure');
    } finally {
      failSeen.mockRestore();
    }
    expect(store.list('SIM-REQUESTER')).toHaveLength(1);
    answerAuditOwnerInbox(input);
    expect(store.list('SIM-REQUESTER')).toHaveLength(1);
    expect(store.listReceipts({ messageId: request.id }).filter(receipt => receipt.state === 'seen')).toHaveLength(1);
  } finally {
    store.close();
  }
});
