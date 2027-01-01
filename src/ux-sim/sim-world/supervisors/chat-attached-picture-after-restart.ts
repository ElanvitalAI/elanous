import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { readFileSync, rmSync, unlinkSync } from 'node:fs';
import { dirname } from 'node:path';
import { routeRequest } from '../../../nexus/api/http-server.js';
import { saveAttachmentBlob, resolveAttachmentPath } from '../../../boot/attachment-store.js';
import { observeDeletedPicture } from '../../../../apps/pwa/src/lib/attachment-picture-sim.js';
import { SessionStore } from '../../../session/session-store.js';
import { DaemonSessionHistory } from '../../../boot/daemon-runtime.js';
import { appendUserPromptBlocksAndBuildMessages } from '../../../boot/daemon-history-helper.js';
import { wireDaemonHistoryToStore } from '../../../nexus/api/session-history-mirror.js';
import { restorableChatMessages } from '../../../../apps/pwa/src/lib/session-restore.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-ATTACHED-PICTURE-AFTER-RESTART',
  title: 'Saved chat images survive reopening',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'attachments');
    const saved = await saveAttachmentBlob({ blob: new Blob(['picture bytes'], { type: 'image/png' }), filename: 'photo.png', baseDir: dir });
    assert.equal(saved.ok, true);
    if (!saved.ok) throw new Error('attachment save failed');
    // The handler resolves the production attachment directory, not the isolated
    // directory used by the older persistence checks. Exercise it with its own input.
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/a9sAAAAASUVORK5CYII=', 'base64');
    const routed = await saveAttachmentBlob({ blob: new Blob([png], { type: 'image/png' }), filename: 'route-photo.png' });
    assert.equal(routed.ok, true);
    if (!routed.ok) throw new Error('route attachment save failed');
    try {
      const token = 'scene-attachment-token';
      const get = async () => {
        const req = new Request(`http://127.0.0.1/v1/attachments/${routed.entry.id}`, { headers: { authorization: `Bearer ${token}` } });
        const response = await routeRequest(req, { metaApi: { bearerToken: token } } as never, {} as never, null, { get: () => undefined } as never);
        assert.ok(response, 'attachment route returns a response');
        return response;
      };
      const present = await get();
      assert.equal(present.status, 200, `attachment route: expected 200 before deletion, observed ${present.status}`);
      assert.equal(present.headers.get('content-type'), 'image/png', 'attachment route serves a PNG');
      assert.deepEqual(Buffer.from(await present.arrayBuffer()), png, 'attachment route returns the saved bytes');
      unlinkSync(routed.entry.path);
      const missing = await get();
      assert.equal(missing.status, 404, 'attachment route reports deletion');
      assert.deepEqual(await missing.json(), { error: 'not_found' }, 'attachment route identifies the missing file');
    } finally {
      rmSync(dirname(routed.entry.path), { recursive: true, force: true });
    }
    const store = new SessionStore(join(ctx.universeRoot, 'sessions'));
    const history = new DaemonSessionHistory();
    const off = wireDaemonHistoryToStore(history, store);
    try {
      appendUserPromptBlocksAndBuildMessages(history, 'elanous-session-picture', [
        { type: 'text', text: 'Look' },
        { type: 'image', data: 'aGVsbG8=', mimeType: 'image/png', uri: new URL(`file://${saved.entry.path}`).href },
      ]);
    } finally { off(); }
    const reopened = new SessionStore(join(ctx.universeRoot, 'sessions')).load('elanous-session-picture');
    assert.ok(reopened);
    const messages = restorableChatMessages(reopened.messages, 0, { baseUrl: 'http://daemon.test' });
    assert.deepEqual(messages[0]?.blocks, [
      { kind: 'text', text: 'Look' },
      { kind: 'image', src: `http://daemon.test/v1/attachments/${saved.entry.id}`, mediaType: 'image/*', alt: 'photo.png', attachment: true },
    ], 'saved image is restored instead of length text');
    const block = messages[0]!.blocks![1]!;
    assert.equal(block.kind, 'image');
    if (block.kind !== 'image') throw new Error('missing image');
    const path = resolveAttachmentPath(saved.entry.id, dir);
    assert.ok(path);
    assert.equal(readFileSync(path, 'utf8'), 'picture bytes', 'original attachment bytes survive reopening');
    const originalFetch = globalThis.fetch;
    globalThis.fetch = Object.assign(async () => {
      const found = resolveAttachmentPath(saved.entry.id, dir);
      return found ? new Response(readFileSync(found)) : Response.json({ error: 'not_found' }, { status: 404 });
    }, { preconnect: originalFetch.preconnect });
    try {
      const observed = await observeDeletedPicture(block, () => unlinkSync(path));
      assert.equal(observed.src, `http://daemon.test/v1/attachments/${saved.entry.id}`);
      assert.equal(observed.error, 'photo.png — File not found.', 'deleted file names the file and reason');
    } finally { globalThis.fetch = originalFetch; }
    ctx.recorder.event('picture.restored-and-deleted', { count: messages.length });
    return { ok: true };
  },
}];
