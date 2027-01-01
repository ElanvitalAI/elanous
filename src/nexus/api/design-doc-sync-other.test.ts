import { expect, test } from 'bun:test';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleDesignDocs } from './design-docs.js';

test('choosing the other version keeps its bytes active and puts the original away', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'docs-other-'));
  const other = 'plan (다른 컴퓨터 2026-12-23).md';
  const where = { resolveRepository: () => ({ repoRoot: folder, repoSource: 'project' as const }) };
  try {
    await writeFile(join(folder, 'plan.md'), 'first\r\n');
    await writeFile(join(folder, other), 'second\n');
    const read = async (path: string) => await (await handleDesignDocs(new Request(`http://localhost/v1/design/docs?path=${encodeURIComponent(path)}`), where)).json() as { version: string };
    const first = await read('plan.md'), second = await read(other);
    const choose = (originalVersion: string) => handleDesignDocs(new Request('http://localhost/v1/design/docs?path=plan.md&action=pair-choose', { method: 'POST', body: JSON.stringify({ choice: 'other', other, originalVersion, otherVersion: second.version }) }), where);
    expect((await choose('stale')).status).toBe(409);
    expect(await readFile(join(folder, 'plan.md'), 'utf8')).toBe('first\r\n');
    expect((await choose(first.version)).status).toBe(200);
    expect(await readFile(join(folder, 'plan.md'), 'utf8')).toBe('second\n');
    const folders = await readdir(join(folder, 'put-away'));
    expect(folders).toHaveLength(1);
    expect(await readFile(join(folder, 'put-away', folders[0]!, 'plan.md'), 'utf8')).toBe('first\r\n');
    expect((await choose(first.version)).status).toBe(409);
  } finally { await rm(folder, { recursive: true, force: true }); }
});
