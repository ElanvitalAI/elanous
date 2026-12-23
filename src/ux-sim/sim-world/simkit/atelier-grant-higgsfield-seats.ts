import assert from 'node:assert/strict';
import { join } from 'node:path';
import raw from '../../../../graphs/policies/compute-grant.yaml';
import { GrantFiles } from '../../../kit/compute-grant/files.js';
import { parseGrantPolicy } from '../../../kit/compute-grant/policy.js';
import { higgsfieldAdapter } from '../../../kit/compute-grant/providers.js';
import { makeGrantRelay, type GrantAuditRow } from '../../../kit/compute-grant/relay.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import type { SimWorldScenario } from '../types.js';

const job = 'image-to-video-higgsfield';
const image = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
const key = 'synthetic-instructor-video-credential';
const base = 'https://provider.test';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ATELIER-GRANT-HIGGSFIELD-SEATS',
  title: 'A seat turns one render into one video for $0.40',
  async run(ctx) {
    const policy = parseGrantPolicy(raw);
    const store = new GrantStore(join(ctx.universeRoot, 'video.db'));
    try {
      // Leave room for repeat purchases so only the seat cap can stop them.
      const grant = store.createGrant({
        label: 'Studio', provider: 'higgsfield', secretRef: 'fixture', allow: [job],
        budgetMicros: 2_000_000, perSeatMicros: 1_000_000, expiresAt: '2099-01-01T00:00:00Z',
        runsPerHour: 10, concurrent: 2,
      });
      const { code } = store.share(grant.id, 2, null);
      const a = store.redeem(code, 'video-install-a', 'A');
      const b = store.redeem(code, 'video-install-b', 'B');
      assert(a.ok && b.ok);
      const audit: GrantAuditRow[] = [];
      const calls: string[] = [];
      const holds: number[] = [];
      let reject = false;
      const adapter = higgsfieldAdapter({ apiBase: base, fetch: async (url, init) => {
        const path = new URL(url).pathname;
        calls.push(init.method + ' ' + path);
        const auth = new Headers(init.headers).get('authorization');
        assert(path === '/put' ? auth === null : auth === 'Key ' + key);
        if (path === '/files/generate-upload-url') {
          holds.push(store.committed(grant.id));
          return Response.json({ upload_url: base + '/put', public_url: base + '/render' });
        }
        if (path === '/put' && init.body instanceof Blob) {
          assert.equal(Buffer.from(await init.body.arrayBuffer()).toString('base64'), image);
          return new Response(null);
        }
        if (path === '/minimax/h3-highspeed/image-to-video') {
          const payload = JSON.parse(String(init.body));
          assert.equal(payload.image_url, base + '/render');
          if (reject) return Response.json({ message: key }, { status: 422 });
          return Response.json({ status: 'queued', request_id: 'tour', status_url: base + '/requests/tour/status' });
        }
        if (path === '/requests/tour/status') {
          return Response.json({ status: 'completed', video: { url: base + '/movie' }, debug: key });
        }
        throw new Error('Unexpected video request');
      } });
      const files = new GrantFiles(store.db, ctx.universeRoot, () => policy.files, { fetch: async url => {
        calls.push('copy');
        assert.equal(url, base + '/movie');
        return new Response('tour bytes');
      } });
      const relay = makeGrantRelay({
        store, files, policy: () => policy, adapters: { higgsfield: adapter },
        peer: () => 'fixture', keyFor: async () => key, record: row => audit.push(row),
      });
      async function run(token: string, seconds = 10) {
        const headers = { authorization: 'Bearer ' + token };
        const response = await relay.handle(new Request('https://relay.test/v1/grant/run', {
          method: 'POST', headers, body: JSON.stringify({ job, input: { image_b64: image, prompt: 'Pan left', seconds } }),
        }));
        const body = await response.json() as { output?: { videoUrl: string; format: string }; cost?: string; error?: { code: string } };
        assert(!JSON.stringify([body, audit, [...response.headers]]).includes(key));
        if (body.error) return body.error.code;
        assert.equal(body.output?.format, 'mp4');
        assert(body.output.videoUrl.startsWith('https://relay.test/v1/grant/files/'));
        const file = await relay.handle(new Request(body.output.videoUrl, { headers }));
        assert.equal(await file.text(), 'tour bytes');
        return body.cost;
      }

      const submit = ['POST /files/generate-upload-url', 'PUT /put', 'POST /minimax/h3-highspeed/image-to-video'];
      const success = [...submit, 'GET /requests/tour/status', 'copy'];
      assert.equal(await run('invalid'), 'unknown-seat');
      assert.equal(await run(a.token), '$0.40');
      assert.equal(await run(a.token), 'seat-cap-reached');
      assert.deepEqual(calls, success);
      reject = true;
      assert.equal(await run(b.token), 'run-failed');
      assert.equal(store.committed(grant.id), 400_000);
      reject = false;
      assert.equal(await run(b.token, 4), '$0.40');
      store.revokeGrant(grant.id);
      assert.equal(await run(a.token), 'grant-revoked');
      assert.deepEqual(calls, [...success, ...submit, ...success]);
      assert.deepEqual(holds, [400_000, 800_000, 800_000]);
      const ledger = store.db.query('SELECT kind, delta_micros FROM compute_grant_ledger ORDER BY rowid').values();
      const paid = [['hold', -400_000], ['settle', -400_000], ['release', 0]];
      assert.deepEqual(ledger, [...paid, ['hold', -400_000], ['settle', 0], ['release', 400_000], ...paid]);
      ctx.recorder.event('grant.video', { calls, holds, ledger });
      return { ok: true };
    } finally {
      store.close();
    }
  },
}];
