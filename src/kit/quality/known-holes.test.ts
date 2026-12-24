import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findKnownHoles, readLockedPackages } from './known-holes.js';

test('queries resolved versions and fails closed on bad answers', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'known-holes-'));
  const path = join(dir, 'bun.lock');
  try {
    writeFileSync(path, '{"packages":{"@scope/p":["@scope/p@1.2.3", "", {}],"nested/p":["p@2.0.0", "", {}]}}');
    expect(readLockedPackages(path)).toEqual([{ name: '@scope/p', version: '1.2.3' }, { name: 'p', version: '2.0.0' }]);
    let sent = '';
    const result = await findKnownHoles(path, async (_url, init) => { sent = String(init?.body); return Response.json({ results: [{ vulns: [{ id: 'GHSA-1' }, { id: 'GHSA-1' }] }, {}] }); });
    expect(sent).toBe('{"queries":[{"package":{"name":"@scope/p","ecosystem":"npm"},"version":"1.2.3"},{"package":{"name":"p","ecosystem":"npm"},"version":"2.0.0"}]}');
    expect(result).toEqual([{ id: 'GHSA-1', package: '@scope/p', version: '1.2.3' }]);
    for (const data of [{}, { results: [] }, { results: [{ vulns: [{ id: '' }] }, {}] }]) await expect(findKnownHoles(path, async () => Response.json(data))).rejects.toThrow();
    await expect(findKnownHoles(path, async () => { throw new Error('timeout'); })).rejects.toThrow('timeout');
    await expect(findKnownHoles(path, async () => new Response(''))).rejects.toThrow();
    await expect(findKnownHoles(path, async () => Response.json({ results: [{ status: 'unknown' }, {}] }))).rejects.toThrow('Invalid or incomplete OSV result');
    await expect(findKnownHoles(path, async () => Response.json({ results: [{ next_page_token: 'more' }, {}] }))).rejects.toThrow('incomplete');
    await expect(findKnownHoles(path, async () => new Response('broken\nline'))).rejects.toThrow();
    writeFileSync(path, '{"packages":{}}');
    await expect(findKnownHoles(path)).rejects.toThrow('no resolved packages');
    writeFileSync(path, '{"packages":{"x":["x@git+https://example.com/x"]}}');
    expect(() => readLockedPackages(path)).toThrow('Unsupported lock entry');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
