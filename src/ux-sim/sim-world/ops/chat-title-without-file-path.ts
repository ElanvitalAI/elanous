import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { handleSessionsStoreList } from '../../../nexus/api/sessions-store.js';
import { appendMessage, createSession } from '../../../session/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-TITLE-WITHOUT-FILE-PATH',
  title: 'A chat with a file shows the person’s words',
  async run(ctx) {
    const before = getElanousConfigDirOverride();
    setElanousConfigDir(ctx.universeRoot);
    try {
      const chat = createSession({ source: 'pwa', origin: 'pwa', title: '[attached] C:\\tmp\\report.pdf' });
      appendMessage(chat.id, { role: 'user', content: '[attached] C:\\tmp\\report.pdf\nSummarize this report', ts: '2026-12-25T00:00:00.000Z' });
      const response = handleSessionsStoreList(new Request('http://localhost/v1/sessions/store', { headers: { authorization: 'Bearer scene' } }), { bearerToken: 'scene' } as never);
      if (!response.ok) return simWorldFailure(`list failed: ${response.status}`);
      const body = await response.json() as { sessions: Array<{ id: string; title: string }> };
      const title = body.sessions.find((row) => row.id === chat.id)?.title;
      ctx.recorder.event('chat.attachment-title', { title });
      return title === 'Summarize this report' ? { ok: true } : simWorldFailure(`expected person’s words; got ${JSON.stringify(title)}`);
    } finally {
      if (before) setElanousConfigDir(before); else resetElanousConfigDir();
    }
  },
}];
