import { randomUUID } from 'node:crypto';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { handleSessionsStoreFork, handleSessionsStoreGet, handleSessionsStoreList } from '../../../nexus/api/sessions-store.js';
import { appendMessage, createSession } from '../../../session/index.js';
import { saidWith } from '../../../share/shared-thing.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHATS-NEVER-TRAVELS',
  title: 'A chat leaves with secrets masked and files only named',
  async run(ctx) {
    const before = getElanousConfigDirOverride();
    setElanousConfigDir(ctx.universeRoot);
    try {
      const key = 'sk-' + randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '');
      const split = 'sk-' + randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '');
      const halfway = Math.floor(split.length / 2);
      const fileBody = `private-${randomUUID()}`;
      const chat = createSession({ origin: 'pwa', title: `Example ${key}` });
      const add = (content: string) => appendMessage(chat.id, { role: 'user', content, ts: new Date().toISOString() });
      add(saidWith(`Hello ${key}`, [{ kind: 'file', title: 'report.txt', text: fileBody }]));
      add(split.slice(0, halfway)); add(split.slice(halfway));
      const opts = { noAuth: true } as const;
      const list = await handleSessionsStoreList(new Request('http://scene/v1/sessions/store'), opts).text();
      const read = async (id: string) => handleSessionsStoreGet(new Request(`http://scene/v1/sessions/store/${id}`), id, opts).text();
      const copy = await read(chat.id);
      const response = await handleSessionsStoreFork(new Request('http://scene/fork', { method: 'POST' }), chat.id, opts);
      const fork = await response.json() as { id?: string };
      const continued = fork.id ? await read(fork.id) : '';
      const checks: Array<[string, boolean]> = [
        ['list masks the title', !list.includes(key)],
        ['read masks the key', !copy.includes(key)],
        ['read names the file', copy.includes('report.txt')],
        ['read omits file contents', !copy.includes(fileBody)],
        ['read masks both split halves', !copy.includes(split.slice(0, halfway)) && !copy.includes(split.slice(halfway))],
        ['fork succeeded', response.ok && !!fork.id],
        ['fork read masks the key', !!continued && !continued.includes(key)],
        ['fork read names the file', continued.includes('report.txt')],
        ['fork read omits file contents', !!continued && !continued.includes(fileBody)],
        ['fork read masks both split halves', !!continued && !continued.includes(split.slice(0, halfway)) && !continued.includes(split.slice(halfway))],
      ];
      const failures = checks.filter(([, passed]) => !passed).map(([name]) => `${name}: expected true, observed false`);
      return failures.length ? simWorldFailure(failures.join('; ')) : { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.message : String(error));
    } finally {
      if (before) setElanousConfigDir(before); else resetElanousConfigDir();
    }
  },
}];
