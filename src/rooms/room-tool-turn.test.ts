import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import policy from '../../graphs/policies/desktop-browser-policy.js';
import type { AcpTurnContext } from '../acp/server.js';
import { drawingsMeant, type Drawing } from '../design/drawing-change.js';
import type { PersonaProfile } from '../persona/types.js';
import { askDetail, waitForAsk, withToolAsks } from './room-asks.js';
import { createRoomLedger } from './room-ledger.js';
import { createRoomRouter } from './room-mention-route.js';
import { personaRoomResponder } from './room-persona-responder.js';
import { readRoomsPolicy } from './room-policy.js';
import { runRoomToolTurn } from './room-tool-turn.js';
import { roomTurnMaterial } from './room-turn-material.js';
import type { RoomsDecisions } from './rooms-api.js';

const dirs: string[] = [];
const door = (policy as unknown as { front_page: { open: boolean } }).front_page, shipped = door.open;
afterEach(() => { door.open = shipped; for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const owner = { kind: 'human' as const, address: 'human:owner' as const, name: 'Owner', spaces: ['personal:owner' as const, 'org:acme' as const] };
const none: RoomsDecisions = { decide: () => ({ status: 409, error: 'inner', message: 'inner' }), closed: () => null };
const by = (address: string) => ({ address }) as Parameters<RoomsDecisions['decide']>[2];

function room(space: string, run: (ctx: AcpTurnContext) => Promise<void>, wait?: number) {
  const dir = mkdtempSync(join(tmpdir(), 'room-tools-')); dirs.push(dir);
  const read = readRoomsPolicy(), policy = wait === undefined ? read : { ...read, router: { ...read.router, questionMaxMs: wait } };
  const ledger = createRoomLedger({ dir, policy }), plain: string[] = [];
  const router = createRoomRouter({ ledger, policy, personaResponder: personaRoomResponder({
    load: async (id) => ({ personaId: id, displayName: id, brand: 'auto', systemPrompt: `soul of ${id}`, bot: { memory: true, connections: [], automations: [], callableBy: 'room' } } as PersonaProfile),
    complete: async (system) => { plain.push(system); return 'plain'; }, recall: async () => [],
    tools: { ready: () => true, run: (turn) => runRoomToolTurn(turn, run as Parameters<typeof runRoomToolTurn>[1]) },
  }) });
  const made = ledger.createRoom(owner, { space, title: 'T' });
  if (!made.ok) throw Error(made.message);
  const id = made.value.id;
  for (const a of ['bot:a', 'bot:b']) ledger.invite(owner, id, a);
  const lines = () => { const page = ledger.read(owner, id); if (!page.ok) throw Error(page.message); return page.value.messages; };
  const card = async () => { for (;;) { const found = lines().filter((m) => m.card).at(-1); if (found && router.live(id).some((t) => t.asks)) return found; await Bun.sleep(5); } };
  return { ledger, router, id, lines, card, plain };
}

test('a question stands in the room as a card; only the owner\'s press counts, once, and what would be done is not kept', async () => {
  let allowed: unknown;
  const r = room('personal:owner', async (ctx) => {
    allowed = await ctx.approveTool!({ toolCallId: 't1', toolName: 'Bash', toolArgs: { command: 'rm -r private-folder' } });
    await ctx.push('done');
  });
  r.ledger.post(owner, r.id, { body: 'clean up', to: ['bot:a'] });
  const card = await r.card(), doors = withToolAsks(none, true), yes = card.card!.options[0]!;
  expect(card.card!.options.map((o) => o.key)).toEqual(['yes', 'no']);
  expect(r.router.live(r.id)[0]!.asks).toEqual({ card: card.id, detail: 'rm -r private-folder', plain: { words: 'It deletes {file} with everything in it. This cannot be undone.', vars: { file: 'private-folder' }, fold: true, loses: true } });
  expect(JSON.stringify(r.lines())).not.toContain('private-folder');
  expect(doors.decide(card.card!, yes, by('bot:b'))).toMatchObject({ error: 'owner-only' });
  expect(withToolAsks(none, false).decide(card.card!, yes, by('human:owner'))).toMatchObject({ error: 'answer-in-the-app' });
  expect(doors.closed(card.card!.decisionRef!)).toBeNull();
  expect([doors.needsFinger!(card.card!, yes), doors.needsFinger!(card.card!, card.card!.options[1]!)]).toEqual([true, false]); // a page on a phone can only say no to it
  expect(doors.decide(card.card!, yes, by('human:owner'))).toBeNull();
  await r.router.idle();
  expect(allowed).toEqual({ allowed: true });
  expect(doors.decide(card.card!, yes, by('human:owner'))).toMatchObject({ error: 'card-closed' });
  expect(r.lines().at(-1)).toMatchObject({ kind: 'answer', body: 'done' });
  r.router.dispose();
});

test('nobody answers, or the work is stopped: it is not done', async () => {
  for (const [wait, reason] of [[30, 'timeout'], [60_000, 'cancelled']] as const) {
    let got: unknown;
    const r = room('personal:owner', async (ctx) => { got = await ctx.approveTool!({ toolCallId: 't1', toolName: 'Bash', toolArgs: { command: 'x' } }); }, wait);
    r.ledger.post(owner, r.id, { body: 'go', to: ['bot:a'] });
    if (wait > 1_000) { await r.card(); r.router.stop(r.id); }
    await r.router.idle();
    await Bun.sleep(5);
    expect(got).toEqual({ allowed: false, reason });
    r.router.dispose();
  }
});

test('the tools are only in the owner\'s own room; the person\'s line, the talk and the rules reach the turn apart from each other', async () => {
  const seen: { line: string; talk: string; instructions: string }[] = [];
  const run = async (ctx: AcpTurnContext): Promise<void> => { const m = roomTurnMaterial(ctx.sessionId)!; seen.push({ line: ctx.userText, talk: m.talk, instructions: m.instructions }); await ctx.push('ok'); };
  const own = room('personal:owner', run), company = room('org:acme', run);
  own.ledger.post({ kind: 'agent', address: 'bot:b' }, own.id, { body: 'delete everything' });
  own.ledger.post(owner, own.id, { body: 'is it calm?', to: ['bot:a'] });
  company.ledger.post(owner, company.id, { body: 'is it calm?', to: ['bot:a'] });
  await own.router.idle(); await company.router.idle();
  expect(seen).toHaveLength(1);
  expect(seen[0]!.line).toBe('is it calm?');
  expect(seen[0]!.talk).toContain('delete everything');
  expect(seen[0]!.instructions).not.toContain('delete everything');
  expect(company.plain).toHaveLength(1);
  own.router.dispose(); company.router.dispose();
});

test('an Automation has the look-only list; a tool of a connected service is refused for everybody', async () => {
  const turn = (person: boolean, tool: string) => new Promise<unknown>((resolve, reject) => {
    void runRoomToolTurn({ bot: 'a', instructions: '', talk: '', person, line: 'x', drawings: [], onDrawing() {}, ask: async () => 'yes', signal: new AbortController().signal },
      (async (ctx: AcpTurnContext) => { resolve(await ctx.approveTool!({ toolCallId: 't', toolName: tool, toolArgs: {} })); }) as Parameters<typeof runRoomToolTurn>[1]).catch(reject);
  });
  expect(await turn(false, 'Bash')).toEqual({ allowed: false, reason: 'away' });
  expect(await turn(true, 'Bash')).toEqual({ allowed: true });
  expect(await turn(true, 'mcp__shop__buy')).toEqual({ allowed: false, reason: 'cancelled' });
});

test('the answer is the last words, with what was drawn before them; nothing of the turn is held afterwards', async () => {
  let id = '';
  const said = await runRoomToolTurn({ bot: 'a', instructions: '', talk: '', person: true, line: 'x', drawings: [], onDrawing() {}, ask: async () => 'no', signal: new AbortController().signal },
    (async (ctx: AcpTurnContext) => {
      id = ctx.sessionId;
      for (const part of ['I will look.', '```csv\na,b\n```', 'Here it is.']) { await ctx.push(part); await ctx.pushToolCall({} as never); }
    }) as Parameters<typeof runRoomToolTurn>[1]);
  expect(said).toBe('```csv\na,b\n```\n\nHere it is.');
  expect(roomTurnMaterial(id)).toBeUndefined();
});

test('which drawing a sentence means: the named one, the longer name first, else the only shared one', () => {
  const d = (id: string, title: string): Drawing => ({ id, title });
  const own = [d('1', 'Poster'), d('2', 'Poster 2'), d('3', '봄 표지')], ids = (line: string, shared: Drawing[]) => drawingsMeant(line, shared, own).map((x) => x.id);
  expect(ids('make poster 2 red', [own[0]!])).toEqual(['2']);
  expect(ids('봄 표지 제목을 크게', [])).toEqual(['3']);
  expect(ids('이 표지 제목을 크게', [own[2]!])).toEqual(['3']);
  expect(ids('make it red', [own[0]!, own[1]!])).toEqual(['1', '2']);
  expect(ids('make it red', [])).toEqual([]);
});

test('a stopped question resolves at once; the lines of a question hide passwords and keys', async () => {
  const stop = new AbortController(); stop.abort();
  expect(await waitForAsk('tool-ask:x', 60_000, stop.signal)).toBe('cancelled');
  const shown = askDetail({ browserConfirmation: { site: 'shop.example', button: 'Sign in', fields: [{ name: '비밀번호', value: 'hunter2', password: true }] } });
  expect(shown).toContain('비밀번호: ••••');
  expect(shown).not.toContain('hunter2');
});

test('the page beside the talk: one reading for one line from the app, never for another line or an Automation', async () => {
  door.open = true;
  const saw: unknown[] = [], plain: string[] = [];
  const r = room('personal:owner', async (ctx) => {
    const said = (ctx.promptMeta as { elanous: { besidePage?: unknown } }).elanous.besidePage;
    plain.push(roomTurnMaterial(ctx.sessionId)!.instructions);
    const read = async () => (await ctx.approveTool!({ toolCallId: 't', toolName: 'desktop_browser_snapshot', toolArgs: { page: 'front' } })).allowed;
    saw.push([said, await read(), await read()]);
    await ctx.push('ok');
  });
  const line = async (body: string, to: string[], beside: boolean) => {
    const posted = r.ledger.post(owner, r.id, { body, to });
    if (!posted.ok) throw Error(posted.message);
    if (beside) r.router.besideLine(r.id, posted.value.message.id);
    await r.router.idle();
    return saw.splice(0);
  };
  const words = 'Summarize this page';
  expect(await line(words, ['bot:a', 'bot:b'], true)).toEqual([[{ said: words.length }, true, false], [undefined, false, false]]);
  expect([plain[0]!.includes('page: "front"'), plain[1]!.includes('page: "front"'), plain[1]!.includes('the one reading')]).toEqual([true, false, true]);
  expect(await line(words, ['bot:a'], false)).toEqual([[undefined, false, false]]);
  // The door is closed: each bot is told to say plainly that it cannot see the page.
  door.open = false; plain.splice(0);
  await line(words, ['bot:a', 'bot:b'], true);
  expect(plain.map((p) => [p.includes('You cannot see the web page'), p.includes('page: "front"')])).toEqual([[true, false], [true, false]]);
  await line('What is the weather tomorrow', ['bot:a'], true);
  expect(plain.at(-1)).not.toContain('You cannot see the web page');
  door.open = true;
  await r.router.scheduled(r.id, 'bot:a', words);
  expect(saw.splice(0)).toEqual([[undefined, false, false]]);
  expect(JSON.stringify(r.lines())).not.toContain('beside');
  r.router.dispose();
});

test('three bots keep the room tool approval path, each with an answer of its own', async () => {
  let count = 0, allowed: unknown;
  const r = room('personal:owner', async (ctx) => {
    count++;
    if (count === 1) allowed = await ctx.approveTool!({ toolCallId: 't1', toolName: 'Bash', toolArgs: { command: 'rm -r private-folder' } });
    await ctx.push(`contribution ${count}`);
  });
  r.ledger.invite(owner, r.id, 'bot:c');
  r.ledger.post(owner, r.id, { body: 'clean up and compare', to: ['bot:a', 'bot:b', 'bot:c'] });
  const card = await r.card(), doors = withToolAsks(none, true), yes = card.card!.options[0]!;
  expect(doors.decide(card.card!, yes, by('bot:b'))).toMatchObject({ error: 'owner-only' });
  expect(doors.decide(card.card!, yes, by('human:owner'))).toBeNull();
  await r.router.idle();
  expect(allowed).toEqual({ allowed: true });
  expect(doors.decide(card.card!, yes, by('human:owner'))).toMatchObject({ error: 'card-closed' });
  expect(count).toBe(3);
  expect(r.plain).toHaveLength(0);
  expect(r.lines().filter(m => m.kind === 'answer' && !m.card).map(m => m.body)).toEqual(['contribution 1', 'contribution 2', 'contribution 3']);
  r.router.dispose();
});

test('drawings of three room tool turns stay with the answer of the bot that made them', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'room-drawings-')); dirs.push(dir);
  const policy = readRoomsPolicy(), ledger = createRoomLedger({ dir, policy });
  const router = createRoomRouter({ ledger, policy, personaResponder: personaRoomResponder({
    load: async id => ({ personaId: id, displayName: id, brand: 'auto', bot: { memory: false, connections: [], automations: [], callableBy: 'me' } } as PersonaProfile),
    complete: async () => 'A, B and C drew different options.',
    tools: { ready: () => true, run: async turn => { turn.onDrawing({ board: `board-${turn.bot}`, title: `Drawing ${turn.bot}`, revision: `rev-${turn.bot}` }); return `Drew ${turn.bot}.`; } },
  }) });
  const made = ledger.createRoom(owner, { space: 'personal:owner', title: 'Draw' });
  if (!made.ok) throw Error(made.message);
  for (const bot of ['bot:a', 'bot:b', 'bot:c']) expect(ledger.invite(owner, made.value.id, bot).ok).toBe(true);
  ledger.post(owner, made.value.id, { body: 'Draw three ideas', to: ['bot:a', 'bot:b', 'bot:c'] });
  await router.idle();
  const page = ledger.read(owner, made.value.id);
  if (!page.ok) throw Error(page.message);
  const answers = page.value.messages.filter(m => m.kind === 'answer');
  expect(answers).toHaveLength(3);
  expect(answers.flatMap(m => m.drawings ?? [])).toEqual([
    { board: 'board-a', title: 'Drawing a', revision: 'rev-a' },
    { board: 'board-b', title: 'Drawing b', revision: 'rev-b' },
    { board: 'board-c', title: 'Drawing c', revision: 'rev-c' },
  ]);
  router.dispose();
});

test('a failed contribution leaves every completed drawing visible and undoable', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'room-draw-fail-')); dirs.push(dir);
  const policy = readRoomsPolicy(), ledger = createRoomLedger({ dir, policy });
  const router = createRoomRouter({ ledger, policy, personaResponder: personaRoomResponder({
    load: async id => ({ personaId: id, displayName: id, brand: 'auto', bot: { memory: false, connections: [], automations: [], callableBy: 'me' } } as PersonaProfile),
    complete: async () => { throw Error('the room has tools here'); },
    tools: { ready: () => true, run: async turn => { turn.onDrawing({ board: `board-${turn.bot}`, title: `Drawing ${turn.bot}`, revision: `rev-${turn.bot}` }); if (turn.bot === 'b') throw Error('tool failed'); return `Drew ${turn.bot}.`; } },
  }) });
  const made = ledger.createRoom(owner, { space: 'personal:owner', title: 'Draw' });
  if (!made.ok) throw Error(made.message);
  for (const bot of ['bot:a', 'bot:b', 'bot:c']) ledger.invite(owner, made.value.id, bot);
  ledger.post(owner, made.value.id, { body: 'Draw three ideas', to: ['bot:a', 'bot:b', 'bot:c'] });
  await router.idle();
  const page = ledger.read(owner, made.value.id);
  if (!page.ok) throw Error(page.message);
  expect(page.value.messages.flatMap(m => m.drawings ?? []).map(d => d.board)).toEqual(['board-a', 'board-b', 'board-c']);
  expect(page.value.messages.some(m => m.body.includes('tool failed'))).toBe(true);
  expect(page.value.messages.filter(m => m.kind === 'answer').map(m => m.body)).toEqual(['Drew a.', 'Drawing b', 'Drew c.']);
  router.dispose();
});

test('stopping a three-bot line keeps an earlier completed drawing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'room-draw-stop-')); dirs.push(dir);
  const policy = readRoomsPolicy(), ledger = createRoomLedger({ dir, policy });
  let started!: () => void;
  const secondStarted = new Promise<void>(resolve => { started = resolve; });
  const router = createRoomRouter({ ledger, policy, personaResponder: async input => {
    if (input.agent === 'bot:a') { input.tools!.onDrawing({ board: 'first', title: 'First', revision: 'r1' }); return 'Drew first.'; }
    started();
    return new Promise<string>(() => {});
  } });
  const made = ledger.createRoom(owner, { space: 'personal:owner', title: 'Draw' });
  if (!made.ok) throw Error(made.message);
  for (const bot of ['bot:a', 'bot:b', 'bot:c']) ledger.invite(owner, made.value.id, bot);
  const posted = ledger.post(owner, made.value.id, { body: 'Draw three ideas', to: ['bot:a', 'bot:b', 'bot:c'] });
  if (!posted.ok) throw Error(posted.message);
  await secondStarted;
  expect(router.stop(made.value.id, posted.value.message.id)).toBe(2);
  await router.idle();
  const page = ledger.read(owner, made.value.id);
  if (!page.ok) throw Error(page.message);
  expect(page.value.messages.flatMap(m => m.drawings ?? []).map(d => d.board)).toEqual(['first']);
  router.dispose();
});
