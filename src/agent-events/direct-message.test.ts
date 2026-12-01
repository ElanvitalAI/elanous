import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MessageEnvelope } from '../worker/contract.js';
import {
  DIRECT_MESSAGE_PROTOCOL_VERSION,
  createDirectMessageListener,
  directMessageFrameAuth,
  parseDirectMessageFrame,
  parseWorkerMessageEnvelope,
  sendDirectMessageOverSocket,
  verifyDirectMessageFrameAuth,
  type DirectMessageFrame,
} from './direct-message.js';

const sampleEnvelope = (over: Partial<MessageEnvelope> = {}): MessageEnvelope => ({
  id: 'env-1',
  from: 'OP',
  to: 'eln-op-1',
  kind: 'request',
  priority: 'high',
  correlationId: 'corr-1',
  ttlMs: 30_000, // 출처: unit fixture for NEXUS-MSG-ENVELOPE field preservation.
  dedupeKey: 'dk-1',
  body: 'check landing queue status',
  attachments: [{ path: 'artifacts/summary.md', sha256: 'abc123' }],
  ...over,
});

const sampleFrame = (over: Partial<DirectMessageFrame> = {}): DirectMessageFrame => ({
  op: 'direct-message',
  v: DIRECT_MESSAGE_PROTOCOL_VERSION,
  ws: 'OP',
  pane: 'eln-op-1',
  ownerSeat: 'OP',
  seq: 1,
  at: 1000,
  binding: 'els-control-door',
  envelope: sampleEnvelope(),
  ...over,
});

test('parseWorkerMessageEnvelope preserves NEXUS-MSG-ENVELOPE intact and refuses malformed inputs without throwing', () => {
  const env = sampleEnvelope();
  expect(parseWorkerMessageEnvelope(env)).toEqual({ ok: true, envelope: env });
  expect(parseWorkerMessageEnvelope(null).ok).toBe(false);
  expect(parseWorkerMessageEnvelope({ ...env, kind: 'unknown' }).ok).toBe(false);
  expect(parseWorkerMessageEnvelope({ ...env, priority: 'critical' }).ok).toBe(false);
  expect(parseWorkerMessageEnvelope({ ...env, body: '' }).ok).toBe(false);
  expect(parseWorkerMessageEnvelope({ ...env, ttlMs: 0 }).ok).toBe(false);
  const hostile = { get id() { throw new Error('boom'); } };
  expect(parseWorkerMessageEnvelope(hostile)).toEqual({ ok: false, reason: 'envelope could not be read' });
});

test('parseDirectMessageFrame normalizes valid frames, ignores newer versions, and rejects seq 0 or hostile input', () => {
  const frame = sampleFrame();
  expect(parseDirectMessageFrame(frame)).toEqual({ ok: true, frame });
  expect(parseDirectMessageFrame({ ...frame, v: 2 })).toEqual({ ok: false, ignore: true, reason: 'unknown protocol version 2' });
  expect(parseDirectMessageFrame({ ...frame, seq: 0 }).ok).toBe(false);
  expect(parseDirectMessageFrame({ ...frame, binding: 'unknown-wire' }).ok).toBe(false);
  const hostileV = JSON.parse('{"op":"direct-message","v":{"toString":null},"ws":"OP","pane":"p1","ownerSeat":"OP","seq":1,"at":1}');
  expect(parseDirectMessageFrame(hostileV)).toEqual({ ok: false, ignore: true, reason: 'unknown protocol version unprintable' });
});

test('per-frame HMAC verification rejects absent or tampered signatures', () => {
  const frame = sampleFrame();
  const secret = 'tab-secret-op-1';
  const auth = directMessageFrameAuth(frame, secret);
  expect(verifyDirectMessageFrameAuth(frame, { ...frame, auth }, secret)).toBe(true);
  expect(verifyDirectMessageFrameAuth(frame, frame, secret)).toBe(false);
  expect(verifyDirectMessageFrameAuth(frame, { ...frame, auth }, 'wrong-secret')).toBe(false);
  expect(verifyDirectMessageFrameAuth({ ...frame, ownerSeat: 'OTHER' }, { ...frame, auth }, secret)).toBe(false);
});

test('unix socket listener enforces authSecret, ownerSeat, shell-transition guard, and returns consumption receipt', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dm-proto-'));
  const socketPath = join(dir, 'dm.sock');
  const secret = 'per-tab-secret-1';
  const consumed: DirectMessageFrame[] = [];
  let transitioning = false;
  let tick = 5000;
  const listener = await createDirectMessageListener({
    socketPath,
    pane: 'eln-op-1',
    ownerSeat: 'OP',
    authSecret: secret,
    isShellTransitioning: () => transitioning,
    now: () => ++tick,
    onConsume: (frame) => { consumed.push(frame); },
  });
  try {
    const valid = await sendDirectMessageOverSocket(socketPath, sampleFrame(), { authSecret: secret });
    expect(valid).toEqual({
      ok: true,
      receipt: {
        receiptId: 'dm-rcpt:eln-op-1:1:env-1',
        envelopeId: 'env-1',
        pane: 'eln-op-1',
        ownerSeat: 'OP',
        principal: 'OP',
        binding: 'els-control-door',
        consumed: true,
        consumedAt: 5001,
        envelope: sampleEnvelope(),
      },
    });
    expect(consumed.length).toBe(1);

    const unsigned = await sendDirectMessageOverSocket(socketPath, sampleFrame({ seq: 2 }));
    expect(unsigned.ok).toBe(false);
    if (!unsigned.ok) expect(unsigned.code).toBe('unauthenticated');

    const foreign = await sendDirectMessageOverSocket(socketPath, sampleFrame({ seq: 3, ownerSeat: 'HAND-OTHER' }), { authSecret: secret });
    expect(foreign.ok).toBe(false);
    if (!foreign.ok) expect(foreign.code).toBe('owner-mismatch');

    const pty = await sendDirectMessageOverSocket(socketPath, sampleFrame({ seq: 4, binding: 'pty' }), { authSecret: secret });
    expect(pty.ok).toBe(false);
    if (!pty.ok) expect(pty.code).toBe('pty-text-forbidden');

    transitioning = true;
    const midShell = await sendDirectMessageOverSocket(socketPath, sampleFrame({ seq: 5 }), { authSecret: secret });
    expect(midShell.ok).toBe(false);
    if (!midShell.ok) expect(midShell.code).toBe('shell-transitioning');

    expect(consumed.length).toBe(1);
  } finally {
    await listener.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('unix socket listener fails closed when authSecret is absent', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dm-noauth-'));
  const socketPath = join(dir, 'dm.sock');
  let called = 0;
  const listener = await createDirectMessageListener({
    socketPath,
    pane: 'eln-op-1',
    ownerSeat: 'OP',
    onConsume: () => { called += 1; },
  });
  try {
    const res = await sendDirectMessageOverSocket(socketPath, sampleFrame(), { authSecret: 'any' });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe('unauthenticated');
    expect(called).toBe(0);
  } finally {
    await listener.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
