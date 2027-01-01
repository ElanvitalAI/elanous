// CHAT-PICKS-A-BOT — the chat has a button to choose which bot to talk to.
//
// Cell done-when, proven in one flow through the real PWA turn path:
//   C1 — the chosen bot answers with its own character, face and name;
//   C2 — after a change of bot only the notes of the new bot are loaded,
//        from the next turn on;
//   C3 — with «Without memory» («기억 없이») on, no note is loaded or written;
//   C4 — when the bot cannot be called, the reason and «엘라누스에게 묻기»
//        are shown, and that fallback keeps talking to Elanous without the bot.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { personaPromptForChat } from '../../../boot/daemon-runtime.js';
import { parsePersonaYaml } from '../../../persona/loader.js';
import { memoryRoot } from '../../../seat-memory/memory-files.js';
import { botMemoryDir } from '../../../seat-memory/memory-store.js';
import * as chatPersona from '../../../../apps/pwa/src/lib/chat-persona.js';
import { runChatTurnStreaming } from '../../../../apps/pwa/src/lib/chat-runtime.js';
import { dispatchMeta } from '../../../../apps/pwa/src/lib/chat-meta-commands.js';
import type { DaemonClient } from '../../../../apps/pwa/src/lib/daemon-client.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const SECRETARY_NOTE = '비서 수첩: 아침 산책을 좋아합니다';
const GUIDE_NOTE = '가이드 수첩: 저녁 바다를 좋아합니다';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-PICKS-A-BOT',
  title: 'A picked bot answers as itself, a change of bot loads only the new notes from the next turn, «기억 없이» touches no note, an uncalled bot shows the reason and «엘라누스에게 묻기»',
  async run(ctx) {
    const { clearChatPersona, handleChatPersona, selectedChatPersona } = chatPersona;
    const chatBotUnavailableReason = (chatPersona.chatBotUnavailableReason ?? null) as ((error: unknown) => string | null) | null;
    const personaDir = join(ctx.universeRoot, 'personas');
    mkdirSync(personaDir, { recursive: true });
    const writePersona = (file: string, id: string, name: string, prompt: string, face: string, color: string) => {
      writeFileSync(join(personaDir, file), [
        `personaId: ${id}`,
        `displayName: ${JSON.stringify(name)}`,
        `systemPrompt: ${JSON.stringify(prompt)}`,
        `avatarUrl: ${JSON.stringify(face)}`,
        `brandColor: ${JSON.stringify(color)}`,
        'bot: { memory: true, connections: [], automations: [], callableBy: me }',
        '',
      ].join('\n'));
    };
    writePersona('scene-secretary.yaml', 'scene-secretary', 'Scene Secretary',
      'You are Scene Secretary. Speak clearly and courteously.',
      'https://example.test/scene-secretary.png', '#2457d6');
    writePersona('scene-guide.yaml', 'scene-guide', 'Scene Guide',
      'You are Scene Guide. Answer with short, warm steps.',
      'https://example.test/scene-guide.png', '#0f7b5f');
    const secretaryParsed = parsePersonaYaml(readFileSync(join(personaDir, 'scene-secretary.yaml'), 'utf8'), 'scene-secretary.yaml');
    const guideParsed = parsePersonaYaml(readFileSync(join(personaDir, 'scene-guide.yaml'), 'utf8'), 'scene-guide.yaml');
    if (!secretaryParsed.ok || !guideParsed.ok) {
      return simWorldFailure('scene persona yamls did not parse', 'scene personas could not be loaded');
    }
    const secretary = secretaryParsed.profile;
    const guide = guideParsed.profile;
    const profiles = [secretary, guide];
    const registry = () => ({
      list: () => profiles,
      get: (id: string) => profiles.find((profile) => profile.personaId === id),
    });

    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
      removeItem: (key: string) => void values.delete(key),
    };
    const requests: Record<string, unknown>[] = [];
    let botUnreachable = false;
    const identityOf = (profile: typeof secretary) => ({
      personaId: profile.personaId,
      displayName: profile.displayName,
      avatarUrl: profile.avatarUrl,
      brandColor: profile.brandColor,
    });
    const client = {
      fetchJson: async (path: string) => {
        if (path === '/v1/personas') return { personas: profiles.map(identityOf) };
        const needle = decodeURIComponent(path.replace(/^\/v1\/personas\//, '')).toLocaleLowerCase();
        const hit = profiles.find((profile) =>
          profile.personaId.toLocaleLowerCase() === needle
          || profile.displayName.toLocaleLowerCase() === needle);
        return { persona: hit ? identityOf(hit) : null };
      },
      promptStream: async (request: unknown) => {
        requests.push(request as Record<string, unknown>);
        if (botUnreachable) throw new Error(`Selected bot not found: ${guide.personaId}`);
        return { sessionId: 'scene-session', text: 'Answered in the bot\'s own character.', stopReason: 'end_turn' };
      },
    } as unknown as DaemonClient;
    const turn = (text: string) => runChatTurnStreaming(text, {
      client, sessionId: 'scene-session', provider: 'anthropic', setSessionId: () => {},
    });

    // The memory root follows the repo's own isolation pattern: an applied
    // global test root wins when present, otherwise the env stamp points the
    // state root at this universe so scene bot notes never touch a real store.
    const prevStateDir = process.env.ELANOUS_STATE_DIR;
    const prevStateSource = process.env.ELANOUS_STATE_DIR_SOURCE;
    process.env.ELANOUS_STATE_DIR = join(ctx.universeRoot, 'state');
    process.env.ELANOUS_STATE_DIR_SOURCE = 'derived';
    const plantNote = (personaId: string, noteId: string, text: string) => {
      const dir = botMemoryDir(personaId, memoryRoot());
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `${noteId}.json`), JSON.stringify({ id: noteId, text, source: 'chat', roomOk: true }));
    };

    const previousStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
    try {
      plantNote(secretary.personaId, 'note-morning', SECRETARY_NOTE);
      plantNote(guide.personaId, 'note-evening', GUIDE_NOTE);

      // C1 — the chosen bot answers with its own character, face and name.
      await handleChatPersona(['Scene Secretary'], 'scene-session', client, storage);
      const promptSecretary = await personaPromptForChat(secretary.personaId, { load: async () => {}, registry });
      if (promptSecretary === undefined) return simWorldFailure('C1 secretary prompt is absent', 'the chosen bot has no prompt');
      const first = await turn('Plan my day');
      const firstRequest = requests[0] as { personaId?: string };
      const firstIdentity = first.message.persona;
      const identityChecks = [
        promptSecretary.startsWith(secretary.systemPrompt ?? ''),
        promptSecretary.includes(SECRETARY_NOTE),
        firstRequest.personaId === secretary.personaId,
        firstIdentity?.personaId === secretary.personaId,
        firstIdentity?.displayName === 'Scene Secretary',
        firstIdentity?.avatarUrl === 'https://example.test/scene-secretary.png',
        firstIdentity?.brandColor === '#2457d6',
        selectedChatPersona('scene-session', storage) === secretary.personaId,
      ];
      ctx.recorder.event('chosen-bot-identity', {
        character: identityChecks[0], ownNote: identityChecks[1], face: identityChecks[5],
        name: identityChecks[4], selected: identityChecks[7],
      });
      if (identityChecks.some((check) => !check)) {
        return simWorldFailure(`C1 chosen-bot identity checks failed: ${identityChecks.join(',')}`,
          'the chosen bot did not answer as itself');
      }

      // C2 — after a change of bot only the notes of the new bot load, from the next turn.
      await handleChatPersona(['Scene Guide'], 'scene-session', client, storage);
      const promptGuide = await personaPromptForChat(guide.personaId, { load: async () => {}, registry });
      if (promptGuide === undefined) return simWorldFailure('C2 guide prompt is absent', 'the chosen bot has no prompt');
      const second = await turn('Where does the evening go?');
      const secondRequest = requests[requests.length - 1] as { personaId?: string };
      const secondIdentity = second.message.persona;
      const switchChecks = [
        selectedChatPersona('scene-session', storage) === guide.personaId,
        promptGuide.includes(GUIDE_NOTE),
        !promptGuide.includes(SECRETARY_NOTE),
        !promptGuide.includes(secretary.systemPrompt ?? ''),
        secondRequest.personaId === guide.personaId,
        secondIdentity?.personaId === guide.personaId,
      ];
      ctx.recorder.event('switch-loads-only-new-notes', {
        newNote: switchChecks[1], oldNoteGone: switchChecks[2] && switchChecks[3],
        nextTurnAddressesNewBot: switchChecks[4], selected: switchChecks[0],
      });
      if (switchChecks.some((check) => !check)) {
        return simWorldFailure(`C2 bot-change note checks failed: ${switchChecks.join(',')}`,
          'a change of bot did not load only the new bot notes from the next turn');
      }

      // C3 — «Without memory» on: no note is loaded or written.
      const notesBefore = readdirSync(botMemoryDir(guide.personaId, memoryRoot())).sort().join(',');
      const memorylessOn = await dispatchMeta(':기억없이 켬', {
        client, sessionId: 'scene-session', provider: 'anthropic', setSessionId: () => {},
      });
      await turn('One more thing, without notes');
      const thirdRequest = requests[requests.length - 1] as { pwaMemoryless?: boolean };
      const promptMemoryless = await personaPromptForChat(guide.personaId, {
        load: async () => {}, registry, memoryless: true,
      });
      if (promptMemoryless === undefined) return simWorldFailure('C3 memoryless prompt is absent', 'the chosen bot has no prompt');
      const notesAfter = readdirSync(botMemoryDir(guide.personaId, memoryRoot())).sort().join(',');
      const memorylessChecks = [
        (memorylessOn?.text ?? '').includes('기억 없이'),
        thirdRequest.pwaMemoryless === true,
        promptMemoryless === (guide.systemPrompt ?? ''),
        !promptMemoryless.includes(GUIDE_NOTE),
        notesAfter === notesBefore,
      ];
      ctx.recorder.event('memoryless-no-note', {
        switchAnswered: memorylessChecks[0], requestFlagged: memorylessChecks[1],
        noNoteLoaded: memorylessChecks[2] && memorylessChecks[3], nothingWritten: memorylessChecks[4],
      });
      if (memorylessChecks.some((check) => !check)) {
        return simWorldFailure(`C3 memoryless checks failed: ${memorylessChecks.join(',')}`,
          '«기억 없이» still loaded or wrote a note');
      }

      // C4 — the bot cannot be called: the reason and «엘라누스에게 묻기» are shown.
      botUnreachable = true;
      let failed;
      try {
        failed = await turn('Where is the ferry?');
      } catch (err) {
        return simWorldFailure(
          `C4 turn rejected instead of showing the notice: ${err instanceof Error ? err.message : String(err)}`,
          'an uncalled bot showed no reason');
      } finally {
        botUnreachable = false;
      }
      const notice = failed.message.text ?? '';
      clearChatPersona('scene-session', storage);
      await turn('엘라누스에게 묻기: 페리는 어디에 있나요?');
      const afterRequest = requests[requests.length - 1];
      const uncalledChecks = [
        notice.includes('이 봇을 부르지 못했습니다'),
        notice.includes(`고른 봇(${guide.personaId})을 찾지 못했습니다`),
        notice.includes('엘라누스에게 묻기'),
        selectedChatPersona('scene-session', storage) === undefined,
        !('personaId' in afterRequest),
        chatBotUnavailableReason?.(new Error('Bot memory is unreadable')) === '봇의 수첩을 읽지 못했습니다',
      ];
      ctx.recorder.event('uncalled-bot-reason-ask-elanous', {
        noticeShown: uncalledChecks[0], reasonShown: uncalledChecks[1],
        askElanousShown: uncalledChecks[2], nextTurnWithoutBot: uncalledChecks[4],
        unreadableReason: uncalledChecks[5],
      });
      if (uncalledChecks.some((check) => !check)) {
        return simWorldFailure(`C4 uncalled-bot checks failed: ${uncalledChecks.join(',')}`,
          'an uncalled bot did not show the reason and «엘라누스에게 묻기»');
      }
      return { ok: true };
    } finally {
      if (previousStorage) Object.defineProperty(globalThis, 'localStorage', previousStorage);
      else Reflect.deleteProperty(globalThis, 'localStorage');
      if (prevStateDir === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = prevStateDir;
      if (prevStateSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE;
      else process.env.ELANOUS_STATE_DIR_SOURCE = prevStateSource;
    }
  },
}];
