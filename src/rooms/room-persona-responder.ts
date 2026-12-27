// Room bots use the persona registry and the shared brain, with only this room's thread as input.
import { awaitGlobalPersonaLoad, getGlobalPersonaRegistry } from '../persona/global-registry.js';
import type { PersonaProfile } from '../persona/types.js';
import { renderTurnPrompt, type RoomResponder } from './room-mention-route.js';

export function personaRoomResponder(deps: {
  load: (id: string) => Promise<PersonaProfile | undefined>;
  complete: (system: string, prompt: string, signal: AbortSignal) => Promise<string>;
}): RoomResponder {
  return async (input, signal) => {
    const persona = await deps.load(input.agent.slice('bot:'.length));
    if (!persona?.bot || persona.bot.callableBy !== 'room') throw new Error('bot is not available in rooms');
    return deps.complete(persona.systemPrompt ?? `You are ${persona.displayName}.`, renderTurnPrompt(input), signal);
  };
}

export const livePersonaRoomResponder = personaRoomResponder({
  async load(id) {
    await awaitGlobalPersonaLoad();
    return getGlobalPersonaRegistry().get(id);
  },
  async complete(system, prompt, signal) {
    const { streamLLM } = await import('../llm.js');
    return streamLLM([{ role: 'system', content: system }, { role: 'user', content: prompt }], () => {}, { signal });
  },
});
