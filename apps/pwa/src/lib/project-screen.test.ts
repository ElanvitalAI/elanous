import { describe, expect, test } from 'bun:test';
import { addContextFile, addContextFiles, addFilesLine, loadProjectContext, readList, projectConversations, projectOrgans, projectOutputs, projectScreenRoute, readRows, type ContextReadView } from './project-screen';

const reads: ContextReadView[] = [
  { at: '2026-12-07T10:02:00.000Z', by: 'organ', ref: 'booth-studio', files: ['CONTEXT-INDEX.md'], evidence: ['Read: CONTEXT-INDEX.md'] },
  { at: '2026-12-07T10:01:00.000Z', by: 'chat', ref: 'chat-1', files: ['context/brief.md'], evidence: ['Read: context/brief.md'] },
  { at: '2026-12-07T10:00:00.000Z', by: 'organ', ref: 'old-organ', files: ['context/brief.md'], evidence: ['Read: context/brief.md'] },
  { at: '2026-12-07T09:59:00.000Z', by: 'organ', ref: 'booth-studio', files: ['context/brief.md'], evidence: ['Read: context/brief.md'] },
];

describe('project screen', () => {
  test('conversations of the project only, newest first', () => {
    const sessions = [
      { id: 'a', projectId: 'p1', updatedAt: '2026-12-07T08:00:00.000Z' },
      { id: 'b', projectId: 'p2', updatedAt: '2026-12-07T09:00:00.000Z' },
      { id: 'c', projectId: 'p1', updatedAt: '2026-12-07T10:00:00.000Z' },
      { id: 'd', updatedAt: '2026-12-07T11:00:00.000Z' },
    ];
    expect(projectConversations(sessions, 'p1').map((s) => s.id)).toEqual(['c', 'a']);
  });

  test('organs = those the receptor saw read this project · running first · an organ the list does not name = unknown', () => {
    const organs = [
      { organ: 'booth-studio', title: 'Booth studio', dissolved: false, lastAt: '2026-12-07T10:03:00.000Z' },
      { organ: 'old-organ', title: 'Old', dissolved: true, lastAt: '2026-12-07T10:00:30.000Z' },
      { organ: 'elsewhere', title: 'Elsewhere', dissolved: false, lastAt: '2026-12-07T10:05:00.000Z' },
    ];
    expect(projectOrgans(reads, organs)).toEqual([
      { organ: 'booth-studio', title: 'Booth studio', state: 'running', lastAt: '2026-12-07T10:03:00.000Z' },
      { organ: 'old-organ', title: 'Old', state: 'finished', lastAt: '2026-12-07T10:00:30.000Z' },
    ]);
    expect(projectOrgans(reads, organs.slice(1)).map((o) => `${o.organ}:${o.state}`)).toEqual(['old-organ:finished', 'booth-studio:unknown']);
    expect(projectOrgans(reads, null).map((o) => o.state)).toEqual(['unknown', 'unknown']);
  });

  test('read rows name the reader by title', () => {
    expect(readRows(reads.slice(0, 2), (id) => (id === 'chat-1' ? 'Booth questions' : null), () => null).map((r) => [r.who, r.evidence])).toEqual([
      ['Organ · booth-studio', ['Read: CONTEXT-INDEX.md']],
      ['Chat · Booth questions', ['Read: context/brief.md']],
    ]);
  });

  test('outputs: each once, newest first', () => {
    expect(projectOutputs([[{ id: 'x', at: '2026-12-07T10:00:00.000Z' }, { id: 'y', at: '2026-12-07T11:00:00.000Z' }], [{ id: 'x', at: '2026-12-07T10:00:00.000Z' }]]).map((a) => a.id)).toEqual(['y', 'x']);
  });

  test('an older daemon without the context API hides the parts · a refusal is said in one line · a big file never leaves', async () => {
    const asked: string[] = [];
    const reply = (status: number, body: unknown) => async (path: string, init?: RequestInit) => { asked.push(`${init?.method ?? 'GET'} ${path}`); return new Response(JSON.stringify(body), { status }); };
    expect(await loadProjectContext(reply(404, { error: 'Not found.' }), 'p1')).toBeNull();
    await expect(loadProjectContext(reply(400, { error: 'Bad policy.' }), 'p1')).rejects.toThrow('Bad policy.');
    await expect(loadProjectContext(reply(409, { error: 'Conflict here.' }), 'p1')).rejects.toThrow('Conflict here.');
    const big = { name: 'huge.pdf', size: 30, arrayBuffer: async () => new ArrayBuffer(30) };
    await expect(addContextFile(reply(201, {}), 'p1', big, 10, '10 B')).rejects.toThrow('huge.pdf is larger than 10 B.');
    expect(asked).toEqual(['GET /v1/projects/p1/context', 'GET /v1/projects/p1/context', 'GET /v1/projects/p1/context']);
    expect(projectScreenRoute('p 1')).toBe('/app/project/?id=p%201');
  });

  test('adding several files: a refusal stops the rest and is said with what was already added', async () => {
    const tried: string[] = [];
    const result = await addContextFiles([{ name: 'a.md' }, { name: 'b.md' }, { name: 'c.md' }], async (f) => {
      tried.push(f.name);
      if (f.name === 'b.md') throw new Error('context/b.md is already in this project.');
    });
    expect(tried).toEqual(['a.md', 'b.md']);
    expect(addFilesLine(result)).toEqual({ kind: 'error', text: 'Added a.md to the context folder. context/b.md is already in this project.' });
    expect(addFilesLine({ added: ['a.md', 'b.md'], failed: null })).toEqual({ kind: 'info', text: 'Added 2 files to the context folder.' });
  });

  test('a list that cannot be read is an error line, never an empty list', async () => {
    expect(await readList(async () => new Response('{}', { status: 500 }), '/v1/organs', 'the Elan organs')).toEqual({ ok: false, error: 'Could not read the Elan organs (500).' });
    expect(await readList(async () => { throw new Error('down'); }, '/v1/organs', 'the Elan organs')).toEqual({ ok: false, error: 'Could not read the Elan organs. Check the connection to Elanous.' });
    expect(await readList(async () => new Response('{"organs":[]}', { status: 200 }), '/v1/organs', 'x')).toEqual({ ok: true, value: { organs: [] } });
  });
});
