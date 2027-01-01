// The real store, the real listener of the service and the real door of the list. Made up: every word in the conversations, and an AI that answers one name.
import assert from 'node:assert/strict';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { handleSessionsStoreList, handleSessionsStorePatch, type SessionStoreCard } from '../../../nexus/api/sessions-store.js';
import { appendMessage, createSession, loadSession, type CreateSessionOpts, type SerializedMessage } from '../../../session/index.js';
import { wireChatNames } from '../../../session/name-chat.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ANSWERS: Record<string, string | null> = { 제주: '**제목: "제주 3일 여행 일정"**', 이사: '이사 준비로 해야 할 일들을 하나씩 차례대로 정리한 아주 긴 목록', 보험: null };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-SHORT-NAMES',
  title: 'After its first answer a conversation has a short name in the list; a name a person gave, a program\'s work and a list without a free brain stay as they were',
  async run(ctx) {
    const before = getElanousConfigDirOverride(); setElanousConfigDir(ctx.universeRoot);
    const headers = { authorization: 'Bearer scene', 'content-type': 'application/json' }, auth = { bearerToken: 'scene' }, asked: string[] = [], told: string[] = [];
    const say = (id: string, role: SerializedMessage['role'], content: string) => appendMessage(id, { role, content, ts: new Date().toISOString() });
    const chat = (opts: CreateSessionOpts, ...rows: readonly [SerializedMessage['role'], string][]) => { const { id } = createSession(opts); for (const [role, content] of rows) say(id, role, content); return id; };
    const names = async () => { const { sessions } = await (await handleSessionsStoreList(new Request('http://scene/v1/sessions/store', { headers }), auth)).json() as { sessions: SessionStoreCard[] }; return Object.fromEntries(sessions.map((card) => [card.id, card.title])); };
    const settled = () => new Promise((done) => setTimeout(done, 120));
    const off = wireChatNames((id) => told.push(id), async (prompt) => { asked.push(prompt); return ANSWERS[Object.keys(ANSWERS).find((word) => prompt.includes(word))!] ?? null; }, 20);
    try {
      const trip = chat({ source: 'pwa', origin: 'pwa' }, ['user', '안녕하세요 혹시 다음 달에 제주도로 사흘 정도 놀러 가려고 하는데 일정을 짜 줄 수 있어요?'], ['assistant', '첫날은 동쪽'], ['assistant', '둘째 날은 서쪽']);
      const move = chat({ source: 'pwa', origin: 'pwa' }, ['user', '이사 준비를 도와줘'], ['assistant', '상자부터 모읍니다']);
      const paid = chat({ source: 'pwa', origin: 'pwa' }, ['user', '보험 서류를 정리해 줘'], ['assistant', '네']);
      const given = chat({ source: 'pwa', origin: 'pwa' }, ['user', '제주 숙소를 찾아 줘']);
      assert.equal((await handleSessionsStorePatch(new Request(`http://scene/v1/sessions/store/${given}`, { method: 'PATCH', headers, body: JSON.stringify({ title: '우리 가족 숙소' }) }), given, auth)).status, 200);
      say(given, 'assistant', '세 곳을 찾았습니다');
      const program = chat({ source: 'cli', begunBy: 'program' }, ['user', '제주 folder'], ['assistant', 'done']);
      await settled();
      assert.deepEqual(await names(), { [trip]: '제주 3일 여행 일정', [move]: '이사 준비를 도와줘', [paid]: '보험 서류를 정리해 줘', [given]: '우리 가족 숙소' });
      assert.deepEqual(told, [trip], 'open lists hear of a new name');
      assert.equal(asked.length, 3, 'one question for each conversation whose name nobody gave');
      assert.match(loadSession(trip)!.meta.titleBefore!, /^안녕하세요 혹시/u);
      assert.equal(loadSession(program)!.meta.titleBefore, undefined);
      // Named once: what comes later changes nothing.
      say(trip, 'user', '제주 렌터카도 알려 줘'); say(trip, 'assistant', '두 곳이 있습니다'); await settled();
      assert.equal(asked.length, 3); assert.equal((await names())[trip], '제주 3일 여행 일정');
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.message : String(error)); }
    finally { off(); if (before) setElanousConfigDir(before); else resetElanousConfigDir(); }
  },
}];
