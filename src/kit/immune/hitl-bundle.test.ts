import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { openMsgStore } from '../../msg/msg-store.js';
import { readCases } from '../case-ledger/index.js';
import {
  HITL_BUNDLE_SCHEMA,
  HITL_CASE_DOMAIN,
  answerHitlBundle,
  isAssignmentExcluded,
  resolveImmuneHitl,
} from './hitl-bundle.js';
import { ledgerPath, readMemory } from './memory-ledger.js';
import type { AntigenSignature } from './types.js';

const NOW = '2026-12-26T00:00:00.000Z';
const ANSWER_AT = '2026-12-26T00:05:00.000Z';
const RECUR_AT = '2026-12-26T00:10:00.000Z';

describe('ELAN-IMMUNE-HITL-BUNDLE', () => {
  test('login-expired routes 1 hitl-bundle@1 to COS (0 OP), excludes assignment, records hitl-answer, and closes recurrence autonomously', () => {
    const root = mkdtempSync(join(tmpdir(), 'immune-hitl-'));
    try {
      const sig: AntigenSignature = { zone: 'hand', antigen: 'login-expired', cause: 'oauth-expired', target: 'hand-1' };
      const first = resolveImmuneHitl({
        stateRoot: root,
        signature: sig,
        reason: 'human-boundary',
        why: 'Login expired on hand-1',
        evidence: [{ observedAt: NOW, door: 'credential-keeper', line: 'oauth token expired' }],
        now: NOW,
        incidentId: 'inc-1',
      });
      expect(first.ok).toBe(true);
      if (!first.ok || first.status !== 'hitl-routed') throw new Error('expected hitl-routed');
      expect(first.bundle.schema).toBe(HITL_BUNDLE_SCHEMA);
      expect(first.bundle.route).toBe('COS');
      expect(first.cosDelivered).toBe(1);
      expect(first.opContacted).toBe(0);
      expect(isAssignmentExcluded(root, 'hand-1')).toBe(true);

      const second = resolveImmuneHitl({
        stateRoot: root,
        signature: sig,
        reason: 'human-boundary',
        why: 'Login expired on hand-1',
        evidence: [{ observedAt: NOW, door: 'credential-keeper', line: 'oauth token expired' }],
        now: NOW,
        incidentId: 'inc-1',
      });
      expect(second.ok && second.status === 'hitl-routed' && second.cosDelivered).toBe(0);

      const store = openMsgStore(join(root, 'msg/messages.db'));
      try {
        expect(store.listByRecipient('COS')).toHaveLength(1);
        expect(store.listByRecipient('OP')).toHaveLength(0);
      } finally {
        store.close();
      }

      const ans = answerHitlBundle({
        stateRoot: root,
        bundleId: first.bundle.id,
        choice: 'keep-excluded',
        actor: 'OP',
        at: ANSWER_AT,
      });
      expect(ans.ok).toBe(true);
      expect(readMemory(root).filter(r => r.kind === 'hitl-answer')).toHaveLength(1);

      const recur = resolveImmuneHitl({
        stateRoot: root,
        signature: { ...sig, target: 'hand-2' },
        reason: 'human-boundary',
        why: 'Login expired on hand-2',
        evidence: [{ observedAt: RECUR_AT, door: 'credential-keeper', line: 'oauth token expired' }],
        now: RECUR_AT,
        incidentId: 'inc-2',
      });
      expect(recur.ok).toBe(true);
      expect(recur.status).toBe('closed-without-hitl');
      expect(recur.cosDelivered).toBe(0);
      expect(recur.opContacted).toBe(0);
      expect(isAssignmentExcluded(root, 'hand-2')).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('refuses out-of-contract inputs, stale answers, and unreadable ledgers with 0 state changes', () => {
    const root = mkdtempSync(join(tmpdir(), 'immune-hitl-edge-'));
    try {
      const emptyAns = answerHitlBundle({ stateRoot: root, bundleId: 'hitl-missing', choice: 'keep-excluded', actor: 'OP', at: ANSWER_AT });
      expect(emptyAns.ok).toBe(false);
      expect(readMemory(root)).toHaveLength(0);
      expect(readCases(root, HITL_CASE_DOMAIN)).toHaveLength(0);

      const sig: AntigenSignature = { zone: 'hand', antigen: 'login-expired', cause: 'oauth-expired', target: 'hand-stale' };
      const routed = resolveImmuneHitl({
        stateRoot: root,
        signature: sig,
        reason: 'human-boundary',
        why: 'Login expired on hand-stale',
        evidence: [{ observedAt: NOW, door: 'credential-keeper', line: 'oauth token expired' }],
        now: NOW,
        incidentId: 'inc-stale',
      });
      if (!routed.ok || routed.status !== 'hitl-routed') throw new Error('expected hitl-routed');

      expect(answerHitlBundle({ stateRoot: root, bundleId: routed.bundle.id, choice: '', actor: 'OP', at: ANSWER_AT }).ok).toBe(false);
      expect(answerHitlBundle({ stateRoot: root, bundleId: routed.bundle.id, choice: 'keep-excluded', actor: 'GUEST', at: ANSWER_AT }).ok).toBe(false);
      expect(answerHitlBundle({ stateRoot: root, bundleId: routed.bundle.id, choice: 'bogus', actor: 'OP', at: ANSWER_AT }).ok).toBe(false);

      // Answer, then test staleness window.
      expect(answerHitlBundle({ stateRoot: root, bundleId: routed.bundle.id, choice: 'keep-excluded', actor: 'OP', at: ANSWER_AT }).ok).toBe(true);
      const staleWindow = Math.floor((Date.parse(RECUR_AT) - Date.parse(ANSWER_AT)) / 2);
      const staleRecur = resolveImmuneHitl({
        stateRoot: root,
        signature: { ...sig, target: 'hand-stale-2' },
        reason: 'human-boundary',
        why: 'Stale answer must not close',
        evidence: [{ observedAt: RECUR_AT, door: 'credential-keeper', line: 'oauth token expired' }],
        now: RECUR_AT,
        incidentId: 'inc-stale-2',
        maxAnswerAgeMs: staleWindow,
      });
      expect(staleRecur.ok && staleRecur.status).toBe('hitl-routed');

      // Corrupt ledger fails closed.
      const corruptRoot = join(root, 'corrupt');
      mkdirSync(dirname(ledgerPath(corruptRoot)), { recursive: true });
      writeFileSync(ledgerPath(corruptRoot), '{corrupt\n', 'utf8');
      const corruptRes = resolveImmuneHitl({
        stateRoot: corruptRoot,
        signature: sig,
        reason: 'human-boundary',
        why: 'Corrupt ledger',
        evidence: [{ observedAt: NOW, door: 'credential-keeper', line: 'oauth token expired' }],
        now: NOW,
      });
      expect(corruptRes.ok).toBe(false);
      expect(corruptRes.status).toBe('refused');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('returns a string mail id in the HITL result contract', () => {
    const root = mkdtempSync(join(tmpdir(), 'immune-hitl-mail-id-'));
    try {
      const result = resolveImmuneHitl({
        stateRoot: root,
        signature: { zone: 'hand', antigen: 'login-expired', cause: 'oauth-expired', target: 'hand-mail-id' },
        reason: 'human-boundary',
        why: 'Login expired on hand-mail-id',
        evidence: [{ observedAt: NOW, door: 'credential-keeper', line: 'oauth token expired' }],
        now: NOW,
        incidentId: 'inc-mail-id',
      });
      expect(result.ok).toBe(true);
      if (!result.ok || result.status !== 'hitl-routed') throw new Error('expected hitl-routed');
      expect(typeof result.mailId).toBe('string');
      expect(result.mailId).toBe('1');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
