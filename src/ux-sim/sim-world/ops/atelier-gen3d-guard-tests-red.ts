import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { meshyEngine } from '../../../kit/atelier-gen3d/meshy.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ATELIER-GEN3D-GUARD-TESTS-RED',
  title: 'Meshy seat download guards reject unsafe models',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('guard.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`);
    };
    for (const mode of ['declared', 'streamed', 'foreign', 'invalid', 'no-grant'] as const) {
      const folder = join(ctx.universeRoot, mode);
      await mkdir(folder, { recursive: true });
      const seatsPath = join(folder, 'seats.json');
      await writeFile(seatsPath, JSON.stringify({ seats: [{
        ...(mode === 'no-grant' ? {} : { grant: 'grant_0123456789ab' }),
        relay: 'https://relay.example.test', token: 'fixture-seat-token',
        jobs: ['image-to-3d-meshy'], until: '2027-01-01T00:00:00Z',
      }] }));
      let posts = 0, downloads = 0, stages = 0;
      let cancelled = false;
      let requestValid = false;
      const engine = meshyEngine({
        seatsPath, now: () => new Date('2026-12-14T00:00:00Z'), outPath: () => join(folder, 'quality.glb'),
        fetch: async (url, init) => {
          if (init?.method === 'POST') {
            posts++;
            requestValid = url === 'https://relay.example.test/v1/grant/run'
              && new Headers(init.headers).get('authorization') === 'Bearer fixture-seat-token'
              && init.body === '{"job":"image-to-3d-meshy","input":{"image_b64":"cGhvdG8="}}';
            if (!requestValid) return new Response('bad request', { status: 400 });
            return Response.json({ ok: true, output: { modelUrl: (mode === 'foreign' ? 'https://other.example.test' : 'https://relay.example.test') + '/v1/grant/files/run_meshy1' } });
          }
          downloads++;
          if (mode === 'invalid') return new Response('not a model');
          const chunk = new Uint8Array(1_000_000);
          const stream = new ReadableStream<Uint8Array>({ pull(c) { c.enqueue(chunk); }, cancel() { cancelled = true; } });
          return new Response(stream, { headers: mode === 'declared' ? { 'content-length': '9999999999' } : undefined });
        },
      });
      const result = await engine.generate(Buffer.from('photo'), { refHeightM: 1 }, {
        signal: new AbortController().signal, onStage: () => { stages++; },
      });
      check(`${mode} reason`, result.ok ? 'ok' : result.reason, mode === 'no-grant' ? 'connect' : 'provider');
      check(`${mode} relay`, [posts, requestValid], mode === 'no-grant' ? [0, false] : [1, true]);
      check(`${mode} downloads`, downloads, mode === 'foreign' || mode === 'no-grant' ? 0 : 1);
      check(`${mode} cancellation`, cancelled, mode === 'declared' || mode === 'streamed');
      check(`${mode} publication`, [stages, await readdir(folder)], [0, ['seats.json']]);
    }
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}];
