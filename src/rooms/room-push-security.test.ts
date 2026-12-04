import { expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRoomLedger, type RoomPrincipal } from './room-ledger.js';
import { readRoomsPolicy } from './room-policy.js';
import { createRoomPush, isSafeRoomPushEndpoint } from './room-push.js';

const alice: RoomPrincipal = { kind: 'human', address: 'human:alice', spaces: ['org:acme'] };
const bob: RoomPrincipal = { kind: 'human', address: 'human:bob', spaces: ['org:acme'] };
const sub = (name: string) => ({ endpoint: `https://fcm.googleapis.com/${name}`, keys: { p256dh: 'key', auth: 'auth' } });
const flush = () => new Promise((resolve) => setTimeout(resolve, 10));

test('only trusted browser push endpoints are accepted', () => {
  for (const endpoint of ['https://fcm.googleapis.com/send/a', 'https://updates.push.services.mozilla.com/a', 'https://web.push.apple.com/a']) {
    expect(isSafeRoomPushEndpoint(endpoint)).toBe(true);
  }
  for (const endpoint of ['https://127.0.0.1/a', 'https://169.254.169.254/a', 'https://fcm.googleapis.com.evil.test/a', 'https://fcm.googleapis.com@evil.test/a', 'https://fcm.googleapis.com:444/a', 'http://fcm.googleapis.com/a']) {
    expect(isSafeRoomPushEndpoint(endpoint)).toBe(false);
  }
});

test('subscription ownership cannot be transferred or deleted by another user', () => {
  const dir = mkdtempSync(join(tmpdir(), 'room-push-security-'));
  const ledger = createRoomLedger({ dir, policy: readRoomsPolicy() });
  const push = createRoomPush({ dir, ledger, principalForOwner: () => null });
  const id = push.subscribe('human:alice', sub('a'));
  expect(id).toBeTruthy();
  expect(push.subscribe('human:bob', sub('a'))).toBeNull();
  push.unsubscribe('human:bob', id!);
  expect(push.subscribe('human:alice', sub('a'))).toBe(id!);
  push.dispose(); ledger.dispose();
});

test('delivery rechecks active account, org access and room membership', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'room-push-security-'));
  const ledger = createRoomLedger({ dir, policy: readRoomsPolicy() });
  const room = ledger.createRoom(alice, { space: 'org:acme', title: 'Room' });
  if (!room.ok) throw new Error(room.message);
  ledger.join(bob, room.value.id);
  let principal: RoomPrincipal | null = bob;
  const delivered: string[] = [];
  const push = createRoomPush({ dir, ledger, principalForOwner: () => principal, send: async (record) => { delivered.push(record.subscription.endpoint); return { ok: true, remove: false }; } });
  push.subscribe('human:bob', sub('b'));
  ledger.post(alice, room.value.id, { body: 'one' }); await flush();
  expect(delivered).toEqual(['https://fcm.googleapis.com/b']);
  principal = null;
  ledger.post(alice, room.value.id, { body: 'two' }); await flush();
  expect(delivered).toHaveLength(1);
  principal = { kind: 'human', address: 'human:bob', spaces: [] };
  ledger.post(alice, room.value.id, { body: 'three' }); await flush();
  expect(delivered).toHaveLength(1);
  principal = bob;
  ledger.leave(bob, room.value.id);
  ledger.post(alice, room.value.id, { body: 'four' }); await flush();
  expect(delivered).toHaveLength(1);
  push.dispose(); ledger.dispose();
});

test('push endpoint allowlist rejects SSRF tricks and permits browser push services', () => {
  const { isSafeRoomPushEndpoint } = require('./room-push.js');
  for (const endpoint of ['https://fcm.googleapis.com/a', 'https://updates.push.services.mozilla.com/a', 'https://web.push.apple.com/a', 'https://abc.push.apple.com/a']) expect(isSafeRoomPushEndpoint(endpoint)).toBe(true);
  for (const endpoint of ['https://127.0.0.1/a', 'https://169.254.169.254/', 'http://fcm.googleapis.com/a', 'https://fcm.googleapis.com.evil.example/a', 'https://fcm.googleapis.com@evil.example/', 'https://fcm.googleapis.com:444/a', 'https://evil.push.apple.com.evil.test/a', 'https://user@fcm.googleapis.com/a']) expect(isSafeRoomPushEndpoint(endpoint)).toBe(false);
});
