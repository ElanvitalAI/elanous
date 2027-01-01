import { expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleDesignDocs } from './design-docs';

test('versions returns only versions and preserves per-path refusals', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'doc-versions-'));
  try {
    await writeFile(join(folder, 'a.md'), 'one');
    const where = { resolveRepository: () => ({ repoRoot: folder, repoSource: 'project' as const }) };
    const ask = (paths: unknown) => handleDesignDocs(new Request('http://localhost/v1/design/docs?action=versions', {
      method: 'POST', body: JSON.stringify({ paths }),
    }), where);
    const first = await (await ask(['a.md', 'missing.md', '../outside.md'])).json() as { versions: { path: string; version?: string; reason?: string }[] };
    expect(first.versions[0]?.version).toBeTruthy();
    expect(first.versions[1]).toEqual({ path: 'missing.md', reason: 'gone' });
    expect(first.versions[2]).toEqual({ path: '../outside.md', reason: 'outside' });
    expect(first.versions[0]).toEqual({ path: 'a.md', version: first.versions[0]?.version });
    await writeFile(join(folder, 'a.md'), 'one\ntwo');
    const second = await (await ask(['a.md'])).json() as typeof first;
    expect(second.versions[0]?.version).not.toBe(first.versions[0]?.version);
    expect((await ask([42])).status).toBe(400);
  } finally { await rm(folder, { recursive: true, force: true }); }
});
