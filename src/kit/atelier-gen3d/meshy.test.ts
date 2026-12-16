import { expect, test } from 'bun:test';
import * as registry from './registry.js';

import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pack from '../../../graphs/policies/booth-studio-gen3d.yaml';
import { meshyDownloadMaxBytes } from './meshy.js';

test('the gen3d registry exposes the Meshy engine', () => {
  expect(Reflect.get(registry, 'meshyEngine')).toBeFunction();
});

test.each(['declared oversize', 'streamed oversize', 'foreign origin', 'invalid GLB'])(
  'rejects %s without publishing an asset',
  async mode => {
    const folder = await mkdtemp(join(tmpdir(), 'meshy-test-'));
    try {
      const relay = 'https://relay.example.test';
      const seatsPath = join(folder, 'seats.json');
      await writeFile(seatsPath, JSON.stringify({ seats: [{
        grant: 'grant_0123456789ab', relay, token: 'fixture-seat-token', jobs: [pack.meshy.seat_job], until: '2027-01-01T00:00:00Z',
      }] }));
      let downloads = 0;
      let cancelled = false;
      const engine = registry.meshyEngine({
        seatsPath, now: () => new Date('2026-12-14T00:00:00Z'),
        outPath: () => join(folder, 'quality.glb'),
        fetch: async (url, init) => {
          if (init?.method === 'POST') return Response.json({ ok: true, output: {
            modelUrl: (mode === 'foreign origin' ? 'https://other.example.test' : relay)
              + pack.meshy.relay_files_prefix + 'run_meshy1',
          } });
          downloads++;
          if (mode === 'invalid GLB') return new Response('not a model');
          const chunk = new Uint8Array(1_000_000);
          const stream = new ReadableStream<Uint8Array>({
            pull(controller) { controller.enqueue(chunk); },
            cancel() { cancelled = true; },
          });
          const headers = mode === 'declared oversize'
            ? { 'content-length': String(meshyDownloadMaxBytes + 1) } : undefined;
          return new Response(stream, { headers });
        },
      });
      let stages = 0;
      const result = await engine.generate(Buffer.from('photo'), { refHeightM: 1 }, {
        signal: new AbortController().signal, onStage: () => { stages++; },
      });
      expect(result).toMatchObject({ ok: false, reason: 'provider' });
      expect(downloads).toBe(mode === 'foreign origin' ? 0 : 1);
      expect(cancelled).toBe(mode.endsWith('oversize'));
      expect(stages).toBe(0);
      expect(await readdir(folder)).toEqual(['seats.json']);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  },
);

test('a seat allowing only another job leaves Meshy unavailable', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'meshy-test-'));
  try {
    const seatsPath = join(folder, 'seats.json');
    await writeFile(seatsPath, JSON.stringify({ seats: [{ grant: 'grant_0123456789ab', jobs: ['image-to-3d'], until: '2027-01-01T00:00:00Z' }] }));
    const opts = { seatsPath, now: () => new Date('2026-12-14T00:00:00Z'), outPath: () => join(folder, 'quality.glb') };
    expect(await registry.meshyEngine(opts).availability(opts)).toEqual({
      ok: false, need: 'code', line: 'status.gen3dConnect',
    });
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
