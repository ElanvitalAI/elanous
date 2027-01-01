// CHAT-PICKS-A-BOT-REST-C1-REST-REMAINING — selected bot identity on the real PWA turn path.
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { clonePreset } from '../../../persona/presets.js';
import { parsePersonaYaml } from '../../../persona/loader.js';
import { personaPromptForChat } from '../../../boot/daemon-runtime.js';
import { handleChatPersona, selectedChatPersona } from '../../../../apps/pwa/src/lib/chat-persona.js';
import { runChatTurnStreaming } from '../../../../apps/pwa/src/lib/chat-runtime.js';
import type { DaemonClient } from '../../../../apps/pwa/src/lib/daemon-client.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = requirePwa('react');
const { renderToStaticMarkup } = requirePwa('react-dom/server');
const chatMessageViewModule = '../../../../apps/pwa/src/components/chat/ChatMessage.tsx';
const { ChatMessageView } = await import(chatMessageViewModule);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-PICKS-A-BOT-REST-C1-REST-REMAINING',
  title: 'A selected bot answers with its own character, face and name',
  async run(ctx) {
    const personaDir = join(ctx.universeRoot, 'personas');
    mkdirSync(personaDir, { recursive: true });
    const created = clonePreset('secretary', 'Scene Secretary', { dir: personaDir });
    const parsed = parsePersonaYaml(readFileSync(created.path, 'utf8'), created.path);
    if (!parsed.ok) return simWorldFailure(parsed.error.message, 'persona could not be loaded');
    const profile = {
      ...parsed.profile,
      displayName: 'Scene Secretary',
      systemPrompt: 'You are Scene Secretary. Speak clearly and courteously.',
      avatarUrl: 'https://example.test/scene-secretary.png',
      brandColor: '#2457d6',
    };
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); },
      removeItem: (key: string) => { values.delete(key); },
    };
    const registry = () => ({ list: () => [profile], get: (id: string) => id === profile.personaId ? profile : undefined });
    const requests: unknown[] = [];
    const client = {
      fetchJson: async (path: string) => path.startsWith('/v1/personas/')
        ? { persona: { personaId: profile.personaId, displayName: profile.displayName, avatarUrl: profile.avatarUrl, brandColor: profile.brandColor } }
        : { personas: [{ personaId: profile.personaId, displayName: profile.displayName }] },
      promptStream: async (request: unknown) => { requests.push(request); return { sessionId: 'scene-session', text: 'Scene Secretary: I can help.', stopReason: 'end_turn' }; },
    } as unknown as DaemonClient;

    await handleChatPersona([profile.displayName], 'scene-session', client, storage);
    const previousStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    let prompt: string | undefined;
    let result: Awaited<ReturnType<typeof runChatTurnStreaming>>;
    try {
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
      prompt = await personaPromptForChat(profile.personaId, { load: async () => {}, registry });
      result = await runChatTurnStreaming('Plan my day', {
        client, sessionId: 'scene-session', provider: 'anthropic', setSessionId: () => {},
      });
    } finally {
      if (previousStorage) Object.defineProperty(globalThis, 'localStorage', previousStorage);
      else Reflect.deleteProperty(globalThis, 'localStorage');
    }
    const request = requests[0] as { personaId?: string };
    const identity = result.message.persona;
    const renderedFragment = JSDOM.fragment(
      renderToStaticMarkup(createElement(ChatMessageView, { message: result.message })),
    );
    const renderedPersona = renderedFragment.querySelector(`[data-elanous-persona="${profile.personaId}"]`);
    const renderedFace = renderedPersona?.querySelector('img')?.getAttribute('src') === 'https://example.test/scene-secretary.png';
    const renderedName = renderedPersona?.textContent?.includes('Scene Secretary') === true;
    const checks = [
      prompt === profile.systemPrompt,
      request.personaId === profile.personaId,
      identity?.personaId === profile.personaId,
      identity?.displayName === 'Scene Secretary',
      identity?.avatarUrl === 'https://example.test/scene-secretary.png',
      identity?.brandColor === '#2457d6',
      selectedChatPersona('scene-session', storage) === profile.personaId,
      renderedFace,
      renderedName,
    ];
    ctx.recorder.event('selected-bot-identity', {
      promptCharacter: checks[0],
      face: checks[4],
      name: checks[3],
      selected: checks[6],
      renderedFace: checks[7],
      renderedName: checks[8],
    });
    if (checks.some((check) => !check)) return simWorldFailure(`identity checks failed: ${checks.join(',')}`, 'selected bot identity mismatch');
    return { ok: true };
  },
}];
