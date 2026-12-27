import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MsgStore, setSeatAliasReader } from '../../msg/msg-store.js';
import { liveRiskPolicy, liveRiskPorts } from './live.js';

test('live replies retain the policy respondent for canonical mail addresses and refuse ambiguity', () => {
  const root = mkdtempSync(join(tmpdir(), 'risk-reply-address-'));
  try {
    mkdirSync(join(root, 'msg'), { recursive: true });
    const store = new MsgStore(join(root, 'msg', 'messages.db'));
    const request = store.post({ from: 'COS', to: 'JUDGE-BUTLER', body: 'report please' });
    store.post({ from: 'JUDGE-BUTLER', to: 'COS', body: 'first', replyTo: request.id });
    store.post({ from: 'OUTSIDER', to: 'COS', body: 'unknown', replyTo: request.id });
    store.close();
    const ports = liveRiskPorts(root);
    expect(ports.replies([request.id]).map(r => [r.from, r.body])).toEqual([
      ['JUDGE-BUTLER', 'first'], ['', 'unknown'],
    ]);
    expect(ports.replies([])).toEqual([]);
    const policy = liveRiskPolicy();
    const ambiguous = { ...policy, report: { ...policy.report, respondents: ['JUDGE-BUTLER', 'REVIEW-LOOP'] } };
    expect(liveRiskPorts(root, { policy: ambiguous }).replies([request.id]).map(r => r.from)).toEqual(['', '']);
    expect(ports.replies([request.id]).map(r => r.from)).toEqual(['JUDGE-BUTLER', '']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('live replies index policy respondents once across repeated reads', () => {
  const root = mkdtempSync(join(tmpdir(), 'risk-reply-address-index-'));
  try {
    mkdirSync(join(root, 'msg'), { recursive: true });
    const store = new MsgStore(join(root, 'msg', 'messages.db'));
    const request = store.post({ from: 'COS', to: 'JUDGE-BUTLER', body: 'report please' });
    store.post({ from: 'HAND-01', to: 'COS', body: 'first', replyTo: request.id });
    store.close();
    let aliasReads = 0;
    setSeatAliasReader(() => { aliasReads += 1; return new Map(); });
    try {
      const basePolicy = liveRiskPolicy();
      const policy = { ...basePolicy, report: { ...basePolicy.report, respondents: ['HAND-01', 'HAND-02'] } };
      const ports = liveRiskPorts(root, { policy });
      expect(ports.replies([request.id, request.id]).map(r => r.from)).toEqual(['HAND-01', 'HAND-01']);
      expect(ports.replies([request.id]).map(r => r.from)).toEqual(['HAND-01']);
      expect(aliasReads).toBe(policy.report.respondents.length);
    } finally { setSeatAliasReader(null); }
  } finally { setSeatAliasReader(null); rmSync(root, { recursive: true, force: true }); }
});
