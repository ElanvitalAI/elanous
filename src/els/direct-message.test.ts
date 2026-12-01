import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDirectMessageListener, type DirectMessageFrame } from '../agent-events/direct-message.js';
import type { MessageEnvelope } from '../worker/contract.js';
import {
  authorizeDirectMessage,
  createConsumerDirectMessageBinding,
  createDirectMessageChannel,
  createSocketDirectMessageBinding,
  type DirectMessageTargetPane,
} from './direct-message.js';

const envelope = (over: Partial<MessageEnvelope> = {}): MessageEnvelope => ({
  id: 'msg-op-100',
  from: 'OP',
  to: 'eln-op-worker',
  kind: 'request',
  priority: 'urgent',
  correlationId: 'corr-100',
  ttlMs: 60_000, // 출처: test fixture ttl for NEXUS-MSG-ENVELOPE preservation check.
  dedupeKey: 'dedupe-100',
  body: 'deliver sentence directly to eln worker turn input',
  attachments: [{ path: 'seat-state/OP/report.md', sha256: 'deadbeef01' }],
  ...over,
});

test('OP-owned eln worker tab receives 1 sentence with intact NEXUS-MSG-ENVELOPE and returns 1 consumption receipt over unix socket', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'els-dm-'));
  const socketPath = join(dir, 'worker.sock');
  const authSecret = 'op-worker-secret-42';
  const received: DirectMessageFrame[] = [];
  let clock = 2000;
  const listener = await createDirectMessageListener({
    socketPath,
    pane: 'eln-op-worker',
    ownerSeat: 'OP',
    authSecret,
    now: () => ++clock,
    onConsume: (frame) => { received.push(frame); },
  });
  try {
    const channel = createDirectMessageChannel({
      now: () => ++clock,
      bindings: [createSocketDirectMessageBinding('els-control-door')],
    });
    const target: DirectMessageTargetPane = {
      ws: 'OP',
      pane: 'eln-op-worker',
      paneKind: 'agent',
      ownerSeat: 'OP',
      shellTransitioning: false,
      socketPath,
      authSecret,
    };
    const msg = envelope();
    const res = await channel.deliver({
      principal: { seat: 'OP', verified: true, authMethod: 'token' },
      target,
      binding: 'els-control-door',
      envelope: msg,
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.receipt.consumed).toBe(true);
      expect(res.receipt.envelope).toEqual(msg);
      expect(res.receipt.ownerSeat).toBe('OP');
      expect(res.receipt.principal).toBe('OP');
      expect(res.receipt.pane).toBe('eln-op-worker');
      expect(res.receipt.binding).toBe('els-control-door');
    }
    expect(received.length).toBe(1);
    expect(received[0]!.envelope).toEqual(msg);
  } finally {
    await listener.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('fail-closed refusals: shell transition, foreign ownerSeat, unknown ownerSeat, unauthenticated, sender spoof, secret-shaped body, and raw pty', () => {
  const baseTarget: DirectMessageTargetPane = {
    ws: 'OP',
    pane: 'eln-op-worker',
    paneKind: 'agent',
    ownerSeat: 'OP',
    shellTransitioning: false,
  };
  const op = { seat: 'OP', verified: true as const, authMethod: 'token' as const };
  const msg = envelope();

  // 1. Shell transition in progress → refused fail-closed
  const shellTrans = authorizeDirectMessage({
    principal: op,
    target: { ...baseTarget, shellTransitioning: true },
    binding: 'els-control-door',
    envelope: msg,
  });
  expect(shellTrans.ok).toBe(false);
  if (!shellTrans.ok) expect(shellTrans.code).toBe('shell-transitioning');

  // 1b. Non-agent shell pane → refused fail-closed
  const shellPane = authorizeDirectMessage({
    principal: op,
    target: { ...baseTarget, paneKind: 'shell' },
    binding: 'els-control-door',
    envelope: msg,
  });
  expect(shellPane.ok).toBe(false);
  if (!shellPane.ok) expect(shellPane.code).toBe('shell-transitioning');

  // 2. Foreign ownerSeat ("남의 소유 탭") → refused fail-closed
  const foreign = authorizeDirectMessage({
    principal: { seat: 'HAND-OTHER', verified: true, authMethod: 'token' },
    target: baseTarget,
    binding: 'els-control-door',
    envelope: envelope({ from: 'HAND-OTHER' }),
  });
  expect(foreign.ok).toBe(false);
  if (!foreign.ok) expect(foreign.code).toBe('owner-mismatch');

  // 2b. Unknown ownerSeat → refused fail-closed (never fail-open)
  const unknownOwner = authorizeDirectMessage({
    principal: op,
    target: { ...baseTarget, ownerSeat: undefined },
    binding: 'els-control-door',
    envelope: msg,
  });
  expect(unknownOwner.ok).toBe(false);
  if (!unknownOwner.ok) expect(unknownOwner.code).toBe('owner-unknown');

  // 3. Unauthenticated principal → refused fail-closed
  const unauth = authorizeDirectMessage({
    principal: { seat: 'OP', verified: false },
    target: baseTarget,
    binding: 'els-control-door',
    envelope: msg,
  });
  expect(unauth.ok).toBe(false);
  if (!unauth.ok) expect(unauth.code).toBe('unauthenticated');

  // 4. Envelope sender spoof (envelope.from !== principal.seat) → refused fail-closed
  const spoof = authorizeDirectMessage({
    principal: op,
    target: baseTarget,
    binding: 'els-control-door',
    envelope: envelope({ from: 'CEO' }),
  });
  expect(spoof.ok).toBe(false);
  if (!spoof.ok) expect(spoof.code).toBe('unauthenticated');

  // 5. Raw PTY text injection on agent pane → refused fail-closed
  const pty = authorizeDirectMessage({
    principal: op,
    target: baseTarget,
    binding: 'pty',
    envelope: msg,
  });
  expect(pty.ok).toBe(false);
  if (!pty.ok) expect(pty.code).toBe('pty-text-forbidden');

  // 6. Secret-shaped body → refused fail-closed
  const secret = authorizeDirectMessage({
    principal: op,
    target: baseTarget,
    binding: 'els-control-door',
    envelope: envelope({ body: 'Bearer abcdefgh12345678' }),
  });
  expect(secret.ok).toBe(false);
  if (!secret.ok) expect(secret.code).toBe('secret-shaped-text');
});

test('one NEXUS-MSG-ENVELOPE delivers identical semantics and receipts across els-control-door, msg-store, and acp bindings', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'els-dm-bind-'));
  const socketPath = join(dir, 'worker.sock');
  const authSecret = 'bind-secret-1';
  const consumed: Record<string, MessageEnvelope[]> = { 'els-control-door': [], 'msg-store': [], acp: [] };
  let clock = 9000;
  const listener = await createDirectMessageListener({
    socketPath,
    pane: 'eln-op-worker',
    ownerSeat: 'OP',
    authSecret,
    now: () => ++clock,
    onConsume: (frame) => { consumed['els-control-door']!.push(frame.envelope); },
  });
  try {
    const channel = createDirectMessageChannel({
      now: () => ++clock,
      bindings: [
        createSocketDirectMessageBinding('els-control-door'),
        createConsumerDirectMessageBinding('msg-store', (frame) => { consumed['msg-store']!.push(frame.envelope); }, () => ++clock),
        createConsumerDirectMessageBinding('acp', (frame) => { consumed.acp!.push(frame.envelope); }, () => ++clock),
      ],
    });
    const target: DirectMessageTargetPane = {
      ws: 'OP',
      pane: 'eln-op-worker',
      paneKind: 'agent',
      ownerSeat: 'OP',
      sharedWith: ['HAND-SHARED'],
      shellTransitioning: false,
      socketPath,
      authSecret,
    };
    const msg = envelope({ from: 'HAND-SHARED' });
    for (const binding of ['els-control-door', 'msg-store', 'acp'] as const) {
      const res = await channel.deliver({
        principal: { seat: 'HAND-SHARED', verified: true, authMethod: 'peercred' },
        target,
        binding,
        envelope: msg,
      });
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.receipt.consumed).toBe(true);
        expect(res.receipt.envelope).toEqual(msg);
        expect(res.receipt.binding).toBe(binding);
      }
    }
    expect(consumed['els-control-door']).toEqual([msg]);
    expect(consumed['msg-store']).toEqual([msg]);
    expect(consumed.acp).toEqual([msg]);
  } finally {
    await listener.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
