import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRoomLedger } from './room-ledger.js';
import { createRoomRouter } from './room-mention-route.js';
import { personaRoomResponder } from './room-persona-responder.js';
import { readRoomsPolicy } from './room-policy.js';
import type { PersonaProfile } from '../persona/types.js';

test('three bots receive one rent line and the last is asked for one consolidated answer', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'room-bot-together-'));
  const policy = readRoomsPolicy();
  const ledger = createRoomLedger({ dir, policy });
  const alice = { kind: 'human' as const, address: 'human:alice' as const, spaces: ['org:acme' as const] };
  const prompts: string[] = [];
  const profile = (id: string): PersonaProfile => ({ personaId: id, displayName: id, brand: 'auto', bot: { memory: false, connections: [], automations: [], callableBy: 'room' } });
  const router = createRoomRouter({ ledger, policy, personaResponder: personaRoomResponder({ load: async id => profile(id), complete: async (_system, prompt) => { prompts.push(prompt); return ['Check the deposit.', 'Check the notice period.', 'Check the deposit, notice period, and repairs.'][prompts.length - 1]!; } }) });
  try {
    const room = ledger.createRoom(alice, { space: 'org:acme', title: 'Rent' });
    if (!room.ok) throw Error(room.message);
    for (const bot of ['bot:alpha', 'bot:beta', 'bot:gamma']) expect(ledger.invite(alice, room.value.id, bot).ok).toBe(true);
    expect(ledger.post(alice, room.value.id, { body: '@bot:alpha @bot:beta @bot:gamma Review this rent contract.' }).ok).toBe(true);
    await router.idle();
    expect(prompts).toHaveLength(3);
    expect(prompts[2]).toContain('Check the deposit.');
    expect(prompts[2]).toContain('Check the notice period.');
    expect(prompts[2]).toContain('one consolidated answer');
    expect(prompts[2]).not.toContain('State one decision and what would change it.');
    const page = ledger.read(alice, room.value.id);
    if (!page.ok) throw Error(page.message);
    expect(page.value.messages.filter(m => m.fromKind === 'agent').map(m => m.body)).toEqual(['Check the deposit.', 'Check the notice period.', 'Check the deposit, notice period, and repairs.']);
  } finally { router.dispose(); rmSync(dir, { recursive: true, force: true }); }
});

test('a two-bot debate asks for a decision and what would change it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'room-debate-decision-'));
  const policy = readRoomsPolicy();
  const ledger = createRoomLedger({ dir, policy });
  const person = { kind: 'human' as const, address: 'human:alice' as const, spaces: ['org:acme' as const] };
  const prompts: string[] = [];
  const profile = (id: string): PersonaProfile => ({ personaId: id, displayName: id, brand: 'auto', bot: { memory: false, connections: [], automations: [], callableBy: 'room' } });
  const router = createRoomRouter({ ledger, policy, personaResponder: personaRoomResponder({ load: async id => profile(id), complete: async (_system, prompt) => { prompts.push(prompt); return ['We should rent.', 'Repairs are costly.', 'The cost is manageable.', 'Decide to rent; change this if repairs cost more.'][prompts.length - 1]!; } }) });
  try {
    const room = ledger.createRoom(person, { space: 'org:acme', title: 'Rent' });
    if (!room.ok) throw Error(room.message);
    for (const bot of ['bot:alpha', 'bot:beta']) expect(ledger.invite(person, room.value.id, bot).ok).toBe(true);
    expect(ledger.post(person, room.value.id, { body: '@bot:alpha @bot:beta 토론해 줘' }).ok).toBe(true);
    await router.idle();
    expect(prompts).toHaveLength(4);
    expect(prompts[1]).toContain('We should rent.');
    expect(prompts[2]).toContain('Repairs are costly.');
    expect(prompts[3]).toContain('State one decision and what would change it.');
  } finally { router.dispose(); ledger.dispose(); rmSync(dir, { recursive: true, force: true }); }
});

test('two bots debate in alternating turns before one decision', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'room-debate-turns-'));
  const policy = readRoomsPolicy();
  const ledger = createRoomLedger({ dir, policy });
  const person = { kind: 'human' as const, address: 'human:alice' as const, spaces: ['org:acme' as const] };
  const calls: string[] = [];
  const contexts: string[][] = [];
  const router = createRoomRouter({ ledger, policy, personaResponder: async input => {
    calls.push(input.agent);
    contexts.push(input.context.filter(m => m.fromKind === 'agent').map(m => m.body));
    return ['Rent is cheap.', 'Repairs are costly.', 'The repairs are manageable.', 'Rent it; reconsider if repairs exceed $500.'][calls.length - 1]!;
  } });
  try {
    const room = ledger.createRoom(person, { space: 'org:acme', title: 'Rent' });
    if (!room.ok) throw Error(room.message);
    for (const bot of ['bot:alpha', 'bot:beta']) expect(ledger.invite(person, room.value.id, bot).ok).toBe(true);
    expect(ledger.post(person, room.value.id, { body: '@bot:alpha @bot:beta 토론해 줘' }).ok).toBe(true);
    await router.idle();
    expect(calls).toEqual(['bot:alpha', 'bot:beta', 'bot:alpha', 'bot:beta']);
    expect(contexts[2]).toContain('Repairs are costly.');
    expect(contexts[3]).toContain('The repairs are manageable.');
    const page = ledger.read(person, room.value.id);
    if (!page.ok) throw Error(page.message);
    expect(page.value.messages.filter(m => m.fromKind === 'agent').map(m => m.body)).toEqual(['Rent is cheap.', 'Repairs are costly.', 'The repairs are manageable.', 'Rent it; reconsider if repairs exceed $500.']);
  } finally { router.dispose(); ledger.dispose(); rmSync(dir, { recursive: true, force: true }); }
});

test('stop preserves completed debate turns and does not start queued turns', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'room-debate-stop-'));
  const policy = readRoomsPolicy();
  const ledger = createRoomLedger({ dir, policy });
  const person = { kind: 'human' as const, address: 'human:alice' as const, spaces: ['org:acme' as const] };
  const calls: string[] = [];
  let started!: () => void;
  const secondStarted = new Promise<void>(resolve => { started = resolve; });
  const router = createRoomRouter({ ledger, policy, personaResponder: async input => {
    calls.push(input.agent);
    if (calls.length === 1) return 'First turn.';
    started();
    return new Promise<string>(() => {});
  } });
  try {
    const room = ledger.createRoom(person, { space: 'org:acme', title: 'Rent' });
    if (!room.ok) throw Error(room.message);
    for (const bot of ['bot:alpha', 'bot:beta']) expect(ledger.invite(person, room.value.id, bot).ok).toBe(true);
    const posted = ledger.post(person, room.value.id, { body: '@bot:alpha @bot:beta 토론해 줘' });
    if (!posted.ok) throw Error(posted.message);
    await secondStarted;
    expect(router.stop(room.value.id, posted.value.message.id)).toBe(3);
    expect(router.stop(room.value.id, posted.value.message.id)).toBe(0);
    await router.idle();
    const page = ledger.read(person, room.value.id);
    if (!page.ok) throw Error(page.message);
    expect(calls).toEqual(['bot:alpha', 'bot:beta']);
    expect(page.value.messages.filter(m => m.fromKind === 'agent').map(m => m.body)).toEqual(['First turn.']);
  } finally { router.dispose(); ledger.dispose(); rmSync(dir, { recursive: true, force: true }); }
});

test('a four-bot debate is refused without starting any bot', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'room-debate-limit-'));
  const policy = readRoomsPolicy();
  const ledger = createRoomLedger({ dir, policy });
  const person = { kind: 'human' as const, address: 'human:alice' as const, spaces: ['org:acme' as const] };
  let calls = 0;
  const router = createRoomRouter({ ledger, policy, personaResponder: async () => { calls++; return 'answer'; } });
  try {
    const room = ledger.createRoom(person, { space: 'org:acme', title: 'Price' });
    if (!room.ok) throw Error(room.message);
    for (const bot of ['bot:alpha', 'bot:beta', 'bot:gamma', 'bot:delta']) expect(ledger.invite(person, room.value.id, bot).ok).toBe(true);
    expect(ledger.post(person, room.value.id, { body: '@bot:alpha @bot:beta @bot:gamma @bot:delta 찬반으로 토론해 줘' }).ok).toBe(true);
    await router.idle();
    expect(calls).toBe(0);
    const page = ledger.read(person, room.value.id);
    if (!page.ok) throw Error(page.message);
    expect(page.value.messages.some(m => m.body === 'A debate can include at most three bots.')).toBe(true);
  } finally { router.dispose(); rmSync(dir, { recursive: true, force: true }); }
});

test('human mentions alone start bot turns; replies and reactions do not', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'room-bot-route-'));
  const policy = readRoomsPolicy();
  const ledger = createRoomLedger({ dir, policy });
  const alice = { kind: 'human' as const, address: 'human:alice' as const, spaces: ['org:acme' as const] };
  const calls: string[] = [];
  const profile = (id: string): PersonaProfile => ({ personaId: id, displayName: id, brand: 'auto', bot: { memory: false, connections: [], automations: [], callableBy: 'room' } });
  const router = createRoomRouter({ ledger, policy, personaResponder: personaRoomResponder({ load: async id => profile(id), complete: async (_s, prompt) => { calls.push(prompt); return '@bot:beta @codex'; } }), cliResponder: () => async () => { throw new Error('bot reply woke agent'); } });
  try {
    const room = ledger.createRoom(alice, { space: 'org:acme', title: 'Team' });
    if (!room.ok) throw Error(room.message);
    for (const bot of ['bot:alpha', 'bot:beta', 'bot:gamma', 'codex']) expect(ledger.invite(alice, room.value.id, bot).ok).toBe(true);
    expect(ledger.post(alice, room.value.id, { body: 'hello all' }).ok).toBe(true);
    expect(ledger.post(alice, room.value.id, { body: '@bot:alpha hi' }).ok).toBe(true);
    await router.idle();
    let page = ledger.read(alice, room.value.id);
    if (!page.ok) throw Error(page.message);
    const answers = page.value.messages.filter(m => m.fromKind === 'agent');
    expect(answers.map(m => [m.from, m.body])).toEqual([['bot:alpha', '@bot:beta @codex']]);
    expect(calls).toHaveLength(1);
    expect(ledger.react(alice, room.value.id, answers[0]!.id, '❌').ok).toBe(true);
    await router.idle();
    expect(calls).toHaveLength(1);
    expect(ledger.post({ kind: 'agent', address: 'agent:codex' }, room.value.id, { body: '@bot:gamma hi' }).ok).toBe(true);
    await router.idle();
    expect(calls).toHaveLength(1);
    expect(ledger.post(alice, room.value.id, { body: 'please', to: ['bot:gamma'] }).ok).toBe(true);
    await router.idle();
    expect(calls).toHaveLength(2);
    page = ledger.read(alice, room.value.id);
    if (!page.ok) throw Error(page.message);
    expect(page.value.messages.filter(m => m.fromKind === 'agent').map(m => m.from)).toEqual(['bot:alpha', 'agent:codex', 'bot:gamma']);
  } finally { router.dispose(); rmSync(dir, { recursive: true, force: true }); }
});

test('two three-bot lines keep their contributions separate', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'room-bot-repeat-'));
  const policy = readRoomsPolicy();
  const ledger = createRoomLedger({ dir, policy });
  const alice = { kind: 'human' as const, address: 'human:alice' as const, spaces: ['org:acme' as const] };
  const router = createRoomRouter({ ledger, policy, personaResponder: async input => [...(input.consolidate ? input.context.filter(m => m.replyTo === input.trigger.id && m.fromKind === 'agent').map(m => m.body) : []), `${input.agent}:${input.trigger.body}`].join(' / ') });
  try {
    const room = ledger.createRoom(alice, { space: 'org:acme', title: 'Team' });
    if (!room.ok) throw Error(room.message);
    for (const bot of ['bot:alpha', 'bot:beta', 'bot:gamma']) expect(ledger.invite(alice, room.value.id, bot).ok).toBe(true);
    expect(ledger.post(alice, room.value.id, { body: '@bot:alpha @bot:beta @bot:gamma first' }).ok).toBe(true);
    expect(ledger.post(alice, room.value.id, { body: '@bot:alpha @bot:beta @bot:gamma second' }).ok).toBe(true);
    await router.idle();
    const page = ledger.read(alice, room.value.id);
    if (!page.ok) throw Error(page.message);
    const answers = page.value.messages.filter(m => m.fromKind === 'agent');
    expect(answers).toHaveLength(6);
    const combined = answers.filter(m => m.from === 'bot:gamma').map(m => m.body.split(' / '));
    expect(combined.map(parts => parts.length)).toEqual([3, 3]);
    expect(combined[0]!.every(part => part.endsWith('first')) && combined[1]!.every(part => part.endsWith('second'))).toBe(true);
  } finally { router.dispose(); rmSync(dir, { recursive: true, force: true }); }
});

test('a failed bot is named to the last one and takes nobody\'s answer with it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'room-bot-fail-'));
  const policy = readRoomsPolicy();
  const ledger = createRoomLedger({ dir, policy });
  const alice = { kind: 'human' as const, address: 'human:alice' as const, spaces: ['org:acme' as const] };
  const calls: string[] = [], told: unknown[] = [];
  const router = createRoomRouter({ ledger, policy, personaResponder: async input => {
    calls.push(input.agent); told.push([input.consolidate, input.missing]);
    if (input.agent === 'bot:beta') throw new Error('brain unavailable');
    return 'a view';
  } });
  try {
    const room = ledger.createRoom(alice, { space: 'org:acme', title: 'Team' });
    if (!room.ok) throw Error(room.message);
    for (const bot of ['bot:alpha', 'bot:beta', 'bot:gamma']) expect(ledger.invite(alice, room.value.id, bot).ok).toBe(true);
    expect(ledger.post(alice, room.value.id, { body: '@bot:alpha @bot:beta @bot:gamma compare' }).ok).toBe(true);
    await router.idle();
    const page = ledger.read(alice, room.value.id);
    if (!page.ok) throw Error(page.message);
    expect(calls).toEqual(['bot:alpha', 'bot:beta', 'bot:gamma']);
    expect(page.value.messages.filter(m => m.fromKind === 'agent').map(m => m.from)).toEqual(['bot:alpha', 'bot:gamma']);
    expect(told).toEqual([[undefined, undefined], [undefined, undefined], [true, ['bot:beta']]]);
    expect(page.value.messages.some(m => m.body === 'bot:beta did not answer: brain unavailable')).toBe(true);
    expect(page.value.messages.filter(m => m.body.includes('did not answer'))).toHaveLength(1);
  } finally { router.dispose(); rmSync(dir, { recursive: true, force: true }); }
});
