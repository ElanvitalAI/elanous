import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { photoCraftPolicy as policy } from './contract.js';
import { createEngineCache } from './engine-cache.js';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');

test('a failed fixed-URL download leaves the active verified executable and pointer intact', async () => {
  const root = await mkdtemp(join(tmpdir(), 'photocraft-cache-test-'));
  try {
    const signal = new AbortController().signal;
    const version = join(root, 'engines', 'photocraft', policy.version);
    const pinned = 'verified CLI';
    const asset = {
      executable: 'photocraft-cli', executable_sha256: hash(pinned),
      zip: 'pinned.zip', zip_sha256: hash('verified ZIP'),
    };
    const payload = join(version, 'bundle-verified', 'payload');
    const binary = join(payload, asset.executable);
    await mkdir(payload, { recursive: true });
    await writeFile(binary, pinned);
    await writeFile(join(version, 'current'), 'bundle-verified');
    const urls: string[] = [];
    const download = Object.assign(async (input: unknown) => {
      urls.push(String(input));
      return new Response('substituted ZIP');
    }, { preconnect: () => undefined });
    const cache = createEngineCache(root, asset, download);
    expect(await cache.executable(signal)).toBe(binary);
    await expect(cache.install(signal)).rejects.toMatchObject({ code: 'engine-integrity' });
    expect(urls).toEqual([`${policy.release_base}/v${policy.version}/${asset.zip}`]);
    expect(await readFile(join(version, 'current'), 'utf8')).toBe('bundle-verified');
    expect((await readdir(version)).sort()).toEqual(['bundle-verified', 'current']);
    expect(await cache.executable(signal)).toBe(binary);

    await writeFile(binary, 'different executable');
    await expect(cache.executable(signal)).rejects.toMatchObject({ code: 'engine-integrity' });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('an unmeasured platform executable cannot be downloaded or run', async () => {
  const asset = policy.assets['win32-arm64']!;
  const cache = createEngineCache(tmpdir(), asset);
  const signal = new AbortController().signal;
  await expect(cache.executable(signal)).rejects.toMatchObject({ code: 'engine-unavailable' });
  await expect(cache.install(signal)).rejects.toMatchObject({ code: 'engine-unavailable' });
});

test('Windows x64 has both measured hashes pinned', () => {
  expect(policy.assets['win32-x64']).toMatchObject({
    zip_sha256: '1ea07afe59fc0e750f3d6bc529fce1834fe36f7985e214e160e84cbe6300b5eb',
    executable_sha256: 'd8f8418cd896618dda44d313d6ab6deaf95a17c90aaedcbfacebf10b586f5849',
  });
});
