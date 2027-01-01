import { expect, test } from 'bun:test';
import { dispatchGraphContract } from '../capabilities.js';
import { createAbsorbBriefMemberRegistry } from './absorb-member-registry.js';

test('default brief notification sends only the verified member briefing and fails closed on transport failure', async () => {
  const sent: string[] = [];
  let delivery = true;
  const registry = createAbsorbBriefMemberRegistry(message => {
    sent.push(message.refId ?? 'missing');
    return delivery;
  });
  const request = (
    verifiedOwnerId: string | undefined,
    memberId: string,
    refId: string,
    briefingId = 'brief-a',
  ) =>
    dispatchGraphContract('notify.channel@1', {
      graphId: 'absorb-brief', runId: 'run-1', nodeId: 'notify', verifiedOwnerId,
      input: { context: { memberId } }, graphInput: { context: { memberId } },
      nodeInput: { text: 'Brief ready', kind: 'notify', refId },
      outputs: { brief: { evidence: { briefing: { id: briefingId } } } },
    }, registry);
  expect(await request(undefined, 'member-a', 'brief-a')).toMatchObject({ ok: false });
  expect(await request('member-a', 'member-b', 'brief-a')).toMatchObject({ ok: false });
  expect(await request('member-a', 'member-a', 'brief-b')).toMatchObject({ ok: false });
  expect(sent).toEqual([]);
  expect(await request('member-a', 'member-a', 'brief-a')).toMatchObject({ ok: true, result: { delivered: true } });
  expect(sent).toEqual(['brief-a']);
  delivery = false;
  // Replay of an already-delivered briefing returns the original receipt without re-invoking transport (#45500).
  expect(await request('member-a', 'member-a', 'brief-a')).toMatchObject({ ok: true, result: { delivered: true } });
  expect(sent).toEqual(['brief-a']);
  // A fresh briefing fails closed on transport failure and is not cached, so a later retry succeeds.
  expect(await request('member-a', 'member-a', 'brief-c', 'brief-c')).toMatchObject({
    ok: false,
    outcome: 'failed',
    error: 'contract-exhausted',
    evidence: { attempts: [{ provider: 'absorb-member-brief-notify', reason: 'delivery_failed' }] },
  });
  expect(sent).toEqual(['brief-a', 'brief-c']);
  delivery = true;
  expect(await request('member-a', 'member-a', 'brief-c', 'brief-c')).toMatchObject({ ok: true, result: { delivered: true } });
  expect(sent).toEqual(['brief-a', 'brief-c', 'brief-c']);
});
