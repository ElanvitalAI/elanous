import { expect, test } from 'bun:test';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { downloadPavilionThree, type PavilionFetch } from './pavilion-three.js';

declare const fetch: PavilionFetch;

test('reports download and integrity failures and removes incomplete packages', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pavilion-three-test-'));
  try {
    const unavailable = (async () => { throw new Error('network refused'); }) as typeof fetch;
    await expect(downloadPavilionThree(root, unavailable)).rejects.toThrow('Could not prepare Three.js 0.170.0: network refused');
    const badArchive = (async () => new Response('not the pinned package')) as typeof fetch;
    await expect(downloadPavilionThree(root, badArchive)).rejects.toThrow('Could not prepare Three.js 0.170.0: SHA-512 checksum mismatch');
    const badStatus = (async () => new Response('', { status: 503, statusText: 'Unavailable' })) as typeof fetch;
    await expect(downloadPavilionThree(root, badStatus)).rejects.toThrow('Could not prepare Three.js 0.170.0: HTTP 503 Unavailable');
    expect(await readdir(root)).toEqual([]);
  } finally { await rm(root, { recursive: true, force: true }); }
});
