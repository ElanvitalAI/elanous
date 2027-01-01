import { expect, test } from 'bun:test';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleDesignDocs } from './design-docs.js';

test('choosing the original moves the other bytes into put-away and refuses a retry', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'design-pairs-'));
  const other = 'plan (다른 컴퓨터 2026-12-23).md';
  const where = { resolveRepository: () => ({ repoRoot: folder, repoSource: 'project' as const }) };
  try {
    await writeFile(join(folder, 'plan.md'), 'first\r\n');
    await writeFile(join(folder, other), 'second\n');
    const read = async (path: string) => await (await handleDesignDocs(new Request(`http://localhost/v1/design/docs?path=${encodeURIComponent(path)}`), where)).json() as { version: string };
    const first = await read('plan.md'), second = await read(other);
    const choose = (version: string) => handleDesignDocs(new Request('http://localhost/v1/design/docs?path=plan.md&action=pair-choose', { method: 'POST', body: JSON.stringify({ choice: 'this', other, originalVersion: first.version, otherVersion: version }) }), where);
    expect((await choose('stale')).status).toBe(409);
    expect(await readFile(join(folder, other), 'utf8')).toBe('second\n');
    expect((await choose(second.version)).status).toBe(200);
    expect(await readFile(join(folder, 'plan.md'), 'utf8')).toBe('first\r\n');
    const folders = await readdir(join(folder, 'put-away'));
    expect(folders).toHaveLength(1);
    expect(await readFile(join(folder, 'put-away', folders[0]!, other), 'utf8')).toBe('second\n');
    expect((await choose(second.version)).status).toBe(409);
  } finally { await rm(folder, { recursive: true, force: true }); }
});

test('keeping both removes the pair mark across reads without changing either file', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'design-pairs-'));
  const other = 'plan (다른 컴퓨터 2026-12-23).md';
  const where = { resolveRepository: () => ({ repoRoot: folder, repoSource: 'project' as const }) };
  try {
    await writeFile(join(folder, 'plan.md'), 'first\r\n');
    await writeFile(join(folder, other), 'second\n');
    const read = async (path: string) => await (await handleDesignDocs(new Request(`http://localhost/v1/design/docs?path=${encodeURIComponent(path)}`), where)).json() as { version: string };
    const first = await read('plan.md'), second = await read(other);
    const request = () => handleDesignDocs(new Request('http://localhost/v1/design/docs?path=plan.md&action=pair-choose', { method: 'POST', body: JSON.stringify({ choice: 'both', other, originalVersion: first.version, otherVersion: second.version }) }), where);
    expect((await request()).status).toBe(200);
    expect((await request()).status).toBe(409);
    const listing = await (await handleDesignDocs(new Request('http://localhost/v1/design/docs'), where)).json() as { files: { path: string; syncPair?: string }[] };
    expect(listing.files.find(file => file.path === 'plan.md')?.syncPair).toBeUndefined();
    expect(listing.files.find(file => file.path === other)?.syncPair).toBeUndefined();
    expect(await readFile(join(folder, 'plan.md'), 'utf8')).toBe('first\r\n');
    expect(await readFile(join(folder, other), 'utf8')).toBe('second\n');
  } finally { await rm(folder, { recursive: true, force: true }); }
});

test('the document list identifies a kept-both pair without changing either file', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'design-pairs-'));
  try {
    await writeFile(join(folder, 'plan.md'), 'first\r\n');
    await writeFile(join(folder, 'plan (다른 컴퓨터 2026-12-23).md'), 'second\n');
    await writeFile(join(folder, 'unrelated.md'), 'third');
    const where = { resolveRepository: () => ({ repoRoot: folder, repoSource: 'project' as const }) };
    const response = await handleDesignDocs(new Request('http://localhost/v1/design/docs'), where);
    const result = await response.json() as { files: { path: string; syncPair?: string }[] };
    expect(result.files.find(row => row.path === 'plan.md')?.syncPair).toBe('plan (다른 컴퓨터 2026-12-23).md');
    expect(result.files.find(row => row.path === 'plan (다른 컴퓨터 2026-12-23).md')?.syncPair).toBe('plan.md');
    expect(result.files.find(row => row.path === 'unrelated.md')?.syncPair).toBeUndefined();
    expect(await readFile(join(folder, 'plan.md'), 'utf8')).toBe('first\r\n');
    expect(await readFile(join(folder, 'plan (다른 컴퓨터 2026-12-23).md'), 'utf8')).toBe('second\n');
    await writeFile(join(folder, 'plan (다른 컴퓨터 2026-12-24).md'), 'third version');
    const ambiguous = await (await handleDesignDocs(new Request('http://localhost/v1/design/docs'), where)).json() as { files: { path: string; syncPair?: string }[] };
    expect(ambiguous.files.find(row => row.path === 'plan.md')?.syncPair).toBeUndefined();
    expect(ambiguous.files.find(row => row.path === 'plan (다른 컴퓨터 2026-12-23).md')?.syncPair).toBeUndefined();
  } finally { await rm(folder, { recursive: true, force: true }); }
});
