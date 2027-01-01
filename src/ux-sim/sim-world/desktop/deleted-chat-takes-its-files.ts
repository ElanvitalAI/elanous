// DELETED-CHAT-TAKES-ITS-FILES — two chats were given one file. The first is deleted: the other still has it. The second is deleted:
// the file is gone from both shelves. A file that went on to the seats with a request stays when its chat is deleted. And of the uploads of 31 days ago the one this service took in and nobody names goes; one it did
// not take in (an old chat from before the marks, a second profile of this computer) stays.
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { keptShelf, noteTaken, sweepAttachments } from '../../../boot/attachment-keep.js';
import { defaultAttachmentBaseDir, saveAttachmentBlob } from '../../../boot/attachment-store.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { handleExecRequests } from '../../../nexus/api/exec-requests.js';
import { appendMessage, createSession, deleteSession, sessionFile, sessionRoot } from '../../../session/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DELETED-CHAT-TAKES-ITS-FILES',
  title: 'A deleted chat takes its uploads along, unless another chat uses them',
  async run(ctx) {
    ctx.readProduct('src/boot/attachment-keep.ts');
    ctx.readProduct('src/boot/attachment-store.ts');
    const before = process.env.ELANOUS_SESSION_ROOT, failures: string[] = [];
    process.env.ELANOUS_SESSION_ROOT = join(ctx.universeRoot, 'sessions');
    const saved = await saveAttachmentBlob({ blob: new Blob(['fruit,count\napple,7\n'], { type: 'text/csv' }), filename: 'fruit.csv' });
    if (!saved.ok) return simWorldFailure(`the upload failed: ${saved.reason}`);
    const { id, path } = saved.entry, shelf = keptShelf(sessionRoot());
    let asked: string | undefined;
    try {
      const store = join(ctx.universeRoot, 'uploads'), then = new Date(Date.now() - 31 * 24 * 3600_000);
      for (const name of ['att-aaaaaaaa-0001', 'att-aaaaaaaa-0002']) {
        mkdirSync(join(store, name), { recursive: true }); writeFileSync(join(store, name, 'a.txt'), name);
        utimesSync(join(store, name, 'a.txt'), then, then); utimesSync(join(store, name), then, then);
      }
      // The chat as it was written before the marks: only its line, no mark.
      const oldChat = createSession({ source: 'pwa' } as never).id;
      appendFileSync(sessionFile(oldChat), `${JSON.stringify({ role: 'user', content: '[attached] /tmp/elanous-attachments/att-aaaaaaaa-0002/a.txt', ts: '2026-11-28T00:00:00.000Z' })}\n`);
      noteTaken(shelf, 'att-aaaaaaaa-0001');
      const removed = sweepAttachments(shelf, store);
      if (removed !== 1 || existsSync(join(store, 'att-aaaaaaaa-0001'))) failures.push(`the sweep removed ${removed}, expected the one nobody uses`);
      if (!existsSync(join(store, 'att-aaaaaaaa-0002', 'a.txt'))) failures.push('the sweep took the picture of an old chat');

      noteTaken(shelf, id);
      const chats = [0, 1].map(() => createSession({ source: 'pwa' } as never).id);
      for (const chat of chats) appendMessage(chat, { role: 'user', content: `[attached] ${path}\nlook`, ts: '2026-12-29T00:00:00.000Z' });
      deleteSession(chats[0]!);
      if (!existsSync(path) || !readFileSync(path, 'utf8').includes('apple') || !existsSync(join(shelf, id))) failures.push('the other chat lost the file');
      deleteSession(chats[1]!);
      if (existsSync(path)) failures.push('the first upload stayed after the last chat was deleted');
      if (existsSync(join(shelf, id))) failures.push('the kept copy stayed after the last chat was deleted');

      // The request goes in by its own door, then the chat that also had the file is deleted.
      const sent = await saveAttachmentBlob({ blob: new Blob(['offer,3\n'], { type: 'text/csv' }), filename: 'offer.csv' });
      if (!sent.ok) return simWorldFailure(`the upload failed: ${sent.reason}`);
      asked = sent.entry.id;
      noteTaken(shelf, asked);
      const chat = createSession({ source: 'pwa' } as never).id;
      appendMessage(chat, { role: 'user', content: `[attached] ${sent.entry.path}`, ts: '2026-12-30T00:00:00.000Z' });
      const requests = new ExecRequestStore(ctx.universeRoot);
      const runner = new ExecRequestRunner({ store: requests, root: ctx.universeRoot, graphs: async () => [], plan: async () => [] });
      const answer = await handleExecRequests(new Request('http://localhost/v1/exec-requests', { method: 'POST', body: JSON.stringify({ text: 'check it', attachments: [{ name: 'offer', path: sent.entry.path }] }) }), runner);
      const request = await answer.json() as { id?: string };
      deleteSession(chat);
      const given = request.id ? requests.get(request.id)?.attachments?.[0]?.path : undefined;
      if (!given || !existsSync(given) || !readFileSync(given, 'utf8').includes('offer')) failures.push(`the seats cannot read the file of a deleted chat: ${answer.status}`);
    } finally {
      if (before === undefined) delete process.env.ELANOUS_SESSION_ROOT; else process.env.ELANOUS_SESSION_ROOT = before;
      rmSync(join(defaultAttachmentBaseDir(), id), { recursive: true, force: true });
      if (asked) rmSync(join(defaultAttachmentBaseDir(), asked), { recursive: true, force: true });
    }
    return failures.length ? simWorldFailure(failures.join('; ')) : { ok: true };
  },
}];
