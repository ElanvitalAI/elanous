// A long chat whose history is shortened twice still knows the first request and what was done first: while one answer is running, and for the stored
// chat of the terminal and the app. The summariser here is an honest one: it keeps every fact it is shown and nothing else, so a fact that is gone was
// never shown to it.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createDefaultContextStrategy } from '../../../agent-substrate/context-strategy.js';
import { getDefaultCompactProvider } from '../../../compact/provider.js';
import type { ContentBlock, LLMMessage } from '../../../llm/types.js';
import { toLLM } from '../../../session/chat.js';
import { appendMessage, createSession, loadSession } from '../../../session/index.js';
import { compactNextTuiSession } from '../../../tui/slash/compact.js';
import { CHAT_DEFAULTS } from '../../../user-config/chat.js';
import type { SimWorldScenario } from '../types.js';

const REQUEST = 'FACT-REQUEST: plan the trip to Riga for five people';
const wordsOf = (message: LLMMessage): string => (typeof message.content === 'string' ? message.content
  : (message.content as ContentBlock[]).map((block) => (block.type === 'text' ? block.text : '')).join('\n'));
const facts = (text: string): string[] => [...new Set(text.match(/FACT-[A-Z0-9-]+/gu) ?? [])];

/** An honest summariser, and what it was shown each time. */
function summariser() {
  const shown: string[] = [];
  const provider = getDefaultCompactProvider({
    stream: (async (messages: LLMMessage[]) => {
      const input = wordsOf(messages[messages.length - 1]!);
      shown.push(input);
      return `## Accomplished\n${facts(input).map((fact) => `- ${fact}`).join('\n')}`;
    }) as never,
  });
  return { provider, shown };
}

/** Rounds of a running answer: a step and its long result. */
const rounds = (from: number, count: number, fact: string): LLMMessage[] => Array.from({ length: count }, (_, i): LLMMessage[] => {
  const id = `call-${from + i}`;
  return [
    { role: 'assistant', content: [{ type: 'text', text: i === 0 ? fact : `Going on, step ${from + i}.` }, { type: 'tool_use', id, name: 'Read', input: { file_path: `/trip/${from + i}.md` } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: `line of the page ${from + i}\n`.repeat(120) }] },
  ];
}).flat();

async function runningAnswer(): Promise<{ twice: string; shown: string[] }> {
  const { provider, shown } = summariser();
  const strategy = createDefaultContextStrategy({ getDefaultCompactProvider: () => provider });
  // The provider reports a full window, so the short history of this scene is really shortened.
  const shorten = async (messages: LLMMessage[]): Promise<LLMMessage[]> => {
    const outcome = await strategy.compact(messages, { model: 'fake', sessionId: 'shortened-twice', config: CHAT_DEFAULTS.autoCompact, observedInputTokens: 1_000_000 });
    assert.equal(outcome.escalated, true, 'the history was not summarised');
    return outcome.messages;
  };
  const first = await shorten([{ role: 'user', content: REQUEST }, ...rounds(0, 8, 'FACT-HOTEL-BOOKED')]);
  const second = await shorten([...first, ...rounds(8, 8, 'FACT-TRAIN-FOUND')]);
  return { twice: second.map(wordsOf).join('\n'), shown };
}

async function storedChat(root: string): Promise<{ twice: string; shown: string[] }> {
  const { provider, shown } = summariser();
  const session = createSession({ source: 'tui' }, root);
  let at = 0;
  const say = (role: 'user' | 'assistant', content: string) => appendMessage(session.id, { role, content, ts: new Date(Date.UTC(2026, 11, 29, 0, 0, at++)).toISOString() }, root);
  const part = (fact: string) => { say('assistant', fact); for (let i = 0; i < 14; i++) say('assistant', `More about it, part ${i}. ${'words '.repeat(40)}`); };
  const shorten = async () => {
    const outcome = await compactNextTuiSession(session.id, { force: true, modelId: 'fake' }, { config: CHAT_DEFAULTS.autoCompact, provider });
    assert.equal(outcome.fired, true, `the stored chat was not shortened: ${outcome.reason}`);
  };
  say('user', REQUEST);
  part('FACT-HOTEL-BOOKED'); await shorten();
  part('FACT-TRAIN-FOUND'); await shorten();
  return { twice: toLLM(loadSession(session.id, root)!.messages).map(wordsOf).join('\n'), shown }; // what the next question sends
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-SHORTENED-TWICE',
  title: 'A chat shortened twice still knows the first request and what was done first',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'sessions');
    const saved = process.env.ELANOUS_SESSION_ROOT;
    process.env.ELANOUS_SESSION_ROOT = root;
    try {
      for (const [road, seen] of [['running answer', await runningAnswer()], ['stored chat', await storedChat(root)]] as const) {
        assert.equal(seen.shown.length, 2, `${road}: two summaries`);
        for (const fact of ['FACT-REQUEST', 'FACT-HOTEL-BOOKED', 'FACT-TRAIN-FOUND']) assert(seen.twice.includes(fact), `${road}: ${fact} is forgotten after the second shortening`);
        seen.shown.forEach((input, i) => assert(input.includes(REQUEST), `${road}: summary ${i + 1} was made without the request`));
        ctx.recorder.event('kept', { road, facts: facts(seen.twice).sort() });
      }
      return { ok: true };
    } finally {
      if (saved === undefined) delete process.env.ELANOUS_SESSION_ROOT; else process.env.ELANOUS_SESSION_ROOT = saved;
    }
  },
}];
