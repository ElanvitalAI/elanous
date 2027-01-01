import { spyOn } from 'bun:test';
import * as coreTurn from '../../../core-turn/run-core-turn.js';
import * as usable from '../../../llm/usable-llm.js';
import { NoLlmProviderAvailableError } from '../../../llm.js';
import { createDaemonRunTurn, DaemonSessionHistory } from '../../../boot/daemon-runtime.js';
import { makeSessionStoreReadThrough, wireDaemonHistoryToStore } from '../../../nexus/api/session-history-mirror.js';
import { SessionStore } from '../../../session/session-store.js';
import { sessionRoot, loadSession } from '../../../session/index.js';
import { write, recover } from '../../../acp/half-answer.js';
import type { AcpTurnContext } from '../../../acp/server.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-NO-AI-ANSWER-STAYS', title: 'A disconnected AI notice survives a restart',
  brainPath: { door: 'real', network: 'scripted', provider: 'scripted' },
  async run(ctx) {
    const old = process.env.XDG_DATA_HOME;
    process.env.XDG_DATA_HOME = ctx.universeRoot;
    const store = new SessionStore(sessionRoot());
    const history = () => { const h = new DaemonSessionHistory({ readThrough: makeSessionStoreReadThrough(store) }); wireDaemonHistoryToStore(h, store); return h; };
    const sessionId = `elanous-session-synthetic-${ctx.seed}-${ctx.engine}`;
    let disconnected = true;
    let sent = '';
    const route = spyOn(usable, 'resolveUsableLlm').mockImplementation(() => ({ usable: false, via: 'none', why: 'synthetic' }));
    const brain = spyOn(coreTurn, 'runCoreTurn').mockImplementation(async turn => {
      if (disconnected) throw new NoLlmProviderAvailableError();
      sent = JSON.stringify(turn.messages);
      turn.callbacks?.onTurnComplete?.([{ role: 'assistant', content: 'Synthetic response' }]);
      return {} as never;
    });
    const noop = async () => {};
    const say = async (h: DaemonSessionHistory, text: string) => createDaemonRunTurn(h, { tools: 'chat', toolCwd: ctx.universeRoot })({ sessionId, cwd: ctx.universeRoot, codexArgs: [], userText: text, promptBlocks: [{ type: 'text', text }], isAborted: () => false, push: noop, pushWithMeta: noop, pushToolCall: noop, pushToolResult: noop, pushSessionUpdate: noop, pushUsage: noop, requestApproval: async () => 'allow-once' } as unknown as AcpTurnContext);
    const fail = (line: string) => simWorldFailure(line, line);
    try {
      const first = history();
      await say(first, 'Synthetic question one');
      await say(first, 'Synthetic question two');
      const rows = store.load(sessionId)?.messages ?? [];
      if (rows.filter(r => r.content === 'Synthetic question one').length !== 1 || rows.filter(r => r.content === 'Synthetic question two').length !== 1) return fail('U1 questions missing');
      const notices = rows.filter(r => r.chatNotice);
      if (notices.length !== 2 || !notices.every(r => r.content.includes('No AI is connected yet') && r.content.includes('[Connect an AI](/app/setup/)'))) return fail('C1 E2 notices missing or duplicated');
      if (notices.some(r => r.halfAnswer || r.replyFinal !== true)) return fail('C1 notice appears interrupted');
      disconnected = false;
      await say(history(), 'Synthetic follow up');
      if (sent.includes('No AI is connected yet')) return fail('C2 notice sent to model');
      const cut = `elanous-session-cut-${ctx.seed}-${ctx.engine}`;
      store.appendById(cut, { role: 'user', content: 'Synthetic interrupted question', ts: '2026-01-01T00:00:00.000Z' });
      write(cut, 'synthetic-turn', { startedAt: '2026-01-01T00:00:00.000Z', text: 'Synthetic partial', tools: [] });
      recover(cut);
      if (!loadSession(cut)?.messages.some(r => r.content === 'Synthetic partial' && r.halfAnswer)) return fail('E1 interrupted answer missing');
      return { ok: true };
    } finally { brain.mockRestore(); route.mockRestore(); if (old === undefined) delete process.env.XDG_DATA_HOME; else process.env.XDG_DATA_HOME = old; }
  },
}];
