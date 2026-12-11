// ROOMS-SLACK-LIKE — reactions as events (and as agent feedback), edit/delete own line, topic, pins, @here, rev long-poll.
// Expectations are literals (rule 11).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRoomLedger, type RoomPrincipal } from './room-ledger.js';
import { createRoomRouter, renderTurnPrompt, type RoomResponder } from './room-mention-route.js';
import { readRoomsPolicy } from './room-policy.js';
import { createRoomsApi } from './rooms-api.js';
import * as slackChannel from '../slack/slack-channel.js';
import { openTriggerRegistry, registerTrigger, triggerDeclDefaults } from '../loops/trigger-registry.js';
import { listGraphRuns } from '../graph-runner/runner.js';

test('Slack ingress dispatches a declared registered graph once', async () => {
  const { dispatchSlackGraphEvent } = slackChannel;
  expect(typeof dispatchSlackGraphEvent).toBe('function');
  const root = mkdtempSync(join(tmpdir(), 'slack-trigger-'));
  const file = join(root, 'graph.yaml');
  writeFileSync(join(root, 'recipes.yaml'), '{}\n');
  writeFileSync(file, 'graph_id: slack-fixture\nversion: 1\nentry_node: done\nterminal_nodes: [done]\nnodes:\n  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\nedges: []\nloop:\n  trigger:\n    events: [surface.slack.message]\n'); // graph schema: src/graph-runner/graph-events.test.ts
  const db = openTriggerRegistry(root);
  registerTrigger(db, { graphId: 'slack-fixture', file, owner: 'SIM', cron: '* * * * *', goal: { kind: 'ledger-line', path: '{stateRoot}/absent', contains: 'done' }, ...triggerDeclDefaults() });
  db.close();
  const msg = { teamId: 'team', channel: 'channel', user: 'user', text: 'hello', ts: '123.456', isDm: true, conversation: '' };
  await dispatchSlackGraphEvent(msg, root);
  await dispatchSlackGraphEvent(msg, root);
  await dispatchSlackGraphEvent({ ...msg, text: ' ' }, root);
  expect(listGraphRuns(root).runs.filter(run => run.graphId === 'slack-fixture')).toHaveLength(1);
});

test('Slack message becomes a stable graph trigger event', () => {
  const { slackGraphEvent } = slackChannel;
  expect(typeof slackGraphEvent).toBe('function');
  expect(slackGraphEvent({ teamId: 'team', channel: 'channel', user: 'user', text: 'hello', ts: '123.456', isDm: true, conversation: '' }, '2026-12-11T00:00:00.000Z')).toEqual({
    eventId: 'slack:team:channel:123.456',
    dedupeKey: 'slack:team:channel:123.456',
    type: 'surface.slack.message',
    at: '2026-12-11T00:00:00.000Z',
    payload: { teamId: 'team', channel: 'channel', user: 'user', text: 'hello', ts: '123.456', isDm: true, conversation: '' },
  });
});

const policy = readRoomsPolicy();
const alice: RoomPrincipal = { kind: 'human', address: 'human:alice', name: 'Alice', spaces: ['org:acme'] };
const bob: RoomPrincipal = { kind: 'human', address: 'human:bob', name: 'Bob', spaces: ['org:acme'] };
const mallory: RoomPrincipal = { kind: 'human', address: 'human:mallory', name: 'Mallory', spaces: ['org:globex'] };

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'room-slack-'));
  const ledger = createRoomLedger({ dir, policy });
  const r = ledger.createRoom(alice, { space: 'org:acme', title: 'general' });
  if (!r.ok) throw new Error(r.message);
  const first = ledger.post(alice, r.value.id, { body: 'ship it?' });
  if (!first.ok) throw new Error(first.message);
  return { dir, ledger, room: r.value.id, msg: first.value.message.id };
}

describe('reactions', () => {
  test('toggle per person, chips list who reacted, survive a restart; another org cannot react', () => {
    const { dir, ledger, room, msg } = setup();
    expect(ledger.react(bob, room, msg, '👍').ok).toBe(true);
    expect(ledger.react(alice, room, msg, '👍').ok).toBe(true);
    const off = ledger.react(bob, room, msg, '👍');
    expect(off.ok && off.value.added).toBe(false);
    ledger.react(bob, room, msg, '🎉');
    const page = createRoomLedger({ dir, policy }).read(alice, room);
    expect(page.ok && page.value.messages[0]!.reactions).toEqual({ '👍': ['human:alice'], '🎉': ['human:bob'] });
    expect(ledger.react(mallory, room, msg, '👍').ok).toBe(false);
    const bad = ledger.react(bob, room, msg, '🦄');
    expect(bad.ok ? 'ok' : bad.error).toBe('bad-emoji');
  });
  test('a long-poll with rev wakes on a reaction and answers the changed line', async () => {
    const { ledger, room, msg } = setup();
    const api = createRoomsApi({ ledger, policy, authenticate: () => ({ principal: alice as Extract<RoomPrincipal, { kind: 'human' }>, operator: false }) });
    const first = await (await api.handle(new Request(`http://n/v1/rooms/${room}/messages?after=0`)))!.json() as { lastSeq: number; rev: number };
    const pending = api.handle(new Request(`http://n/v1/rooms/${room}/messages?after=${first.lastSeq}&waitMs=5000&rev=${first.rev}`));
    setTimeout(() => { ledger.react(bob, room, msg, '👀'); }, 20);
    const page = await (await pending)!.json() as { messages: unknown[]; changed: { id: string; reactions: Record<string, string[]> }[] };
    expect(page.messages).toEqual([]);
    expect(page.changed.map((m) => [m.id, m.reactions])).toEqual([[msg, { '👀': ['human:bob'] }]]);
  });
});

describe('edit, delete, topic, pins, @here', () => {
  test('only the author edits or deletes; a deleted line keeps its place without words', () => {
    const { ledger, room, msg } = setup();
    expect(ledger.edit(bob, room, msg, 'hijack').ok).toBe(false);
    const edited = ledger.edit(alice, room, msg, 'ship it today?');
    expect(edited.ok && [edited.value.body, typeof edited.value.editedAt]).toEqual(['ship it today?', 'number']);
    expect(ledger.remove(bob, room, msg).ok).toBe(false);
    expect(ledger.remove(alice, room, msg).ok).toBe(true);
    const page = ledger.read(bob, room);
    expect(page.ok && [page.value.messages[0]!.body, page.value.messages[0]!.deleted]).toEqual(['', true]);
    expect(ledger.react(bob, room, msg, '👍').ok).toBe(false);
  });
  test('topic and pins show on the room', () => {
    const { ledger, room, msg } = setup();
    ledger.setTopic(bob, room, 'Launch on Friday');
    ledger.pin(bob, room, msg, true);
    const r = ledger.getRoom(alice, room);
    expect(r.ok && [r.value.topic, r.value.pins]).toEqual(['Launch on Friday', [msg]]);
    ledger.pin(alice, room, msg, false);
    const after = ledger.getRoom(alice, room);
    expect(after.ok && after.value.pins).toBeUndefined();
  });
  test('@here addresses every person in the room but wakes no agent', () => {
    const { ledger, room } = setup();
    ledger.join(bob, room);
    ledger.invite(alice, room, 'codex');
    const posted = ledger.post(alice, room, { body: '@here standup in 5' });
    expect(posted.ok && [posted.value.message.broadcast, posted.value.message.to, posted.value.route]).toEqual(['here', ['human:bob'], []]);
  });
});

describe('reactions as agent feedback', () => {
  test('👍 on an agent answer is recorded only; ❌ starts one new turn with the signal redo', async () => {
    const { ledger, room } = setup();
    const turns: string[] = [];
    let n = 0;
    const codex: RoomResponder = async (input) => { turns.push(`${input.trigger.body}|${input.feedback ?? '-'}`); n += 1; return `answer ${n}`; };
    const router = createRoomRouter({ ledger, policy, cliResponder: () => codex });
    ledger.invite(alice, room, 'codex');
    ledger.post(alice, room, { body: '@codex draft the release note' });
    await router.idle();
    const answer = ledger.roomState(room)!.recent.at(-1)!;
    expect([answer.from, answer.body]).toEqual(['agent:codex', 'answer 1']);
    ledger.react(bob, room, answer.id, '👍');
    await router.idle();
    expect(turns).toEqual(['@codex draft the release note|-']);
    ledger.react(bob, room, answer.id, '❌');
    await router.idle();
    expect(turns).toEqual(['@codex draft the release note|-', '@codex draft the release note|redo']);
    expect(ledger.roomState(room)!.recent.at(-1)!.body).toBe('answer 2');
    router.dispose();
  });
  test('the prompt carries the signal as one line and nothing else', () => {
    const m = { id: 'm1', seq: 1, at: 0, room: 'rm-000000000000', kind: 'say' as const, from: 'human:alice', fromKind: 'human' as const, fromName: 'Alice', body: '@codex hi' };
    const text = renderTurnPrompt({ agent: 'agent:codex', label: 'Codex', room: { id: 'rm-000000000000', title: 'general', space: 'org:acme' }, trigger: m, context: [m], feedback: 'look-again' });
    expect(text.split('\n').at(-1)).toBe('Feedback on your previous answer: look-again.');
  });
});
