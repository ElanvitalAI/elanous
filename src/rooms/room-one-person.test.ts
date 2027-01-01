import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PersonaProfile } from '../persona/types.js';
import { createRoomLedger } from './room-ledger.js';
import { createRoomRouter } from './room-mention-route.js';
import { personaRoomResponder } from './room-persona-responder.js';
import { readRoomsPolicy } from './room-policy.js';
import { roomOfConversation, takeSchedule, withoutScheduleBlock } from './room-schedule.js';
import { inMainTalk, serverLine } from './room-talk.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const owner = { kind: 'human' as const, address: 'human:owner' as const, name: 'Owner', spaces: ['personal:owner' as const, 'org:acme' as const] };
const profile = (id: string, bot: object = {}): PersonaProfile => ({ personaId: id, displayName: `Name ${id}`, brand: 'auto', systemPrompt: `soul of ${id}`, bot: { memory: true, connections: [], automations: [], callableBy: 'me', ...bot } } as PersonaProfile);

function room(space: string, complete: (system: string, prompt: string) => Promise<string>, bot: object = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'room-one-')); dirs.push(dir);
  const policy = readRoomsPolicy();
  const ledger = createRoomLedger({ dir, policy });
  const router = createRoomRouter({ ledger, policy, personaResponder: personaRoomResponder({ load: async (id) => profile(id, bot), complete, recall: async (id, roomId) => [{ text: `note of ${id}`, source: `room:${roomId}` }] }) });
  const made = ledger.createRoom(owner, { space, title: 'T' });
  if (!made.ok) throw Error(made.message);
  const id = made.value.id;
  for (const a of ['bot:a', 'bot:b', 'bot:c']) ledger.invite(owner, id, a);
  const lines = () => { const page = ledger.read(owner, id); if (!page.ok) throw Error(page.message); return page.value.messages; };
  return { ledger, router, id, lines };
}

test('in the owner\'s own room the invitation is enough; a company room still needs a bot that is open to rooms', async () => {
  for (const [space, answers] of [['personal:owner', 1], ['org:acme', 0]] as const) {
    const r = room(space, async () => 'yes');
    r.ledger.post(owner, r.id, { body: 'hello', to: ['bot:a'] });
    await r.router.idle();
    expect(r.lines().filter((m) => m.kind === 'answer')).toHaveLength(answers);
    if (!answers) expect(serverLine(r.lines().at(-1)!.body)).toEqual({ kind: 'failed', agent: 'bot:a', why: 'bot is not available in rooms' });
    r.router.dispose();
  }
});

test('a bot that is turned off does not answer, in the own room too', async () => {
  const r = room('personal:owner', async () => 'yes', { enabled: false });
  r.ledger.post(owner, r.id, { body: 'hello', to: ['bot:a'] });
  await r.router.idle();
  expect(r.lines().at(-1)!.body).toBe('bot:a did not answer: bot is turned off');
  r.router.dispose();
});

test('bots named in one line answer one after the other, each reads the ones before it, and the live view follows them', async () => {
  const asked: { system: string; prompt: string; live: string[] }[] = [];
  let r!: ReturnType<typeof room>;
  r = room('personal:owner', async (system, prompt) => { asked.push({ system, prompt, live: r.router.live(r.id).map((t) => t.state) }); return `answer ${asked.length}`; });
  r.ledger.post(owner, r.id, { body: 'work', to: ['bot:c', 'bot:a', 'bot:b'] });
  expect(r.router.live(r.id).map((t) => t.agent)).toEqual(['bot:c', 'bot:a', 'bot:b']);
  await r.router.idle();
  expect(asked.map((a) => a.system.split('\n')[0])).toEqual(['soul of c', 'soul of a', 'soul of b']);
  expect(asked.map((a) => a.live)).toEqual([['working', 'waiting', 'waiting'], ['done', 'working', 'waiting'], ['done', 'done', 'working']]);
  expect(asked[0]!.prompt).not.toContain('answer 1');
  expect(asked[2]!.prompt).toContain('[Name c (another bot)] answer 1');
  expect(asked[2]!.prompt).toContain('[Name a (another bot)] answer 2');
  expect(asked[1]!.system).toContain('note of a');
  expect(r.router.live(r.id)).toEqual([]);
  expect(r.lines().filter((m) => m.kind === 'answer').every(inMainTalk)).toBe(true);
  r.router.dispose();
});

test('stop ends the working bot and the waiting ones, and writes one line', async () => {
  let started = 0;
  const r = room('personal:owner', () => { started++; return new Promise(() => {}); });
  // Whoever reads the room at any moment of it sees a live turn or the line, never neither.
  const gaps: number[] = [];
  const watch = r.ledger.nudge;
  (r.ledger as { nudge: (id: string) => void }).nudge = (id) => { gaps.push(r.router.live(r.id).length + r.lines().filter((m) => serverLine(m.body)?.kind === 'stopped').length); watch(id); };
  const posted = r.ledger.post(owner, r.id, { body: 'work', to: ['bot:a', 'bot:b'] });
  await Bun.sleep(5);
  expect(posted.ok && r.router.stop(r.id, posted.value.message.id)).toBe(2);
  await r.router.idle(); await Bun.sleep(5);
  expect(started).toBe(1);
  expect(gaps.length).toBeGreaterThan(0);
  expect(Math.min(...gaps)).toBeGreaterThan(0);
  expect(r.lines().slice(-1).map((m) => serverLine(m.body))).toEqual([{ kind: 'stopped', agents: ['bot:a', 'bot:b'] }]);
  expect(r.router.live(r.id)).toEqual([]);
  r.router.dispose();
});

test('in a one-person room the same words may be said twice; a company room keeps the rule', () => {
  const r = room('personal:owner', async () => 'ok');
  expect([1, 2].map(() => r.ledger.post(owner, r.id, { body: 'go on' }).ok)).toEqual([true, true]);
  const o = room('org:acme', async () => 'ok');
  expect([1, 2].map(() => o.ledger.post(owner, o.id, { body: 'go on' }).ok)).toEqual([true, false]);
  r.router.dispose(); o.router.dispose();
});

test('the server\'s lines are read back; other text stays as it is', () => {
  expect(serverLine('Owner invited bot:a')).toEqual({ kind: 'invited', who: 'Owner', agent: 'bot:a' });
  expect(serverLine('Owner set the topic: open in May')).toEqual({ kind: 'topic', who: 'Owner', topic: 'open in May' });
  expect(serverLine('Owner chose «Yes» (d-1)')).toEqual({ kind: 'chose', who: 'Owner', choice: 'Yes' });
  expect(serverLine('hello there')).toBeUndefined();
});

const BLOCK = '```elanous-schedule\n{"title":"월요일 점검","text":"준비가 어디까지 됐는지 물어본다","rule":"0 9 * * 1"}\n```';

test('a sentence about a repeated time becomes a proposal on the answer; its block is never shown, and a company room gets none', async () => {
  const seen: string[] = [];
  for (const space of ['personal:owner', 'org:acme']) {
    const systems: string[] = [];
    const r = room(space, async (system) => { systems.push(system); return `누르면 켜져요.\n${BLOCK}`; }, { callableBy: 'room' });
    r.ledger.post(owner, r.id, { body: '매주 월요일 9시에 물어봐 줘', to: ['bot:a'] });
    await r.router.idle();
    const said = r.lines().find((m) => m.kind === 'answer')!;
    seen.push(`${space} ${said.schedule?.rule} ${said.schedule?.conversation === `room:${r.id}:bot:a`} ${systems[0]!.includes('elanous-schedule')}`);
    if (space === 'personal:owner') expect(said.body).toBe('누르면 켜져요.');
    r.router.dispose();
  }
  expect(seen).toEqual(['personal:owner 0 9 * * 1 true true', 'org:acme undefined false false']);
});

test('a time the clock cannot keep is said, and nothing is proposed; the words while they grow hide the block', () => {
  expect(takeSchedule(`해 볼게요.\n${BLOCK.replace('* * 1', '* * 1-5')}`, 'room:r:bot:a')).toMatchObject({ body: '해 볼게요.', refused: expect.any(String) });
  expect(takeSchedule('```elanous-schedule\nnot json\n```', 'room:r:bot:a').schedule).toBeUndefined();
  expect(withoutScheduleBlock('준비했어요.\n```elanous-sch')).toBe('준비했어요.');
  expect(withoutScheduleBlock('```csv\na,b')).toBe('```csv\na,b');
  expect(roomOfConversation('room:rm-1:bot:dana')).toEqual({ room: 'rm-1', agent: 'bot:dana' });
  expect(roomOfConversation('chat-1')).toBeUndefined();
  const ids = ['room:a:bot:x', 'room:b:bot:x'].map((c) => takeSchedule(BLOCK, c).schedule!.id);
  expect(ids[0]).not.toBe(ids[1]);
});

test('a due Automation opens with one line, its bot answers in the talk, wakes nobody, and says how it ended', async () => {
  const prompts: string[] = [];
  let fail = false;
  const r = room('personal:owner', async (system, prompt) => { prompts.push(prompt); if (fail) throw new Error('no brain'); return `@bot:b 어디까지 됐나요?${BLOCK}`.replace(BLOCK, ''); });
  expect(await r.router.scheduled(r.id, 'bot:a', '자동 실행: 월요일 점검\n\n준비를 물어본다')).toBe('end_turn');
  const lines = r.lines().slice(-2);
  expect(serverLine(lines[0]!.body)).toEqual({ kind: 'automation', agent: 'bot:a', title: '자동 실행: 월요일 점검', text: '자동 실행: 월요일 점검\n\n준비를 물어본다' });
  expect([lines[1]!.from, inMainTalk(lines[1]!), prompts.length]).toEqual(['bot:a', true, 1]);
  expect(prompts[0]).toContain('It is time for work the person set to repeat');
  // Many weeks with no person in between: two bots with their own Automations never pause the room.
  for (let i = 0; i < 14; i++) expect(await r.router.scheduled(r.id, i % 2 ? 'bot:a' : 'bot:b', '자동 실행: 점검\n\n묻기')).toBe('end_turn');
  fail = true;
  expect(await r.router.scheduled(r.id, 'bot:a', '자동 실행: 점검\n\n묻기')).toBe('error');
  await expect(r.router.scheduled(r.id, 'bot:gone', 'x')).rejects.toThrow('not in this room');
  const over = new AbortController(); over.abort();
  expect(await r.router.scheduled(r.id, 'bot:a', 'x', over.signal)).toBe('cancelled');
  r.router.dispose();
});

test('one bot asked again answers alone, though the words name others', async () => {
  const asked: string[] = [];
  const r = room('personal:owner', async (system) => { asked.push(system.split('\n')[0]!); return `answer ${asked.length}`; });
  r.ledger.post(owner, r.id, { body: '@bot:a and @bot:b compare', to: ['bot:b'], only: true });
  await r.router.idle();
  expect(asked).toEqual(['soul of b']);
  r.ledger.post(owner, r.id, { body: '@bot:a and @bot:b compare', to: ['bot:b'] });
  await r.router.idle();
  expect(asked).toHaveLength(3);
  r.router.dispose();
});

test('Stop while the second of three bots works: the finished answer of the first stays in the room', async () => {
  let asked = 0;
  const r = room('personal:owner', () => (++asked === 1 ? Promise.resolve('first is done') : new Promise(() => {})));
  const posted = r.ledger.post(owner, r.id, { body: 'work', to: ['bot:a', 'bot:b', 'bot:c'] });
  while (asked < 2) await Bun.sleep(2);
  expect(posted.ok && r.router.stop(r.id, posted.value.message.id)).toBe(2);
  await r.router.idle(); await Bun.sleep(5);
  expect(r.lines().filter((m) => m.kind === 'answer').map((m) => [m.from, m.body])).toEqual([['bot:a', 'first is done']]);
  r.router.dispose();
});

test('the repeated work one of three bots proposes stays with that bot, and its block is not shown', async () => {
  const r = room('personal:owner', async (system, prompt) => {
    if (prompt.includes('one consolidated answer')) return 'A proposes a check, B prefers caution, C wants a trial. They differ on timing.';
    if (system.startsWith('soul of a')) return `Ready to be set.\n${BLOCK}`;
    return system.startsWith('soul of b') ? 'Prefer caution.' : 'Try it first.';
  });
  r.ledger.post(owner, r.id, { body: 'Every Monday at 9, compare ideas', to: ['bot:a', 'bot:b', 'bot:c'] });
  await r.router.idle();
  const answers = r.lines().filter(m => m.kind === 'answer');
  expect(answers).toHaveLength(3);
  expect(answers[2]!.body).toBe('A proposes a check, B prefers caution, C wants a trial. They differ on timing.');
  expect(answers.slice(1).some(m => m.schedule)).toBe(false);
  expect(answers[0]!.schedule).toMatchObject({ rule: '0 9 * * 1', conversation: `room:${r.id}:bot:a` });
  expect(JSON.stringify(answers)).not.toContain('elanous-schedule');
  r.router.dispose();
});
