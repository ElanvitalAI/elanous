import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clonePreset } from '../../persona/presets.js';
import { reloadGlobalPersonaRegistry } from '../../persona/global-registry.js';
import { saveBotNote, recallBotNotes } from '../../bot-memory/recall.js';
import { dispatchBotMemory } from './bot-memory.js';

const root = mkdtempSync(join(tmpdir(), 'bot-memory-api-'));
const previous = process.env.ELANOUS_PERSONAS_DIR;
process.env.ELANOUS_PERSONAS_DIR = join(root, 'personas');
afterAll(async () => { if (previous === undefined) delete process.env.ELANOUS_PERSONAS_DIR; else process.env.ELANOUS_PERSONAS_DIR = previous; await reloadGlobalPersonaRegistry(); rmSync(root, { recursive: true, force: true }); });

test('memory API reads, edits and removes the same bot notes used for recall', async () => {
  const bot = clonePreset('secretary', 'Test Secretary').personaId;
  await reloadGlobalPersonaRegistry();
  const path = `/v1/bots/${bot}/memory`;
  await saveBotNote(root, bot, { id: 'one', text: 'remember tea', source: 'chat' });
  const call = (method: string, suffix = '', body?: unknown) => dispatchBotMemory(new Request(`http://local${path}${suffix}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) }), path + suffix, root);
  let response = await call('GET');
  expect(response!.status).toBe(200);
  expect((await response!.json()).notes[0].text).toBe('remember tea');
  response = await call('PATCH', '/one', { text: 'remember coffee', roomOk: true });
  expect(response!.status).toBe(200);
  expect((await recallBotNotes(root, bot, { kind: 'chat' })).notes[0]).toMatchObject({ text: 'remember coffee', roomOk: true });
  response = await call('DELETE', '/one');
  expect((await response!.json()).removed).toBe(1);
  expect((await recallBotNotes(root, bot, { kind: 'chat' })).notes).toEqual([]);
  expect((await call('GET'))!.status).toBe(200);
  expect((await dispatchBotMemory(new Request('http://local/v1/bots/other/memory'), '/v1/bots/other/memory', root))!.status).toBe(404);
});

test('memory read errors and unreadable notes do not masquerade as empty', async () => {
  const bot = clonePreset('secretary', 'Read Error Bot').personaId;
  await reloadGlobalPersonaRegistry();
  const path = `/v1/bots/${bot}/memory`;
  const brokenRoot = join(root, 'bad-root');
  mkdirSync(brokenRoot, { recursive: true });
  writeFileSync(join(brokenRoot, 'bots'), 'not a folder');
  expect((await dispatchBotMemory(new Request(`http://local${path}`), path, brokenRoot))!.status).toBe(500);
  const tornRoot = join(root, 'torn-root');
  mkdirSync(join(tornRoot, 'bots', bot), { recursive: true });
  writeFileSync(join(tornRoot, 'bots', bot, 'broken.json'), '{');
  expect((await dispatchBotMemory(new Request(`http://local${path}`), path, tornRoot))!.status).toBe(500);
  const emptyRoot = join(root, 'empty-root');
  const empty = await dispatchBotMemory(new Request(`http://local${path}`), path, emptyRoot);
  expect(empty!.status).toBe(200);
  expect((await empty!.json()).notes).toEqual([]);
});
