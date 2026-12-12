// The shared person channel for first-firing gates (cron door ⊕ HOOK-IN door): one card per pairing, only a person allows.
import { expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DecisionLedger } from './decision-ledger.js';
import { askFirstFiringByCard, firstFiringCardRef } from './first-firing-card.js';

const card = (ref: string) => ({ ref, title: '웹훅 deploy — 첫 발화 확인', situation: '웹훅 deploy 가 그래프를 처음 깨우려 한다', why: '위험 등급 외부 발신', raisedBy: 'els-hook-in' });

test('one card per pairing · unanswered = timeout (held) · a person «허용» approves · «거절» denies · an automated answer never allows', async () => {
  const root = mkdtempSync(join(tmpdir(), 'first-firing-card-'));
  const ledger = new DecisionLedger({ stateDir: root });
  const ref = firstFiringCardRef('hook', 'deploy', '/graphs/deploy.yaml', 'external-send');
  expect(await askFirstFiringByCard(root, card(ref), ledger)).toBe('timeout');
  expect(await askFirstFiringByCard(root, card(ref), ledger)).toBe('timeout');
  const cards = ledger.list({ status: 'all' }).filter(entry => entry.refs?.includes(ref));
  expect(cards).toHaveLength(1);
  expect(cards[0]!.options.map(option => option.label)).toEqual(['허용', '거절']);
  ledger.decide(cards[0]!.id, 'a', { kind: 'human' });
  expect(await askFirstFiringByCard(root, card(ref), ledger)).toBe('approve');

  const denied = firstFiringCardRef('hook', 'deploy', '/graphs/other.yaml', 'external-send');
  await askFirstFiringByCard(root, card(denied), ledger);
  ledger.decide(ledger.list({ status: 'open' }).find(entry => entry.refs?.includes(denied))!.id, 'b', { kind: 'human' });
  expect(await askFirstFiringByCard(root, card(denied), ledger)).toBe('deny');

  const automated = firstFiringCardRef('cron', 'schedule:x:clock', '0 9 * * *', 'write');
  await askFirstFiringByCard(root, card(automated), ledger);
  ledger.decide(ledger.list({ status: 'open' }).find(entry => entry.refs?.includes(automated))!.id, 'a', { kind: 'auto', agent: 'OP', delegation: 'test' });
  expect(await askFirstFiringByCard(root, card(automated), ledger)).toBe('timeout');
  expect(ledger.list({ status: 'all' })).toHaveLength(3);
});
