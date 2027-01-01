import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dispatchGraphContract } from '../graph-runner/capabilities.js';
import { createRoomNotifyRegistry, createRoomPush, ROOM_NOTIFY_CONTRACT } from './room-push.js';
import type { RoomLedger, RoomPrincipal, RoomSpace } from './room-ledger.js';

const principal = (id: string, spaces: RoomSpace[]): RoomPrincipal => ({ kind: 'human', address: `human:${id}`, name: id, spaces });
const subscription = (id: string) => ({ endpoint: `https://fcm.googleapis.com/${id}`, keys: { p256dh: 'key', auth: 'auth' } });
const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

function setup() {
  let listener: ((message: any, room: any) => void) | undefined;
  const ledger = { onMessage: (fn: typeof listener) => { listener = fn; return { dispose() { listener = undefined; } }; } } as unknown as RoomLedger;
  const members: Record<string, RoomPrincipal | null> = {
    'human:alice': principal('alice', ['org:acme']),
    'human:bob': principal('bob', ['org:acme']),
    'human:mallory': principal('mallory', ['org:other']),
  };
  const deliveries: { endpoint: string; payload: unknown }[] = [];
  const dir = mkdtempSync(join(tmpdir(), 'room-push-test-'));
  const push = createRoomPush({ dir, ledger, principalForOwner: (id) => members[id] ?? null,
    send: async (r, payload) => { deliveries.push({ endpoint: r.subscription.endpoint, payload }); return { ok: true, remove: false }; },
  });
  const emit = (from: string, dm?: string[]) => listener?.({ from, body: 'private message' }, { id: 'rm-123456789abc', space: 'org:acme', agents: new Set(), members: new Set(['human:alice', 'human:bob', 'human:mallory']), ...(dm ? { dm } : {}) });
  return { push, members, deliveries, emit };
}

describe('room push isolation', () => {
  test('only currently authorized recipients receive generic notifications; sender and outsiders do not', async () => {
    const { push, deliveries, emit, members } = setup();
    for (const name of ['alice', 'bob', 'mallory']) expect(push.subscribe(`human:${name}`, subscription(name))).toBeTruthy();
    emit('human:alice'); await tick();
    expect(deliveries.map((d) => d.endpoint)).toEqual(['https://fcm.googleapis.com/bob']);
    expect(JSON.stringify(deliveries)).not.toContain('private message');
    deliveries.length = 0;
    members['human:bob'] = principal('bob', []); // access was revoked after subscription
    emit('human:alice'); await tick();
    expect(deliveries).toEqual([]);
    members['human:bob'] = { kind: 'agent', address: 'human:bob' };
    emit('human:alice'); await tick();
    expect(deliveries).toEqual([]);
    push.dispose();
  });

  test('DM membership, account isolation, ownership and endpoint uniqueness are enforced', async () => {
    const { push, deliveries, emit, members } = setup();
    const aliceId = push.subscribe('human:alice', subscription('alice'))!;
    expect(push.subscribe('human:bob', subscription('alice'))).toBeNull();
    push.subscribe('human:bob', subscription('bob'));
    members['human:mallory'] = principal('mallory', ['org:acme']);
    push.subscribe('human:mallory', subscription('mallory'));
    push.unsubscribe('human:mallory', aliceId);
    emit('human:bob', ['human:alice', 'human:bob']); await tick();
    expect(deliveries.map((d) => d.endpoint)).toEqual(['https://fcm.googleapis.com/alice']);
    expect(push.subscribe('human:alice', { endpoint: 'http://bad', keys: { p256dh: 'x', auth: 'x' } })).toBeNull();
    push.dispose();
  });
});

test('room notify posts a result as the resolved agent and fails closed on rejected delivery', async () => {
  const posts: unknown[] = [];
  let status = 200;
  const registry = createRoomNotifyRegistry({
    baseUrl: () => 'http://rooms.invalid',
    token: () => 'synthetic-owner',
    fetch: async (_url, request) => {
      posts.push(JSON.parse(String(request.body)));
      return new Response(null, { status });
    },
  });
  const input = {
    reason: 'condition: surface.room.message {"roomId":"rm-123456789abc","messageId":"rmsg-1-abcdef","agent":"seat:TC"}',
  };
  const node = { graphId: 'test', runId: 'test', nodeId: 'reply', input, graphInput: input,
    nodeInput: { text: 'Review complete' }, outputs: {} };
  expect((await dispatchGraphContract(ROOM_NOTIFY_CONTRACT, node, registry)).ok).toBe(true);
  expect(posts).toEqual([{ body: 'Review complete', replyTo: 'rmsg-1-abcdef', as: 'seat:TC' }]);

  // The same step of the same run answers from its receipt (#45500): nothing is posted twice.
  status = 403;
  expect((await dispatchGraphContract(ROOM_NOTIFY_CONTRACT, node, registry)).ok).toBe(true);
  expect(posts).toHaveLength(1);
  // A new run is a new delivery: a refused one is a failure, and it leaves no receipt behind.
  const next = { ...node, runId: 'test-2' };
  expect((await dispatchGraphContract(ROOM_NOTIFY_CONTRACT, next, registry)).ok).toBe(false);
  expect((await dispatchGraphContract(ROOM_NOTIFY_CONTRACT, next, registry)).ok).toBe(false);
  expect(posts).toHaveLength(3);
  expect((await dispatchGraphContract(ROOM_NOTIFY_CONTRACT, { ...node, input: {}, graphInput: {} }, registry)).ok).toBe(false);
  expect(posts).toHaveLength(3);
});

test('the same question for another room is delivered there, not answered from the first room’s receipt', async () => {
  const urls: string[] = [];
  let status = 200;
  const registry = createRoomNotifyRegistry({
    baseUrl: () => 'http://rooms.invalid',
    token: () => 'synthetic-owner',
    fetch: async (url) => { urls.push(url); return new Response(null, { status }); },
  });
  const ask = (roomId: string) => {
    const input = { reason: `condition: surface.room.message {"roomId":"${roomId}","messageId":"rmsg-1-abcdef","agent":"seat:TC"}` };
    // A decision card carries refId, so its key holds no run id.
    return dispatchGraphContract(ROOM_NOTIFY_CONTRACT, { graphId: 'test', runId: 'test', nodeId: 'reply', input, graphInput: input,
      nodeInput: { text: 'Go on?', refId: 'd1', actions: [{ id: 'yes', label: 'Yes' }] }, outputs: {} }, registry);
  };
  expect((await ask('rm-123456789abc')).ok).toBe(true);
  expect((await ask('rm-123456789abc')).ok).toBe(true);
  expect(urls).toHaveLength(1);
  status = 403;
  expect((await ask('rm-abcdefabcdef')).ok).toBe(false);
  expect(urls).toHaveLength(2);
});
