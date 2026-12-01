import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { MsgStore } from './msg-store.js';
import {
  defaultMsgThreadAutoPolicyPath,
  extractStructuredThreadRefs,
  loadMsgThreadAutoPolicy,
} from './msg-thread-auto.js';

const REPO = resolve(import.meta.dir, '../..');
const POLICY_PATH = defaultMsgThreadAutoPolicyPath(REPO);

describe('MSG-THREAD-AUTO', () => {
  test('loads thread-binding policy YAML and extracts structured refs without scanning body text', () => {
    const policy = loadMsgThreadAutoPolicy(POLICY_PATH);
    expect(policy.version).toBe(1);
    expect(Number.isFinite(policy.windowMs)).toBe(true);
    expect(policy.requestIntents).toContain('request');
    expect(policy.structuredRefPrefixes).toEqual(['cell:', 'pr:']);
    expect(extractStructuredThreadRefs(['cell:ALPHA', 'PR:41440', 'note:ignored'], policy.structuredRefPrefixes)).toEqual([
      'cell:ALPHA',
      'pr:41440',
    ]);
  });

  test('auto-binds 10 new-mail replies to their open counterparty requests and leaves unrelated mail unbound', () => {
    const policy = loadMsgThreadAutoPolicy(POLICY_PATH);
    let nowMs = Date.parse('2026-12-01T10:00:00.000Z');
    const store = new MsgStore(':memory:', { now: () => new Date(nowMs) });
    try {
      const boundPairs: Array<{ reqId: number; corrId: string; replyId: number }> = [];

      // 10 open requests + 10 fresh replies posted WITHOUT explicit replyTo or correlationId
      for (let i = 1; i <= 10; i += 1) {
        const cellRef = `cell:AUTO-CELL-${i}`;
        const req = store.post({
          from: 'DSP',
          to: `HAND-${i}`,
          kind: 'request',
          intent: 'request',
          refs: [cellRef],
          body: `please implement ${cellRef}`,
        });
        expect(req.correlationId).toBeDefined();
        expect(req.replyTo).toBeUndefined();

        nowMs += 60_000;
        const reply = store.post({
          from: `HAND-${i}`,
          to: 'DSP',
          kind: 'report',
          refs: [cellRef],
          body: 'done and pregate green',
        });
        expect(reply.replyTo).toBe(req.id);
        expect(reply.correlationId).toBe(req.correlationId);
        expect(store.listThread(req.id).map((m) => m.id)).toEqual([req.id, reply.id]);
        boundPairs.push({ reqId: req.id, corrId: req.correlationId!, replyId: reply.id });
      }
      expect(boundPairs.length).toBe(10);

      // Unrelated mail #1: mentions cell name in BODY ONLY (no structured refs) -> MUST NOT bind (zero body regex)
      const bodyOnly = store.post({
        from: 'HAND-1',
        to: 'DSP',
        kind: 'info',
        body: 'talking about cell:AUTO-CELL-1 in prose without refs',
      });
      expect(bodyOnly.replyTo).toBeUndefined();
      expect(bodyOnly.correlationId).toBeUndefined();

      // Unrelated mail #2: different cell ref -> MUST NOT bind
      const diffCell = store.post({
        from: 'HAND-1',
        to: 'DSP',
        kind: 'info',
        refs: ['cell:UNRELATED-999'],
        body: 'status update for another cell',
      });
      expect(diffCell.replyTo).toBeUndefined();
      expect(diffCell.correlationId).toBeUndefined();

      // Unrelated mail #3: different counterparty on same cell ref -> MUST NOT bind
      const diffParty = store.post({
        from: 'HAND-2',
        to: 'TC',
        kind: 'info',
        refs: ['cell:AUTO-CELL-2'],
        body: 'fyi to third party',
      });
      expect(diffParty.replyTo).toBeUndefined();
      expect(diffParty.correlationId).toBeUndefined();

      // Unrelated mail #4: outside policy window_ms -> MUST NOT bind
      nowMs += policy.windowMs + 60_000; // 출처: graphs/policies/msg-thread-auto.yaml
      const expired = store.post({
        from: 'HAND-3',
        to: 'DSP',
        kind: 'report',
        refs: ['cell:AUTO-CELL-3'],
        body: 'arrived after thread window elapsed',
      });
      expect(expired.replyTo).toBeUndefined();
      expect(expired.correlationId).toBeUndefined();
    } finally {
      store.close();
    }
  });

  test('auto-bind integrates with dedupe auto-ack and explicit correlationId/replyTo always wins', () => {
    const now = new Date('2026-12-01T11:00:00.000Z');
    const store = new MsgStore(':memory:', { now: () => now });
    try {
      const req = store.post({
        from: 'TC',
        to: 'HAND-AGY-1',
        kind: 'request',
        refs: ['pr:41440'],
        body: 'please fix changed-tsc on PR 41440',
      });
      expect(req.correlationId).toBeDefined();

      // New-mail reply with dedupe: true auto-binds replyTo + correlationId AND auto-acks the original request
      const reply = store.post(
        {
          from: 'HAND-AGY-1',
          to: 'TC',
          kind: 'report',
          refs: ['pr:41440'],
          body: 'fixed and pushed',
        },
        { dedupe: true },
      );
      expect(reply.replyTo).toBe(req.id);
      expect(reply.correlationId).toBe(req.correlationId);
      expect(reply.autoAcked).toBe(req.id);

      // Explicit different correlationId must NOT cross-bind onto req
      const separate = store.post({
        from: 'HAND-AGY-1',
        to: 'TC',
        kind: 'info',
        refs: ['pr:41440'],
        correlationId: 'explicit-separate-thread',
        body: 'separate correlation chain',
      });
      expect(separate.replyTo).toBeUndefined();
      expect(separate.correlationId).toBe('explicit-separate-thread');
    } finally {
      store.close();
    }
  });
});
