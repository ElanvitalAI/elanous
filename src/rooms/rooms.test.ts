// ROOMS-LEDGER-P0 · ROOMS-MENTION-ROUTE — expectations are literals (rule 11: never built from the product's constants).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRoomLedger, mentionedAgents, normalizeAgentAddress, type RoomPrincipal } from './room-ledger.js';
import { createRoomRouter, renderTurnPrompt, type RoomResponder } from './room-mention-route.js';
import { createRoomsApi } from './rooms-api.js';
import { parseRoomsPolicy, readRoomsPolicy } from './room-policy.js';

const policy = readRoomsPolicy();
const dir = (): string => mkdtempSync(join(tmpdir(), 'rooms-'));
const alice: RoomPrincipal = { kind: 'human', address: 'human:alice', name: 'Alice', spaces: ['org:acme', 'personal:alice'] };
const bob: RoomPrincipal = { kind: 'human', address: 'human:bob', name: 'Bob', spaces: ['org:acme', 'personal:bob'] };
const mallory: RoomPrincipal = { kind: 'human', address: 'human:mallory', name: 'Mallory', spaces: ['org:globex', 'personal:mallory'] };
const codex: RoomPrincipal = { kind: 'agent', address: 'agent:codex' };
const claude: RoomPrincipal = { kind: 'agent', address: 'agent:claude' };

describe('rooms policy (graphs/policies/rooms.yaml)', () => {
  test('the shipped file parses and names codex and claude as cli agents', () => {
    expect(policy.agents.map((a) => `${a.address}=${a.runtime}`)).toEqual(['agent:codex=cli', 'agent:claude=cli']);
    expect(policy.families.map((f) => f.prefix)).toEqual(['bot:', 'elan:', 'seat:', 'hand:']);
  });
  test('a malformed file throws instead of falling back to numbers in code', () => {
    expect(() => parseRoomsPolicy({ ledger: {}, router: {}, agents: [], families: [] })).toThrow('rooms policy: reactions must be a map');
  });
});

describe('addresses and mentions', () => {
  test('normalize @codex, codex and elan:mover; refuse junk', () => {
    expect(normalizeAgentAddress('@codex')).toBe('agent:codex');
    expect(normalizeAgentAddress('codex')).toBe('agent:codex');
    expect(normalizeAgentAddress('@elan:mover')).toBe('elan:mover');
    expect(normalizeAgentAddress('seat:TC')).toBe('seat:TC');
    expect(normalizeAgentAddress('rm -rf /')).toBeUndefined();
  });
  test('only invited agents are mentions — the roster is a closed set', () => {
    expect(mentionedAgents('hey @codex and @claude, look', ['agent:codex'])).toEqual(['agent:codex']);
    expect(mentionedAgents('mail me at x@codex.com', ['agent:codex'])).toEqual([]);
  });
});

describe('room ledger — access', () => {
  test('two members of one org chat; a member of another org cannot see or read the room', () => {
    const ledger = createRoomLedger({ dir: dir(), policy });
    const created = ledger.createRoom(alice, { space: 'org:acme', title: 'Launch' });
    if (!created.ok) throw new Error(created.message);
    const id = created.value.id;
    expect(ledger.post(alice, id, { body: 'hi bob' }).ok).toBe(true);
    expect(ledger.post(bob, id, { body: 'hi alice' }).ok).toBe(true);
    const page = ledger.read(bob, id);
    expect(page.ok && page.value.messages.map((m) => `${m.from}:${m.body}`)).toEqual(['human:alice:hi bob', 'human:bob:hi alice']);
    expect(ledger.listRooms(mallory)).toEqual([]);
    const denied = ledger.read(mallory, id);
    expect(denied.ok ? 'ok' : `${denied.status} ${denied.error}`).toBe('404 room-not-found');
    expect(ledger.post(mallory, id, { body: 'let me in' }).ok).toBe(false);
    expect(ledger.createRoom(mallory, { space: 'org:acme', title: 'x' }).ok).toBe(false);
  });
  test('an agent sees only rooms it is invited to, and loses them when removed', () => {
    const ledger = createRoomLedger({ dir: dir(), policy });
    const r = ledger.createRoom(alice, { space: 'org:acme', title: 'Ops' });
    if (!r.ok) throw new Error(r.message);
    expect(ledger.read(codex, r.value.id).ok).toBe(false);
    expect(ledger.post(codex, r.value.id, { body: 'sneaking in' }).ok).toBe(false);
    expect(ledger.invite(alice, r.value.id, '@codex').ok).toBe(true);
    expect(ledger.read(codex, r.value.id).ok).toBe(true);
    expect(ledger.read(claude, r.value.id).ok).toBe(false);
    expect(ledger.listRooms(claude)).toEqual([]);
    ledger.removeAgent(alice, r.value.id, 'codex');
    expect(ledger.read(codex, r.value.id).ok).toBe(false);
  });
  test('a personal space is one person only', () => {
    const ledger = createRoomLedger({ dir: dir(), policy });
    const r = ledger.createRoom(alice, { space: 'personal:alice', title: 'Notes' });
    if (!r.ok) throw new Error(r.message);
    expect(ledger.read(bob, r.value.id).ok).toBe(false);
    expect(ledger.createRoom(bob, { space: 'personal:alice', title: 'x' }).ok).toBe(false);
  });
});

describe('room ledger — event log and projection', () => {
  test('a restart rebuilds rooms, members, agents, messages and read cursors from the file', () => {
    const d = dir();
    const first = createRoomLedger({ dir: d, policy });
    const r = first.createRoom(alice, { space: 'org:acme', title: 'Launch' });
    if (!r.ok) throw new Error(r.message);
    first.invite(alice, r.value.id, 'codex');
    first.post(bob, r.value.id, { body: 'one' });
    first.post(alice, r.value.id, { body: 'two' });
    const again = createRoomLedger({ dir: d, policy });
    const room = again.getRoom(bob, r.value.id);
    if (!room.ok) throw new Error(room.message);
    expect(room.value.title).toBe('Launch');
    expect(room.value.members.map((m) => m.address).sort()).toEqual(['human:alice', 'human:bob']);
    expect(room.value.agents).toEqual(['agent:codex']);
    expect(room.value.lastSeq).toBe(3);
    expect(room.value.unread).toBe(1);
    const lines = readFileSync(join(d, 'rooms.events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l).type);
    expect(lines).toEqual(['room.created', 'member.joined', 'agent.invited', 'message.posted', 'member.joined', 'message.posted', 'read.marked', 'message.posted', 'read.marked']);
  });
  test('a torn last line (crash mid-append) is cut back and the next event starts on a fresh line', () => {
    const d = dir();
    const first = createRoomLedger({ dir: d, policy });
    const r = first.createRoom(alice, { space: 'org:acme', title: 'Launch' });
    if (!r.ok) throw new Error(r.message);
    appendFileSync(join(d, 'rooms.events.jsonl'), '{"type":"message.posted","room":"');
    const again = createRoomLedger({ dir: d, policy });
    expect(again.post(alice, r.value.id, { body: 'after the crash' }).ok).toBe(true);
    expect(createRoomLedger({ dir: d, policy }).read(alice, r.value.id).ok).toBe(true);
  });
  test('threads: a reply joins the root thread and a thread read returns only it', () => {
    const ledger = createRoomLedger({ dir: dir(), policy });
    const r = ledger.createRoom(alice, { space: 'org:acme', title: 'T' });
    if (!r.ok) throw new Error(r.message);
    const root = ledger.post(alice, r.value.id, { body: 'root' });
    if (!root.ok) throw new Error(root.message);
    ledger.post(bob, r.value.id, { body: 'main line' });
    const reply = ledger.post(bob, r.value.id, { body: 'in thread', replyTo: root.value.message.id });
    if (!reply.ok) throw new Error(reply.message);
    expect(reply.value.message.thread).toBe(root.value.message.id);
    const page = ledger.read(alice, r.value.id, { thread: root.value.message.id });
    expect(page.ok && page.value.messages.map((m) => m.body)).toEqual(['root', 'in thread']);
  });
});

describe('mention route — invite @codex, it answers in the room as itself', () => {
  test('sim: two members, invite codex, @codex question → codex answer in the same thread; uninvited @claude is not woken', async () => {
    const ledger = createRoomLedger({ dir: dir(), policy });
    const seen: string[] = [];
    const fakeCodex: RoomResponder = async (input) => { seen.push(`${input.agent}|${input.trigger.body}|${input.context.length}`); return 'The build is green.'; };
    const router = createRoomRouter({ ledger, policy, cliResponder: (spec) => (spec.address === 'agent:codex' ? fakeCodex : async () => 'claude should not run') });
    const r = ledger.createRoom(alice, { space: 'org:acme', title: 'Launch' });
    if (!r.ok) throw new Error(r.message);
    ledger.post(bob, r.value.id, { body: 'morning' });
    ledger.invite(alice, r.value.id, 'codex');
    const asked = ledger.post(alice, r.value.id, { body: '@codex is the build green? cc @claude' });
    if (!asked.ok) throw new Error(asked.message);
    expect(asked.value.route).toEqual(['agent:codex']);
    await router.idle();
    expect(seen).toEqual(['agent:codex|@codex is the build green? cc @claude|3']);
    const page = ledger.read(bob, r.value.id);
    if (!page.ok) throw new Error(page.message);
    const last = page.value.messages[page.value.messages.length - 1]!;
    expect([last.from, last.fromKind, last.kind, last.body, last.replyTo, last.thread]).toEqual(['agent:codex', 'agent', 'answer', 'The build is green.', asked.value.message.id, asked.value.message.id]);
    expect(ledger.read(mallory, r.value.id).ok).toBe(false);
    router.dispose();
  });
  test('a failing agent leaves one «did not answer» line in the thread', async () => {
    const ledger = createRoomLedger({ dir: dir(), policy });
    const router = createRoomRouter({ ledger, policy, cliResponder: () => async () => { throw new Error('codex exited 1: not logged in'); } });
    const r = ledger.createRoom(alice, { space: 'org:acme', title: 'x' });
    if (!r.ok) throw new Error(r.message);
    ledger.invite(alice, r.value.id, 'codex');
    ledger.post(alice, r.value.id, { body: 'hello', to: ['agent:codex'] });
    await router.idle();
    const page = ledger.read(alice, r.value.id);
    expect(page.ok && page.value.messages.at(-1)!.body).toBe('agent:codex did not answer: codex exited 1: not logged in');
    router.dispose();
  });
  test('mail runtime: a seat gets a pointer mail and answers later with as', async () => {
    const ledger = createRoomLedger({ dir: dir(), policy });
    const mails: string[] = [];
    const router = createRoomRouter({ ledger, policy, mailResponder: async (input) => { mails.push(`${input.agent}|room:${input.room.id}#${input.trigger.seq}`); return undefined; } });
    const r = ledger.createRoom(alice, { space: 'org:acme', title: 'x' });
    if (!r.ok) throw new Error(r.message);
    ledger.invite(alice, r.value.id, 'seat:TC');
    const asked = ledger.post(alice, r.value.id, { body: '@seat:TC can you check?' });
    if (!asked.ok) throw new Error(asked.message);
    await router.idle();
    expect(mails).toEqual([`seat:TC|room:${r.value.id}#2`]);
    expect(ledger.post({ kind: 'agent', address: 'seat:TC' }, r.value.id, { body: 'checked', replyTo: asked.value.message.id, kind: 'answer' }).ok).toBe(true);
    router.dispose();
  });
  test('two agents answering each other with no person pause the room; a person resumes it', () => {
    const ledger = createRoomLedger({ dir: dir(), policy });
    const r = ledger.createRoom(alice, { space: 'org:acme', title: 'x' });
    if (!r.ok) throw new Error(r.message);
    ledger.invite(alice, r.value.id, 'codex');
    ledger.invite(alice, r.value.id, 'claude');
    let refused = '';
    for (let i = 0; i < 14 && !refused; i++) {
      const res = ledger.post(i % 2 ? claude : codex, r.value.id, { body: `turn ${i}` });
      if (!res.ok) refused = res.error;
    }
    expect(refused).toBe('refused-ping-pong');
    expect(ledger.getRoom(alice, r.value.id).ok && (ledger.getRoom(alice, r.value.id) as { value: { paused?: string } }).value.paused).toBe('ping-pong');
    expect(ledger.post(codex, r.value.id, { body: 'still talking' }).ok).toBe(false);
    expect(ledger.post(alice, r.value.id, { body: 'ok stop' }).ok).toBe(true);
    const after = ledger.getRoom(alice, r.value.id);
    expect(after.ok && after.value.paused).toBeUndefined();
  });
  test('the turn prompt carries the room title and the thread', () => {
    const text = renderTurnPrompt({ agent: 'agent:codex', label: 'Codex', room: { id: 'rm-000000000000', title: 'Launch', space: 'org:acme' },
      trigger: { id: 'm1', seq: 1, at: 0, room: 'rm-000000000000', kind: 'say', from: 'human:alice', fromKind: 'human', fromName: 'Alice', body: '@codex status?' },
      context: [{ id: 'm1', seq: 1, at: 0, room: 'rm-000000000000', kind: 'say', from: 'human:alice', fromKind: 'human', fromName: 'Alice', body: '@codex status?' }] });
    expect(text).toContain('You are Codex (agent:codex), invited into the Elanous room "Launch".');
    expect(text).toContain('[Alice (human:alice)] @codex status?');
  });
});

describe('rooms HTTP API', () => {
  const auth = (who: Extract<RoomPrincipal, { kind: 'human' }> | null, operator = false) => () => (who ? { principal: who, operator } : null);
  const call = async (api: ReturnType<typeof createRoomsApi>, method: string, path: string, body?: unknown) => {
    const res = await api.handle(new Request(`http://local${path}`, { method, ...(body ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}) }));
    return { status: res!.status, body: await res!.json() as Record<string, any> };
  };
  test('create, post, read across two members; other org 404; no session 401; as needs operator', async () => {
    const ledger = createRoomLedger({ dir: dir(), policy });
    const asAlice = createRoomsApi({ ledger, policy, authenticate: auth(alice as Extract<RoomPrincipal, { kind: 'human' }>) });
    const asBob = createRoomsApi({ ledger, policy, authenticate: auth(bob as Extract<RoomPrincipal, { kind: 'human' }>) });
    const asMallory = createRoomsApi({ ledger, policy, authenticate: auth(mallory as Extract<RoomPrincipal, { kind: 'human' }>) });
    const anon = createRoomsApi({ ledger, policy, authenticate: auth(null) });
    const created = await call(asAlice, 'POST', '/v1/rooms', { space: 'org:acme', title: 'Launch' });
    expect(created.status).toBe(200);
    const id = created.body.room.id as string;
    expect((await call(asBob, 'POST', `/v1/rooms/${id}/messages`, { body: 'hello from bob' })).status).toBe(200);
    const page = await call(asAlice, 'GET', `/v1/rooms/${id}/messages?after=0`);
    expect(page.body.messages.map((m: { body: string }) => m.body)).toEqual(['hello from bob']);
    expect((await call(asMallory, 'GET', `/v1/rooms/${id}/messages`)).status).toBe(404);
    expect((await call(asMallory, 'GET', '/v1/rooms')).body.rooms).toEqual([]);
    expect((await call(anon, 'GET', '/v1/rooms')).status).toBe(401);
    expect((await call(asAlice, 'POST', `/v1/rooms/${id}/agents`, { agent: '@codex' })).body.room.agents).toEqual(['agent:codex']);
    expect((await call(asAlice, 'POST', `/v1/rooms/${id}/messages`, { body: 'x', as: 'agent:codex' })).status).toBe(403);
    const operator = createRoomsApi({ ledger, policy, authenticate: auth(alice as Extract<RoomPrincipal, { kind: 'human' }>, true) });
    expect((await call(operator, 'POST', `/v1/rooms/${id}/messages`, { body: 'answer', as: 'agent:codex' })).status).toBe(200);
    expect((await call(operator, 'POST', `/v1/rooms/${id}/messages`, { body: 'answer', as: 'agent:claude' })).status).toBe(404);
    expect((await call(asAlice, 'GET', '/v1/rooms/agents')).body.agents.map((a: { address: string }) => a.address)).toEqual(['agent:codex', 'agent:claude']);
  });
  test('long-poll: waitMs answers the moment the next line lands', async () => {
    const ledger = createRoomLedger({ dir: dir(), policy });
    const api = createRoomsApi({ ledger, policy, authenticate: auth(alice as Extract<RoomPrincipal, { kind: 'human' }>) });
    const created = await call(api, 'POST', '/v1/rooms', { space: 'org:acme', title: 'W' });
    const id = created.body.room.id as string;
    const pending = call(api, 'GET', `/v1/rooms/${id}/messages?after=0&waitMs=5000`);
    setTimeout(() => { ledger.post(bob, id, { body: 'arrived' }); }, 20);
    const page = await pending;
    expect(page.body.messages.map((m: { body: string }) => m.body)).toEqual(['arrived']);
  });
  test('invite stays within policy scope, 3-agent ping-pong stops, and malformed path encoding returns 400', async () => {
    let clock = 1_700_000_000_000;
    const ledger = createRoomLedger({ dir: dir(), policy, now: () => clock });
    const r = ledger.createRoom(alice, { space: 'org:acme', title: 'Ring' });
    if (!r.ok) throw new Error(r.message);
    const rogue = ledger.invite(alice, r.value.id, 'agent:rogue');
    expect(rogue.ok ? 'ok' : [rogue.status, rogue.error]).toEqual([403, 'agent-not-allowed']);
    expect(ledger.invite(alice, r.value.id, 'agent:codex').ok).toBe(true);
    expect(ledger.invite(alice, r.value.id, 'agent:claude').ok).toBe(true);
    expect(ledger.invite(alice, r.value.id, 'seat:TC').ok).toBe(true);
    const ring = [codex, claude, { kind: 'agent', address: 'seat:TC' } as const];
    let refused = '';
    for (let i = 0; i < 14 && !refused; i++) {
      clock += 10_000;
      const res = ledger.post(ring[i % 3]!, r.value.id, { body: `ring ${i}`, kind: 'answer' });
      if (!res.ok) refused = res.error;
    }
    expect(refused).toBe('refused-ping-pong');
    expect(ledger.roomState(r.value.id)?.paused?.reason).toBe('ping-pong');
    const api = createRoomsApi({ ledger, policy, authenticate: auth(alice as Extract<RoomPrincipal, { kind: 'human' }>) });
    expect((await call(api, 'DELETE', `/v1/rooms/${r.value.id}/agents/%E0%A4%A`)).status).toBe(400);
  });
});
