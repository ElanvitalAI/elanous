import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { selectTourEngine } from '../../../../apps/desktop/src/booth-studio/booth-studio-window.js';
import { generateTour, tourPolicy } from '../../../../apps/desktop/src/booth-studio/tour-video.js';
import { createStudioEntryRunner, parseStudioEntryArgs, serveStudioStdio } from '../../../../apps/desktop/src/studio-mcp/entry.js';
import raw from '../../../../graphs/policies/compute-grant.yaml';
import { redeemCode, seatsFile } from '../../../kit/compute-grant/client.js';
import { GrantFiles } from '../../../kit/compute-grant/files.js';
import { holdMicros, parseGrantPolicy } from '../../../kit/compute-grant/policy.js';
import { higgsfieldAdapter } from '../../../kit/compute-grant/providers.js';
import { makeGrantRelay } from '../../../kit/compute-grant/relay.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import { loadHiggsfieldPolicy } from '../../../kit/higgsfield/auth.js';
import { createSeatVideoRunner } from '../../../kit/studio-mcp/runner-video.js';
import type { SimWorldScenario } from '../types.js';

const policy = parseGrantPolicy(raw);
const api = loadHiggsfieldPolicy();
const job = policy.jobs[tourPolicy.seatJob]!;
const render = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
const movie = Buffer.from('000000146674797069736f6d0000000069736f6d', 'hex');

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'ATELIER-STUDIO-MCP-VIDEO',
  title: 'Class video through studio stdio and the tour engine',
  async run({ universeRoot, recorder }) {
    await mkdir(universeRoot, { recursive: true });
    const root = await mkdtemp(join(universeRoot, 'studio-video-'));
    const store = new GrantStore(':memory:');
    try {
      const durations: number[] = [];
      const status = api.statusPrefix + 'tour' + api.statusSuffix;
      let providerCalls = 0;
      const adapter = higgsfieldAdapter({ fetch: async (url, init) => {
        providerCalls++;
        const path = new URL(url).pathname;
        if (path === api.uploadPath) return Response.json({ upload_url: api.apiBase + '/put', public_url: api.apiBase + '/render' });
        if (path === '/put') return new Response(null);
        if (path === api.video.path) {
          durations.push(JSON.parse(String(init.body)).duration);
          return Response.json({ request_id: 'tour', status: 'queued', status_url: api.apiBase + status });
        }
        if (path === status) return Response.json({ status: 'completed', video: { url: api.apiBase + '/movie' } });
        throw new Error('unexpected provider call');
      } });
      for (const video of [{ durations: [5, 6] }, { durations: [] }]) {
        const message = `compute-grant policy: job ${job.id} durations includes unsupported ${job.provider} length 4`;
        assert.throws(() => parseGrantPolicy({ jobs: { [job.id]: {
          provider: job.provider, usd_per_run: job.usdPerRun, usd_per_second: job.usdPerSecond, durations: [4, 6],
        } } }, () => video), { message });
        assert.equal(providerCalls, 0);
        recorder.event('studio-mcp.video.refused', { providerDurations: video.durations, message, providerCalls });
      }
      const files = new GrantFiles(store.db, root, () => policy.files, { fetch: async url => {
        assert.equal(url, api.apiBase + '/movie');
        return new Response(movie);
      } });
      const relay = makeGrantRelay({ store, files, policy: () => policy, adapters: { higgsfield: adapter },
        keyFor: async () => 'fixture-video-key', peer: () => 'fixture', record: () => {} });
      const fetch = (url: string, init?: RequestInit) => relay.handle(new Request(url, init));
      const grant = store.createGrant({
        label: 'NURION', provider: job.provider, secretRef: 'fixture', allow: [tourPolicy.seatJob],
        budgetMicros: holdMicros(job) * 4, perSeatMicros: holdMicros(job) * 2, expiresAt: '2099-01-01T00:00:00Z',
        runsPerHour: policy.defaults.runsPerSeatPerHour, concurrent: policy.defaults.concurrentPerSeat,
      });
      const { code } = store.share(grant.id, 2, null);
      const redeem = async (install: string) => {
        const seatsPath = seatsFile(join(root, install));
        const result = await redeemCode(code, { relay: 'https://relay.test', install, name: 'NURION', seatsPath, fetch });
        assert.equal(result.ok, true);
        return seatsPath;
      };
      const { seatsPaths } = parseStudioEntryArgs(['--seats', await redeem('fixture-codex-video')]);
      await writeFile(join(root, 'render.png'), render);
      const call = (id: number) => JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call',
        params: { name: 'video', arguments: { image_path: 'render.png' } } }) + '\n';
      let replies = '';
      await serveStudioStdio(Readable.from([call(1), call(2)]), new Writable({
        write(data, _, done) { replies += data; done(); },
      }), { cwd: root, locale: 'ko', runner: createStudioEntryRunner(seatsPaths, { fetch }),
        videoRunner: createSeatVideoRunner({ seatsPaths, fetch }) });
      const [first, second] = replies.trim().split('\n').map(line => JSON.parse(line).result.structuredContent);
      assert.deepEqual(await readFile(first.mp4_path), movie);
      assert.equal(second.code, 'seat-cap-reached');
      assert.match(second.message, /이 좌석의 영상 1건을 이미 썼어요/);
      // A fresh seat lets the screen generate after the Codex seat has used its allowance.
      const engine = selectTourEngine(undefined, await redeem('fixture-screen-video'), fetch);
      const tour = await generateTour({ requested: tourPolicy.defaultSeconds, resolve: async () => engine?.(root),
        renders: [{ view: tourPolicy.startViews[0]!, data: new Blob([new Uint8Array(render)], { type: tourPolicy.imageType }) }] });
      assert.ok(tour.status === 'ready');
      assert.equal(tour.engine, 'seat');
      assert.equal(tour.seconds, 10);
      assert.deepEqual(await readFile(tour.output), movie);
      assert.deepEqual(durations, [10, 10]);
      recorder.event('studio-mcp.video', { durations, refusal: second.code, engine: tour.engine, requested: tourPolicy.defaultSeconds });
      return { ok: true };
    } finally {
      store.close();
      await rm(root, { recursive: true, force: true });
    }
  },
}];
