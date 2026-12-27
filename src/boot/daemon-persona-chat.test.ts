import { expect, test } from 'bun:test';
import { composeDaemonSystemPrompt, personaPromptForChat, prependChatPersonaOnLaterTurn, withChatPersonaPrompt } from './daemon-runtime.js';
import { parseDaemonPromptBody } from './daemon-prompt-request.js';
import type { PersonaProfile } from '../persona/types.js';
import { saveBotNote, forgetBotNote } from '../bot-memory/recall.js';
import { memoryRoot } from '../seat-memory/memory-files.js';

test('PWA persona id resolves through persona address and prepends only the selected prompt', async () => {
  const profile = { personaId: 'mira', displayName: '미라', systemPrompt: '페르소나 앞머리' } as PersonaProfile;
  let loads = 0;
  const deps = {
    load: async () => { loads++; },
    registry: () => ({ list: () => [profile], get: (id: string) => id === 'mira' ? profile : undefined }),
  };
  expect(await personaPromptForChat(undefined, deps)).toBeUndefined();
  expect(loads).toBe(0);
  expect(await personaPromptForChat('미라', deps)).toBe('페르소나 앞머리');
  await expect(personaPromptForChat('unknown', deps)).rejects.toThrow('Selected bot not found: unknown');
  expect(loads).toBe(2);
  expect(await withChatPersonaPrompt('페르소나 앞머리', async () => {
    await Promise.resolve();
    return composeDaemonSystemPrompt('기본 시스템', undefined, 's');
  })).toStartWith('페르소나 앞머리\n\n기본 시스템');
  expect(withChatPersonaPrompt('페르소나 앞머리', () => prependChatPersonaOnLaterTurn([
    { role: 'user', content: '두번째 질문' },
  ], false))).toEqual([
    { role: 'system', content: '페르소나 앞머리' },
    { role: 'user', content: '두번째 질문' },
  ]);
  expect(withChatPersonaPrompt('페르소나 앞머리', () => prependChatPersonaOnLaterTurn([
    { role: 'system', content: '페르소나 앞머리\n\n기본 시스템' }, { role: 'user', content: '첫 질문' },
  ], true))).toHaveLength(2);
  expect(prependChatPersonaOnLaterTurn([{ role: 'user', content: '기본 질문' }], false))
    .toEqual([{ role: 'user', content: '기본 질문' }]);
  expect(composeDaemonSystemPrompt('기본 시스템', undefined, 's')).toStartWith('기본 시스템');
  expect(parseDaemonPromptBody({ userText: '질문', personaId: 'mira' }, '기본 시스템'))
    .toMatchObject({ ok: true, value: { personaId: 'mira', userText: '질문' } });
  const unchanged = parseDaemonPromptBody({ userText: '질문' }, '기본 시스템');
  expect(unchanged).toMatchObject({ ok: true, value: { userText: '질문' } });
  expect(unchanged.ok && Object.hasOwn(unchanged.value, 'personaId')).toBe(false);
});

test('a removed bot memory is absent from the next selected-bot prompt', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'bot-turn-memory-'));
  const previous = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = dir;
  try {
    const profile = { personaId: 'test-bot', displayName: 'Test Bot', systemPrompt: 'Base', bot: { memory: true, connections: [], automations: [], callableBy: 'me' } } as PersonaProfile;
    const deps = { load: async () => {}, registry: () => ({ list: () => [profile], get: (id: string) => id === profile.personaId ? profile : undefined }) };
    await saveBotNote(memoryRoot(), 'test-bot', { id: 'note', text: 'Remember tea', source: 'chat' });
    expect(await personaPromptForChat('test-bot', deps)).toContain('Remember tea');
    await forgetBotNote(memoryRoot(), 'test-bot', 'note');
    expect(await personaPromptForChat('test-bot', deps)).toBe('Base');
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});
