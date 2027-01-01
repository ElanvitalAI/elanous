import { strict as assert } from 'node:assert';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { decideGraphApproval, runGraph } from '../../../graph-runner/runner.js';
import { defaultConditionProbes } from '../../../loops/trigger-conditions.js';
import { ROOM_MESSAGE_TOPIC, TRIGGER_EVENT_LEDGER, triggerEventLedgerPath } from '../../../loops/trigger-events.js';
import { openTriggerRegistry, registerTrigger, tickTriggers, triggerDeclDefaults, type TriggerTickDeps } from '../../../loops/trigger-registry.js';
import type { RoomMessage } from '../../../rooms/room-ledger.js';
import { createRoomNotifyRegistry } from '../../../rooms/room-push.js';
import { createNexusRoomsApi } from '../../../rooms/rooms-nexus.js';
import type { SimWorldScenario } from '../types.js';

const GRAPH_ID = 'room-event-trigger-row';
const AGENT = 'seat:ROOM-SIM';
const BASE = 'http://rooms.invalid';
const ROOM_REQUEST = 'Prepare the review';
const CARD = 'Ready for human review';

async function runRoomTriggerJourney(root: string): Promise<void> {
  const triggerEventLedger = triggerEventLedgerPath(root);
  const roomLedger = join(root, 'rooms');
  const decisions = new DecisionLedger({
    stateDir: root, resolveVersion: () => ({ released: '0.4.15', dev: '0.4.15', codename: null }),
    pointToBus: () => undefined,
  });
  const pending = decisions.raise({
    title: CARD, category: 'other', scqa: { s: 'The review is ready', c: 'The next step needs a human decision', q: 'Approve the review?', a: 'Choose an option in the room' },
    options: [
      { key: 'a', label: 'Approve', consequence: 'Accept the result' },
      { key: 'b', label: 'Reject', consequence: 'Return for revision' },
    ],
    recommendation: { option: 'a', why: 'The review is complete' }, raisedBy: { agent: AGENT },
  });
  const token = 'synthetic-owner';
  const api = createNexusRoomsApi({
    dir: roomLedger, triggerEventLedger,
    isOwner: request => request.headers.get('authorization') === `Bearer ${token}`,
    memberForSession: session => session === 'synthetic-member' ? { id: 'reviewer', name: 'Reviewer' } : null,
    orgsForMember: () => [{ id: 'sim', displayName: 'Simulation', status: 'active' }],
    postMail: () => {},
    decisions,
  });
  const request = async (path: string, body?: unknown) => {
    const response = await api.handle(new Request(new URL(path, BASE), {
      method: body === undefined ? 'GET' : 'POST', headers: { cookie: '__Host-elanous_member_session=synthetic-member' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }));
    assert.equal(response?.status, 200, response && !response.ok ? await response.text() : undefined);
    return response!.json();
  };
  const { room } = await request('/v1/rooms', { space: 'org:sim', title: 'Graph review' });
  const path = `/v1/rooms/${room.id}`;
  await request(`${path}/agents`, { agent: AGENT });
  const { message: parent } = await request(`${path}/messages`, { body: 'Review thread' });
  const { message: ask } = await request(`${path}/messages`, { body: ROOM_REQUEST, replyTo: parent.id, to: [AGENT] });
  const eventRows = () => readFileSync(triggerEventLedger, 'utf8').trimEnd().split('\n');
  const [rootRow, askRow] = eventRows();
  assert.equal(eventRows().length, 2);
  assert.deepEqual(JSON.parse(askRow!), {
    topic: ROOM_MESSAGE_TOPIC, roomId: room.id, messageId: ask.id, threadId: parent.id,
    mentionedAgent: AGENT, mentions: JSON.stringify([AGENT]),
    dedupeKey: `${room.id}/${ask.id}`, id: `${room.id}/${ask.id}`, at: new Date(ask.at).toISOString(),
  });

  const file = join(root, 'room-reply.yaml');
  writeFileSync(file, `
apiVersion: elanous.dev/graph/v2
graph: { id: ${GRAPH_ID}, version: 1.0.0, layer: flow, purpose: Reply in the requesting room thread }
allow: { capabilities: [notify] }
entry: ask
nodes:
  - id: ask
    type: hitl
    with: { approval: 'Send the review card?' }
    hitl:
      options:
        - { key: y, exit: approved }
        - { key: N, exit: rejected, default: true }
  - id: reply
    type: notify
    requires: notify.room@1
    with:
      text: ${CARD}
      refId: ${pending.id}
      actions:
        - { id: approve, label: Approve }
        - { id: reject, label: Reject }
edges:
  - { from: ask, on: outcome, map: { approved: reply, rejected: failed } }
  - { from: reply, on: outcome, map: { done: done, failed: failed } }
terminal: [done, failed]
`);
  const providers = createRoomNotifyRegistry({
    baseUrl: () => BASE, token: () => token,
    fetch: async (url, init) => (await api.handle(new Request(url, init))) ?? new Response(null, { status: 404 }),
  });
  let clock = new Date(ask.at);
  const runs: string[] = [];
  const db = openTriggerRegistry(root);
  try {
    registerTrigger(db, {
      ...triggerDeclDefaults(), graphId: GRAPH_ID, file, owner: 'ROOM-SIM', scope: 'host',
      condition: { predicate: { kind: 'event', ledger: TRIGGER_EVENT_LEDGER, match: { topic: ROOM_MESSAGE_TOPIC, mentionedAgent: AGENT } }, cooldownMin: 0, onMaxWait: 'card' },
      goal: { kind: 'ledger-line', path: join(roomLedger, 'rooms.events.jsonl'), contains: CARD },
    }, { now: clock });
    const deps: TriggerTickDeps = {
      now: () => clock, probes: defaultConditionProbes(), vars: { stateRoot: root, seatState: root },
      runGraph: async (_trigger, input, runId) => {
        runs.push(runId);
        const parked = await runGraph(file, { input: { ...input }, runId, quiet: true, deps: { root, capabilityProviders: providers } });
        assert.equal(parked.status, 'awaiting-approval');
        assert.equal(parked.pending?.message, 'Send the review card? y → approved, N → rejected (default)');
        decideGraphApproval(GRAPH_ID, runId, 'approved', 'person', root);
        const result = await runGraph(file, { resumeRunId: runId, quiet: true, deps: { root, capabilityProviders: providers } });
        assert.equal(result.status, 'done', JSON.stringify(result.nodes.at(-1)));
        return { status: result.status, runId };
      },
      postCard: async () => { throw new Error('unexpected fallback card'); },
      scheduleAction: async () => { throw new Error('unexpected schedule action'); },
    };
    await tickTriggers(db, deps);
    appendFileSync(triggerEventLedger, `${askRow}\n${rootRow}\n`);
    clock = new Date(clock.getTime() + 60_000); // A distinct registry fire window.
    await tickTriggers(db, deps);
    assert.equal(runs.length, 1);
    assert.equal(eventRows().length, 4, 'agent replies must not feed the registry');

    const { messages } = await request(`${path}/messages?thread=${parent.id}`) as { messages: RoomMessage[] };
    assert.equal(messages.length, 3);
    const reply = messages.at(-1)!;
    assert.equal(reply.from, AGENT);
    assert.equal(reply.body, CARD);
    assert.equal(reply.replyTo, ask.id);
    assert.equal(reply.thread, parent.id);
    assert.deepEqual(reply.card, {
      kind: 'approval', options: [{ key: 'approve', label: 'Approve' }, { key: 'reject', label: 'Reject' }], decisionRef: pending.id,
    });
    await request(`${path}/cards/${reply.id}`, { choice: 'approve' });
    assert.equal(decisions.show(pending.id).choice, 'a');
  } finally {
    db.close();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ROOM-EVENT-TRIGGER-ROW',
  title: 'Rooms message and its redelivery produce one graph run and one threaded approval card',
  async run(ctx) {
    try {
      await runRoomTriggerJourney(ctx.universeRoot);
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: String(error) };
    }
  },
}];
