// SAVED-THINGS — the ways out of an idea: what is said is what the card shows, and a failure is a failure.
import { expect, test } from 'bun:test';
import type { DaemonClient } from './daemon-client';
import { ideaText, ideaToDesign, wentHref } from './saved-ideas';
import type { SavedPiece } from './saved-client';

const idea = { title: '그릇 표', body: '손님이 헤매지 않아요.\n\n**첫걸음** 표를 그려요.' } as SavedPiece;
const design = (answers: { status: number; body: unknown }[]) => { const said: Record<string, unknown>[] = []; return { said, client: { fetchResponse: async (_path: string, init: RequestInit) => { said.push(JSON.parse(String(init.body)) as Record<string, unknown>); const one = answers.shift()!; return Response.json(one.body, { status: one.status }); } } as unknown as DaemonClient }; };

test('an idea leaves in its own words, and each way has its place', () => {
  expect(ideaText(idea)).toBe('그릇 표\n\n손님이 헤매지 않아요.\n\n첫걸음 표를 그려요.');
  expect([wentHref({ way: 'design', ref: 'b1' }), wentHref({ way: 'build', ref: 'r 1' }), wentHref({ way: 'chat', ref: 'c' })]).toEqual(['/design/board?id=b1', '/work?organ=r%201', '/chat']);
});
test('Design: drawn; empty without an AI; a real refusal is thrown', async () => {
  const drawn = design([{ status: 200, body: { ok: true, board: { id: 'b1' } } }]);
  expect(await ideaToDesign(drawn.client, idea)).toEqual({ id: 'b1', empty: false });
  expect(drawn.said[0]!.prompt).toBe(ideaText(idea));
  expect(await ideaToDesign(design([{ status: 503, body: { ok: false, reason: 'no-llm' } }, { status: 200, body: { ok: true, board: { id: 'b2' } } }]).client, idea)).toEqual({ id: 'b2', empty: true });
  await expect(ideaToDesign(design([{ status: 409, body: { ok: false, reason: 'no-directory' } }]).client, idea)).rejects.toThrow('no-directory');
});
