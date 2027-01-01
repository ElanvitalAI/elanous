import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  _resetGlobalPersonaRegistryForTest,
  setGlobalPersonaRegistryDir,
} from '../../persona/global-registry.js';
import { loadPresets } from '../../persona/presets.js';
import { dispatchPersonaRoute } from './personas.js';
import { createDevProxyRuntimeRef } from './admin-dev-proxy.js';
import { routeRequest, type NexusHttpServerOpts } from './http-server.js';
import { isPublicRoute } from './public-routes.js';
import { saveBotNote, recallBotNotes } from '../../bot-memory/recall.js';
import { memoryRoot } from '../../seat-memory/memory-files.js';
import { setElanousConfigDir, resetElanousConfigDir } from '../../elanous-config-dir.js';
import { botTurnStop } from '../../bots/turn-stop.js';

const originalDir = process.env.ELANOUS_PERSONAS_DIR;
let dir: string;

beforeEach(() => {
  _resetGlobalPersonaRegistryForTest();
  dir = mkdtempSync(join(tmpdir(), 'nexus-personas-'));
  process.env.ELANOUS_PERSONAS_DIR = dir;
  setGlobalPersonaRegistryDir(dir);
});

afterEach(() => {
  _resetGlobalPersonaRegistryForTest();
  if (originalDir === undefined) delete process.env.ELANOUS_PERSONAS_DIR;
  else process.env.ELANOUS_PERSONAS_DIR = originalDir;
  rmSync(dir, { recursive: true, force: true });
});

const request = (path: string, method = 'GET', data?: unknown) => new Request(`http://localhost${path}`, {
  method,
  ...(data !== undefined ? { body: JSON.stringify(data), headers: { 'content-type': 'application/json' } } : {}),
});
const dispatch = (path: string, method = 'GET', data?: unknown) =>
  dispatchPersonaRoute(request(path, method, data), path);
const ownerToken = 'persona-owner-test-token';
const http = (path: string, method = 'GET', data?: unknown, token?: string) => routeRequest(
  new Request(`http://nexus.test${path}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(data !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(data !== undefined ? { body: JSON.stringify(data) } : {}),
  }),
  { metaApi: { bearerToken: ownerToken, noAuth: false } } as NexusHttpServerOpts,
  {} as never, null, createDevProxyRuntimeRef(),
);

describe('persona REST routes', () => {
  test('HTTP GET presets and POST/PATCH personas are owner-only and registered in their method blocks', async () => {
    for (const [path, method, body] of [
      ['/v1/persona-presets', 'GET', undefined],
      ['/v1/personas', 'POST', { preset: 'mira', name: 'Owner Test' }],
      ['/v1/personas/owner-test', 'PATCH', { description: 'owner edit' }],
    ] as const) {
      expect(isPublicRoute(method, path, { setupMode: false })).toBe(false);
      expect((await http(path, method, body))?.status).toBe(401);
      expect((await http(path, method, body, 'wrong-token'))?.status).toBe(401);
    }
    const catalog = await http('/v1/persona-presets', 'GET', undefined, ownerToken);
    expect(catalog?.status).toBe(200);
    expect((await catalog!.json()).presets).toEqual(loadPresets());
    const created = await http('/v1/personas', 'POST', { preset: 'mira', name: 'Owner Test' }, ownerToken);
    expect(created?.status).toBe(201);
    expect((await created!.json()).persona.personaId).toBe('owner-test');
    const patched = await http('/v1/personas/owner-test', 'PATCH', { description: 'owner edit' }, ownerToken);
    expect(patched?.status).toBe(200);
    expect((await patched!.json()).persona.description).toBe('owner edit');
  });
  test('GET preset catalog returns the shipped presets in index order; unauthorized calls do not read it', async () => {
    const path = '/v1/persona-presets';
    const denied = await dispatchPersonaRoute(request(path), path, { checkAuth: () => false });
    expect(denied?.status).toBe(401);
    const response = await dispatch(path);
    expect(response?.status).toBe(200);
    expect((await response!.json()).presets).toEqual(loadPresets());
  });

  test('POST clones a preset, PATCH edits fields and retains provenance; unauthorized writes leave state untouched', async () => {
    const denied = await dispatchPersonaRoute(request('/v1/personas', 'POST', { preset: 'mira', name: 'Nexus Test' }),
      '/v1/personas', { checkAuth: () => false });
    expect(denied?.status).toBe(401);
    expect((await dispatch('/v1/personas', 'POST', { preset: 'absent', name: 'Nexus Test' }))?.status).toBe(404);
    const created = await dispatch('/v1/personas', 'POST', { preset: 'mira', name: 'Nexus Test' });
    expect(created?.status).toBe(201);
    const { persona } = await created!.json();
    expect(persona.personaId).toBe('nexus-test');
    const path = `/v1/personas/${persona.personaId}`;
    const forbidden = await dispatchPersonaRoute(request(path, 'PATCH', { displayName: 'No' }), path, { checkAuth: () => false });
    expect(forbidden?.status).toBe(401);
    const changed = await dispatch(path, 'PATCH', { displayName: 'Edited', description: 'New description', systemPrompt: 'New\nPrompt' });
    expect(changed?.status).toBe(200);
    expect((await changed!.json()).persona).toMatchObject({
      personaId: persona.personaId, displayName: 'Edited', description: 'New description', systemPrompt: 'New\nPrompt',
    });
    const saved = readFileSync(join(dir, `${persona.personaId}.yaml`), 'utf8');
    expect(saved).toContain('preset:');
    expect(saved).toContain('New description');
    expect((await dispatch(path))?.status).toBe(200);
    const byName = await dispatch('/v1/personas/Edited');
    expect((await byName!.json()).persona).toMatchObject({ personaId: 'nexus-test', systemPrompt: 'New\nPrompt' });
  });

  test('bot is validated, persisted and returned through existing routes', async () => {
    const bot = { memory: true, connections: ['calendar'], automations: ['daily'], callableBy: 'room' };
    const invalid = await dispatch('/v1/personas', 'POST', { preset: 'secretary', name: 'Bad', bot: { ...bot, memory: 'yes' } });
    expect(invalid?.status).toBe(400);
    expect((await invalid!.json()).reason).toContain('bot.memory');
    const response = await dispatch('/v1/personas', 'POST', { preset: 'secretary', name: 'Helper', bot });
    expect(response?.status).toBe(201);
    const { persona } = await response!.json();
    expect(persona.bot).toEqual(bot);
    const path = `/v1/personas/${persona.personaId}`;
    const badPatch = await dispatch(path, 'PATCH', { bot: { ...bot, callableBy: 'anyone' } });
    expect(badPatch?.status).toBe(400);
    expect((await badPatch!.json()).reason).toContain('bot.callableBy');
    const changed = { ...bot, memory: false, enabled: false };
    expect((await dispatch(path, 'PATCH', { bot: changed }))?.status).toBe(200);
    expect((await (await dispatch(path))!.json()).persona.bot).toEqual(changed);
    const list = await (await dispatch('/v1/personas'))!.json();
    expect(list.personas.find((p: { personaId: string }) => p.personaId === persona.personaId).bot).toEqual(changed);
  });

  test('large bot fields survive create and edit and expose preparation on GET', async () => {
    const bot = { memory: true, connections: [], automations: [], callableBy: 'me', workplace: { kind: 'project', tools: ['terminal'], checks: ['tests'] } };
    const created = await dispatch('/v1/personas', 'POST', { preset: 'secretary', name: 'Specialist', bot });
    expect(created?.status).toBe(201);
    const id = (await created!.json()).persona.personaId;
    const path = `/v1/personas/${id}`;
    const patch = await dispatch(path, 'PATCH', { bot: { ...bot, watch: { what: 'resources', wakes: ['event'], healthy: 'healthy' } } });
    expect(patch?.status).toBe(200);
    const read = (await (await dispatch(path))!.json()).persona;
    expect(read.bot.workplace).toEqual({ kind: 'project', tools: ['terminal'], checks: ['tests'] });
    expect(read.bot.watch).toEqual({ what: 'resources', wakes: ['event'], healthy: 'healthy' });
    expect(read.botPreparation).toEqual({ status: 'in preparation', fields: ['workplace', 'watch'] });
    const invalid = await dispatch(path, 'PATCH', { bot: { ...bot, workplace: { ...bot.workplace, mystery: true } } });
    expect(invalid?.status).toBe(400);
    expect((await invalid!.json()).reason).toContain('bot.workplace.mystery');
  });

  test('GET keeps decoded IDs with dots or non-ASCII as lookups; PATCH still validates write IDs', async () => {
    for (const id of ['name.with.dot', '한글']) {
      const path = `/v1/personas/${encodeURIComponent(id)}`;
      const read = await dispatch(path);
      expect(read?.status).toBe(404);
      expect((await read!.json()).error).toBe(`persona ${id} not found`);
      const write = await dispatch(path, 'PATCH', { description: 'Unsafe' });
      expect(write?.status).toBe(400);
      expect((await write!.json()).error).toBe('invalid-persona-id');
    }
  });
});

test('owner deletes a stored bot and its memory, not conversations; scheduled bots are refused', async () => {
  const { mkdirSync, writeFileSync, existsSync } = await import('node:fs');
  const oldState = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = dir;
  try {
    const created = await dispatch('/v1/personas', 'POST', { preset: 'secretary', name: 'My Test Bot' });
    const id = (await created!.json()).persona.personaId;
    await saveBotNote(memoryRoot(), id, { id: 'note', text: 'private note', source: 'chat' });
    const conversations = join(dir, 'sessions', 'conversation.json');
    mkdirSync(join(dir, 'sessions'), { recursive: true });
    writeFileSync(conversations, 'kept');
    expect((await http(`/v1/personas/${id}`, 'DELETE'))?.status).toBe(401);
    expect((await recallBotNotes(memoryRoot(), id, { kind: 'chat' })).notes).toHaveLength(1);
    expect((await http(`/v1/personas/${id}`, 'DELETE', undefined, ownerToken))?.status).toBe(200);
    expect((await recallBotNotes(memoryRoot(), id, { kind: 'chat' })).notes).toEqual([]);
    expect(readFileSync(conversations, 'utf8')).toBe('kept');
    expect(existsSync(join(dir, `${id}.yaml`))).toBe(false);
    const scheduled = await dispatch('/v1/personas', 'POST', { preset: 'secretary', name: 'Scheduled Bot', bot: { memory: true, connections: [], automations: ['daily'], callableBy: 'me' } });
    const scheduledId = (await scheduled!.json()).persona.personaId;
    expect((await http(`/v1/personas/${scheduledId}`, 'DELETE', undefined, ownerToken))?.status).toBe(409);
    expect(existsSync(join(dir, `${scheduledId}.yaml`))).toBe(true);
  } finally { if (oldState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldState; }
});

test('bot stop control requires the owner for reading, stopping and starting', async () => {
  setElanousConfigDir(dir);
  try {
    for (const [method, body] of [['GET', undefined], ['POST', { action: 'stop' }], ['POST', { action: 'start' }]] as const) {
      expect((await http('/v1/bots/control', method, body))?.status).toBe(401);
    }
    expect((await (await http('/v1/bots/control', 'GET', undefined, ownerToken))!.json()).stopped).toBe(false);
    expect((await (await http('/v1/bots/control', 'POST', { action: 'stop' }, ownerToken))!.json()).stopped).toBe(true);
    expect(() => botTurnStop.begin()).toThrow('All bots are stopped');
    expect((await (await http('/v1/bots/control', 'POST', { action: 'start' }, ownerToken))!.json()).stopped).toBe(false);
  } finally { botTurnStop.start(); resetElanousConfigDir(); }
});
