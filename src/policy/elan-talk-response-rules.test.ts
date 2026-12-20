import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MsgStore } from '../msg/msg-store.js';
import { loadElanLedgerPolicy, readRx, rxPath } from '../kit/elan-ledger/index.js';
import { sayToLoopAgent } from '../loop-agent/v3/loop-tab-talk.js';
import { elanTalkRule } from './rules.js';
import { agentDoors } from '../kit/mail-act-door/index.js';

test('a talk instruction creates an Elan-owned prescription', () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'elan-talk-test-'));
  const store = new MsgStore(join(stateRoot, 'mail.db'), { addressBook: null, readers: null, cosDoor: null, batonDir: null, incidentStateRoot: null });
  try {
    const now = new Date('2026-12-12T00:00:00Z');
    sayToLoopAgent({ store, stateRoot, agentId: 'guardian', address: 'GUARDIAN', speaker: 'CROWN', now, text: '자원 현황 확인해줘' });
    const path = rxPath(stateRoot, 'default', { elan: 'guardian' }, loadElanLedgerPolicy());
    expect(readRx(path)).toMatchObject([{ elan: 'CROWN', actor: 'GUARDIAN', door: 'resource.status', due: '2026-12-12T00:05:00.000Z', verify: 'probe:door-ran:resource.status#mail1' }]);
  } finally {
    store.close();
    rmSync(stateRoot, { recursive: true, force: true });
  }
});

// r2 must-1: «자원 현황 알려줘» is an instruction for the read-only status door, never a question the voice answers
test('a status request in any phrasing maps to the status door', () => {
  const doors = agentDoors('guardian').filter(d => d.owner === 'GUARDIAN');
  for (const text of ['자원 현황 알려줘', '자원 현황 좀 알려줘', '자원 현황 보여줘', '자원 현황 확인해줘', '자원 현황'])
    expect({ text, rule: elanTalkRule(text, doors) }).toMatchObject({ text, rule: { kind: 'prescribe', door: 'resource.status', confirm: false } });
  for (const text of ['서버 삭제해주세요', '서버 삭제해주세요?', '미분류 입력'])
    expect(elanTalkRule(text, doors).kind).toBe('refuse');
  expect(elanTalkRule('호스트 부하 어때?', doors).kind).toBe('question');
});
