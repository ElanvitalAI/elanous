import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { defaultMsgStorePath, openMsgStore } from '../../msg/msg-store.js';
import { readDeskMailbox } from './mailbox-read.js';

test('fold nonrequests and ledger each outcome exactly once across retries', () => {
  const root = mkdtempSync(join(tmpdir(), 'desk-echo-'));
  const mail = openMsgStore(defaultMsgStorePath(root));
  try {
    for (const from of ['TRAIN-MANAGER', 'COS', 'DSP']) mail.post({ from, to: 'GATE-DESK', kind: 'info', intent: 'request', body: 'pregate 정보' });
    for (let i = 0; i < 2; i++) mail.post({ from: 'TC', to: 'GATE-DESK', kind: 'reply', intent: 'request', body: '기관 접수' });
    mail.post({ from: 'TC', to: 'GATE-DESK', kind: 'request', body: `pregate PR #123 head ${'a'.repeat(40)}` });
    mail.post({ from: 'DSP', to: 'GATE-DESK', kind: 'request', body: '기관 접수 정보' });
    readDeskMailbox(root, 'GATE-DESK', Date.now());
    readDeskMailbox(root, 'GATE-DESK', Date.now());
    expect(mail.list('TC').filter(m => m.from === 'GATE-DESK')).toHaveLength(1);
    const rows = readFileSync(join(root, 'loop-agents', 'gate-desk', 'cases.jsonl'), 'utf8').trim().split('\n').map(x => JSON.parse(x));
    expect(rows).toHaveLength(7);
    expect(rows.filter(x => x.kind === 'act')).toHaveLength(1);
  } finally { mail.close(); rmSync(root, { recursive: true, force: true }); }
});
