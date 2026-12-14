import { expect, test } from 'bun:test';
import {
  bytesToBase64,
  formatSize,
  loadKnowledgeAside,
  removeEntry,
  searchKnowledge,
  statusLabel,
  totalsLine,
  uploadFile,
} from './project-knowledge';

test('labels and totals are plain English', () => {
  expect(statusLabel('indexed')).toBe('Indexed');
  expect(statusLabel('too-large')).toBe('Too large');
  expect(formatSize(512)).toBe('512 B');
  expect(formatSize(2048)).toBe('2 KB');
  expect(formatSize(3 * 1024 * 1024)).toBe('3.0 MB');
  expect(totalsLine({ totals: { files: 0, chunks: 0, bytes: 0 } })).toBe('No knowledge files yet.'); // 출처: 내부 문서 `DESKTOP-APP` — fixture value, not a bound
  expect(totalsLine({ totals: { files: 1, chunks: 1, bytes: 100 } })).toBe('1 file · 1 passage · 100 B'); // 출처: 내부 문서 `DESKTOP-APP` — fixture value, not a bound
  expect(totalsLine({ totals: { files: 3, chunks: 12, bytes: 4096 } })).toBe('3 files · 12 passages · 4 KB'); // 출처: 내부 문서 `DESKTOP-APP` — fixture value, not a bound
});

test('uploads send the file name and base64 bytes; an oversized file never leaves the browser', async () => {
  expect(bytesToBase64(new TextEncoder().encode('hello'))).toBe('aGVsbG8=');
  const calls: Array<{ path: string; init?: RequestInit }> = [];
  const fetcher = async (path: string, init?: RequestInit): Promise<Response> => {
    calls.push({ path, ...(init ? { init } : {}) });
    return new Response(JSON.stringify({ instructions: '', entries: [], totals: { files: 1, chunks: 1, bytes: 5 }, limits: {} }), // 출처: 내부 문서 `DESKTOP-APP` — fixture value, not a bound
      { status: 201, headers: { 'content-type': 'application/json' } });
  };
  const file = { name: 'notes.md', size: 5, arrayBuffer: async () => new TextEncoder().encode('hello').buffer as ArrayBuffer }; // 출처: 내부 문서 `DESKTOP-APP` — fixture value, not a bound
  await uploadFile(fetcher, 'p-1', file, 100, '100 B');
  expect(calls[0]!.path).toBe('/v1/projects/p-1/knowledge/files');
  expect(JSON.parse(String(calls[0]!.init!.body))).toEqual({ name: 'notes.md', contentBase64: 'aGVsbG8=' });

  await expect(uploadFile(fetcher, 'p-1', { ...file, size: 101 }, 100, '100 B')).rejects.toThrow('notes.md is larger than 100 B.'); // 출처: 내부 문서 `DESKTOP-APP` — fixture value, not a bound
  expect(calls.length).toBe(1);
});

test('server errors surface their English message', async () => {
  const fetcher = async (): Promise<Response> => new Response(JSON.stringify({ error: 'Knowledge file not found.' }),
    { status: 404, headers: { 'content-type': 'application/json' } });
  await expect(removeEntry(fetcher, 'p-1', 'abc')).rejects.toThrow('Knowledge file not found.');
  const ok = async (path: string): Promise<Response> => {
    expect(path).toBe('/v1/projects/p-1/knowledge/search?q=soup%20recipe');
    return new Response(JSON.stringify({ hits: [{ n: 1, name: 'soup.md', locator: 'line 1', text: 'x', citation: 'soup.md · line 1', matchedBy: 'both' }] }));
  };
  expect((await searchKnowledge(ok, 'p-1', 'soup recipe'))[0]!.citation).toBe('soup.md · line 1');
});

test('aside requests the read-only inventory for the encoded project and surfaces guard responses', async () => {
  const view = { instructions: '', entries: [], contextFiles: [] };
  expect(await loadKnowledgeAside(async (path, init) => {
    expect(path).toBe('/v1/projects/project%2Fone/knowledge?include=context');
    expect(init).toBeUndefined();
    return Response.json(view);
  }, 'project/one')).toEqual(view);

  await expect(loadKnowledgeAside(async () => Response.json({ error: 'Project not found.' }, { status: 404 }), 'unknown'))
    .rejects.toThrow('Project not found.');
  await expect(loadKnowledgeAside(async () => Response.json({ error: 'Unauthorized' }, { status: 401 }), 'private'))
    .rejects.toThrow('Unauthorized');
  await expect(loadKnowledgeAside(async () => new Response(null), 'offline')).rejects.toThrow('Unexpected response.');
  await expect(loadKnowledgeAside(async () => Response.json({ instructions: '', entries: [] }), 'old'))
    .rejects.toThrow('Unexpected project knowledge response.');
});
