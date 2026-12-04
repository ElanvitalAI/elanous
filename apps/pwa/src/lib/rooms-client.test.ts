import { describe, expect, test } from 'bun:test';
import { applyMention, cardsToRefresh, dmPeer, hasEnterpriseSpace, keepNamed, mentionCandidates, mentionName, mentionQuery, roomsApi, roomsErrorText, senderLabel } from './rooms-client';
import { dayLabel, firstUnreadSeq, groupRoomMessages, lastOwnMessage, mergeChanged, quickSwitch, reactionChips, threadReplyCounts, trackVisibleRoomReads } from './rooms-view';

// ROOMS-PWA-VIEW — expectations are literals (rule 11).
const catalog = { agents: [{ address: 'agent:codex', label: 'Codex', runtime: 'cli' }, { address: 'agent:claude', label: 'Claude', runtime: 'cli' }], families: ['elan:', 'seat:', 'hand:'] };
const room = { agents: ['agent:codex'], members: [{ address: 'human:alice', name: 'Alice' }, { address: 'human:bob', name: 'Bob' }] };

describe('rooms composer', () => {
  test('the @-token at the caret', () => {
    expect(mentionQuery('hi @co', 6)).toEqual({ start: 3, query: 'co' });
    expect(mentionQuery('@', 1)).toEqual({ start: 0, query: '' });
    expect(mentionQuery('mail x@codex', 12)).toBeUndefined();
    expect(mentionQuery('hi there', 8)).toBeUndefined();
  });
  test('candidates: invited agents and members first, then agents to invite; never me', () => {
    expect(mentionCandidates('', room, catalog, 'human:alice').map((c) => `${c.address}:${c.invited}`)).toEqual(['agent:codex:true', 'human:bob:true', '@here:true', '@channel:true', 'agent:claude:false']);
    expect(mentionCandidates('cl', room, catalog, 'human:alice').map((c) => c.address)).toEqual(['agent:claude']);
  });
  test('picking a candidate writes @name and adds the structured address; deleting the name drops it', () => {
    const picked = applyMention('ask @co', 7, { address: 'agent:codex', label: 'Codex', kind: 'agent', invited: true }, []);
    expect(picked).toEqual({ text: 'ask @codex ', caret: 11, to: ['agent:codex'] });
    expect(keepNamed('ask @codex now', ['agent:codex'], new Map())).toEqual(['agent:codex']);
    expect(keepNamed('ask now', ['agent:codex'], new Map())).toEqual([]);
    expect(mentionName('human:bob', 'Bob Lee')).toBe('BobLee');
  });
  test('sender labels and errors', () => {
    expect(senderLabel({ from: 'agent:codex', fromKind: 'agent' }, catalog)).toBe('Codex');
    expect(senderLabel({ from: 'human:bob', fromKind: 'human', fromName: 'Bob' }, catalog)).toBe('Bob');
    expect(senderLabel({ from: 'server', fromKind: 'server' }, catalog)).toBe('Elanous');
    expect(roomsErrorText(new Error('404 {"error":"room-not-found","message":"no room rm-1 you can see"}'))).toBe('no room rm-1 you can see');
    expect(hasEnterpriseSpace([{ id: 'personal:a' }, { id: 'org:acme' }])).toBe(true);
    expect(hasEnterpriseSpace([{ id: 'personal:a' }])).toBe(false);
  });
  test('the API calls the daemon paths', async () => {
    const calls: string[] = [];
    const c = { fetchJson: async (path: string, init?: RequestInit) => { calls.push(`${init?.method ?? 'GET'} ${path} ${init?.body ?? ''}`.trim()); return {} as never; } };
    await roomsApi.messages(c, 'rm-000000000001', 4, 25000);
    await roomsApi.post(c, 'rm-000000000001', 'hi @codex', ['agent:codex']);
    await roomsApi.invite(c, 'rm-000000000001', 'claude');
    expect(calls).toEqual([
      'GET /v1/rooms/rm-000000000001/messages?after=4&waitMs=25000',
      'POST /v1/rooms/rm-000000000001/messages {"body":"hi @codex","to":["agent:codex"]}',
      'POST /v1/rooms/rm-000000000001/agents {"agent":"claude"}',
    ]);
  });
});

describe('decision cards', () => {
  test('an answer line points at its card; only cards with no known answer are read back', () => {
    const card = { id: 'c1', seq: 4, at: 0, kind: 'say' as const, from: 'seat:TC', fromKind: 'agent' as const, body: 'Deploy?', card: { kind: 'approval' as const, options: [{ key: 'approve', label: 'Approve' }, { key: 'reject', label: 'Reject' }] } };
    const line = { id: 's1', seq: 5, at: 1, kind: 'system' as const, from: 'server', fromKind: 'server' as const, body: 'Bob chose «Approve»', replyTo: 'c1', thread: 'c1' };
    expect(cardsToRefresh([line], [card], {}).map((m) => m.id)).toEqual(['c1']);
    expect(cardsToRefresh([line], [card], { c1: { choice: 'approve' } })).toEqual([]);
    expect(cardsToRefresh([{ ...line, replyTo: 'other' }], [card], {})).toEqual([]);
  });
});

describe('room read visibility', () => {
  test('background messages stay unread until visible; room cleanup removes the listener', () => {
    class Visibility extends EventTarget {
      visibilityState: DocumentVisibilityState = 'hidden';
    }
    const visibility = new Visibility();
    const marked: number[] = [];
    const reads = trackVisibleRoomReads(visibility as Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>, (seq) => marked.push(seq));
    reads.observe(2);
    reads.observe(5);
    expect(marked).toEqual([]);
    visibility.visibilityState = 'visible';
    visibility.dispatchEvent(new Event('visibilitychange'));
    expect(marked).toEqual([5]);
    reads.observe(6);
    expect(marked).toEqual([5, 6]);
    visibility.visibilityState = 'hidden';
    reads.observe(7);
    reads.dispose();
    visibility.visibilityState = 'visible';
    visibility.dispatchEvent(new Event('visibilitychange'));
    expect(marked).toEqual([5, 6]);
  });
});

describe('rooms timeline', () => {
  const m = (id: string, from: string, at: number, extra: Record<string, unknown> = {}) => ({
    id, seq: 0, at, kind: 'say' as const, from,
    fromKind: (from === 'server' ? 'server' : from.startsWith('agent:') ? 'agent' : 'human') as 'human' | 'agent' | 'server', body: id, ...extra,
  });
  test('one author within five minutes is one group; a server line stands alone', () => {
    const groups = groupRoomMessages([m('a', 'human:alice', 0), m('b', 'human:alice', 60_000), m('c', 'server', 61_000), m('d', 'human:alice', 62_000), m('e', 'human:alice', 362_001), m('f', 'agent:codex', 362_002)]);
    expect(groups.map((g) => g.messages.map((x) => x.id).join(''))).toEqual(['ab', 'c', 'd', 'e', 'f']);
  });
  test('reply counts per thread root', () => {
    expect([...threadReplyCounts([m('r', 'human:alice', 0), m('x', 'agent:codex', 1, { thread: 'r' }), m('y', 'human:bob', 2, { thread: 'r' })])]).toEqual([['r', 2]]);
  });
});

describe('Slack-like view helpers', () => {
  test('day labels, the New divider and changed lines', () => {
    const now = new Date(2026, 11, 4, 0, 30).getTime();
    expect(dayLabel(new Date(2026, 11, 4, 0, 5).getTime(), now)).toBe('Today');
    expect(dayLabel(new Date(2026, 11, 3, 23, 5).getTime(), now)).toBe('Yesterday');
    expect(dayLabel(new Date(2026, 11, 1, 9, 0).getTime(), now)).toBe('Tuesday, December 1');
    expect(firstUnreadSeq(15, 3)).toBe(13);
    expect(firstUnreadSeq(15, 0)).toBeUndefined();
    expect(mergeChanged([{ id: 'a', body: 'x' }, { id: 'b', body: 'y' }], [{ id: 'b', body: 'y2' }, { id: 'zz', body: 'new' }])).toEqual([{ id: 'a', body: 'x' }, { id: 'b', body: 'y2' }]);
  });
  test('reaction chips, quick switcher, last own line', () => {
    const names: Record<string, string> = { 'human:alice': 'Alice', 'human:bob': 'Bob' };
    expect(reactionChips({ '👍': ['human:alice', 'human:bob'], '🎉': [] }, 'human:bob', (a) => names[a] ?? a)).toEqual([{ emoji: '👍', count: 2, mine: true, who: 'Alice, Bob' }]);
    const rooms = [{ title: 'general', lastAt: 3 }, { title: 'launch-plan', lastAt: 1, unread: 2 }, { title: 'design', lastAt: 2 }];
    expect(quickSwitch(rooms, '').map((r) => r.title)).toEqual(['launch-plan', 'general', 'design']);
    expect(quickSwitch(rooms, 'GEN').map((r) => r.title)).toEqual(['general']);
    const lines = [{ from: 'human:me', body: 'a' }, { from: 'human:me', body: 'b', deleted: true as const }, { from: 'agent:codex', body: 'c' }];
    expect(lastOwnMessage(lines, 'human:me')?.body).toBe('a');
  });
});

describe('direct messages', () => {
  test('the other side of a DM', () => {
    expect(dmPeer({ dm: ['agent:codex', 'human:me'] }, 'human:me')).toBe('agent:codex');
    expect(dmPeer({}, 'human:me')).toBeUndefined();
  });
  test('openDm posts to /v1/rooms/dms', async () => {
    const calls: string[] = [];
    await roomsApi.openDm({ fetchJson: async (path: string, init?: RequestInit) => { calls.push(`${init?.method} ${path} ${init?.body}`); return {} as never; } }, 'human:bob');
    expect(calls).toEqual(['POST /v1/rooms/dms {"with":"human:bob"}']);
  });
});
