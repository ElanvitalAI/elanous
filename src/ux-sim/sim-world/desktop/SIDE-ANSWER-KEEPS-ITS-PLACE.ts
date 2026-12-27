// SIDE-ANSWER-KEEPS-ITS-PLACE — a side answer put into the conversation while the main answer is written stands below that answer, on the screen and
// after a restart. Real: the ACP server over a loopback WebSocket, the store's own door for the added line, the history and its files. Given: the model.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DaemonSessionHistory } from '../../../boot/daemon-runtime.js';
import { wireDaemonHistoryToStore } from '../../../nexus/api/session-history-mirror.js';
import { handleSessionsStoreAppend, handleSessionsStoreGet } from '../../../nexus/api/sessions-store.js';
import { runChatTurnAcp } from '../../../../apps/pwa/src/lib/chat-runtime.js';
import { setDebugEnabled } from '../../../../apps/pwa/src/lib/debug.js';
import { withChat } from './CHAT-ONE-ANSWER-AT-A-TIME.js';
import type { SimWorldScenario } from '../types.js';

const wait = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

async function play(): Promise<Record<string, unknown>> {
  const root = mkdtempSync(join(tmpdir(), 'side-place-')), before = process.env.ELANOUS_SESSION_ROOT;
  process.env.ELANOUS_SESSION_ROOT = root;
  const history = new DaemonSessionHistory(), unwire = wireDaemonHistoryToStore(history);
  let ends: ((id: string) => Promise<void> | undefined) | undefined;
  const api = { noAuth: true, history, answerEnds: (id: string) => ends?.(id) } as never;
  const put = async (id: string, content: string) => (await handleSessionsStoreAppend(new Request('https://example.test/x', { method: 'POST', body: JSON.stringify({ role: 'assistant', content }) }), id, api)).json() as Promise<{ ok: boolean; waits?: boolean }>;
  /** What a service that starts again reads from the files. */
  const kept = async (id: string) => {
    const got = await (await handleSessionsStoreGet(new Request('https://example.test/x'), id, { noAuth: true, history: new DaemonSessionHistory() } as never)).json() as { messages: { content: string }[] };
    return got.messages.map((m) => m.content);
  };
  try {
    return await withChat(async (open) => {
      const main = await open(), say = (text: string, signal?: AbortSignal) => runChatTurnAcp(main.connection, text, { sessionId: main.sessionId } as never, signal ? { signal } : {}).catch(() => null);
      // 1 · nothing runs: the line is saved at once
      await say('Q1'); const idle = await put(main.sessionId, 'side 1');
      const first = await kept(main.sessionId);
      // 2 · two lines during an answer, while the next question already waits behind it
      const second = say('Q2'); await wait(20); const third = say('Q3'); await wait(5);
      const during = [await put(main.sessionId, 'side 2'), await put(main.sessionId, 'side 3')];
      await second; await third;
      const both = await kept(main.sessionId);
      // 3 · the answer is stopped: the line is kept all the same
      const stop = new AbortController(), cut = say('Q4', stop.signal); await wait(20);
      await put(main.sessionId, 'side 4'); stop.abort(); await cut; await wait(20);
      return { idle, first, during, both, last: (await kept(main.sessionId)).at(-1) };
    }, {
      onAnswerEndsHandle: (handle) => { ends = handle; },
      runTurn: async (turn) => { // as the real turn engine: question and answer are saved together, at the end
        for (let i = 0; i < 20 && !turn.isAborted(); i++) await wait(5);
        await turn.push(`answer to ${turn.userText}`);
        history.append(turn.sessionId, [{ role: 'user', content: turn.userText }, { role: 'assistant', content: `answer to ${turn.userText}` }]);
      },
    });
  } finally {
    unwire();
    if (before === undefined) delete process.env.ELANOUS_SESSION_ROOT; else process.env.ELANOUS_SESSION_ROOT = before;
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIDE-ANSWER-KEEPS-ITS-PLACE',
  title: 'A side answer added while an answer is written stands below that answer after a restart',
  async run(ctx) {
    setDebugEnabled(false); // the scene runner reads its result from stdout
    const seen = await play(), one = ['Q1', 'answer to Q1', 'side 1'];
    const want = { idle: { ok: true }, first: one, during: [{ ok: true, waits: true }, { ok: true, waits: true }],
      both: [...one, 'Q2', 'answer to Q2', 'side 2', 'side 3', 'Q3', 'answer to Q3'], last: 'side 4' };
    ctx.recorder.event('side-answer.place', seen);
    return JSON.stringify(seen) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'side-answer-out-of-place', diff: JSON.stringify(seen) };
  },
}];
