import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DaemonToolSurface } from '../boot/daemon-tools/types.js';
import { createDesignStore } from './design-store.js';
import { withDesignChange, type DesignChangeDeps } from './design-change-tool.js';
import { drawingChangeFromOutput, sharedDrawings, type Drawing } from './drawing-change.js';

const own: Drawing[] = [{ id: 'b1', title: 'Spring cover' }, { id: 'b2', title: 'Autumn cover' }];
async function ask(deps: Partial<DesignChangeDeps>, args: Record<string, unknown>) {
  const asked: unknown[] = [];
  const surface = withDesignChange({ kind: 'x', specs: [], dispatch: async () => 'inner' } as unknown as DaemonToolSurface, { line: undefined, shared: () => [], own: () => own, approve: async (a) => { asked.push(a); return false; }, ...deps });
  const call = (name: string, a: Record<string, unknown>) => surface.dispatch(name, a, { signal: new AbortController().signal } as never) as Promise<{ code?: string }>;
  return { asked, first: await call('design_change', args), again: await call('design_change', args), other: await call('Read', {}) };
}

test('what the person did not name or share is asked first, once, with the words that would be used', async () => {
  const unnamed = await ask({ line: 'make it calmer' }, { drawing: 'b2' });
  expect(unnamed.asked).toEqual([{ drawing: 'Autumn cover', change: 'make it calmer' }]);
  expect([unnamed.first.code, unnamed.again.code, unnamed.other as unknown]).toEqual(['not-approved', 'not-approved', 'inner']);
  // Another drawing than the one shared, words the person did not say, and nobody there: each is asked.
  expect((await ask({ line: 'make it calmer', shared: () => [own[0]!] }, { drawing: 'b2' })).asked).toHaveLength(1);
  expect((await ask({ line: 'do that', shared: () => [own[0]!] }, { detail: 'paint it red' })).asked).toEqual([{ drawing: 'Spring cover', change: 'do that\npaint it red' }]);
  expect((await ask({ shared: () => [own[0]!] }, { drawing: 'b1', detail: 'paint it red' })).asked).toHaveLength(1);
});

test('several could be meant: nothing is changed and nothing is asked, the bot asks which one', async () => {
  const two = await ask({ line: 'make it calmer', shared: () => own }, {});
  expect(two.first).toMatchObject({ code: 'which', drawings: own });
  expect(two.asked).toEqual([]);
});

test('a shared design is read by its address; a changed drawing is read from any wrapping of the result', () => {
  expect(sharedDrawings([{ kind: 'design', title: 'A', href: '/design/studio?board=b1&project=p' }, { kind: 'design', title: 'B', href: 'https://evil.example/design/studio?board=b2' }, { kind: 'file', title: 'C' }] as never)).toEqual([{ id: 'b1', title: 'A', project: 'p' }]);
  const drawing = { board: 'b1', title: 'A', revision: 'r1' };
  expect(drawingChangeFromOutput('mcp__daemon__design_change', [{ type: 'text', text: JSON.stringify({ ok: true, drawing }) }])).toEqual(drawing);
  expect(drawingChangeFromOutput('Read', { drawing })).toBeNull();
  expect(drawingChangeFromOutput('design_change', { drawing: { ...drawing, made: true } })).toEqual({ ...drawing, made: true });
});

test('a new drawing nobody asked for is asked first by its name; no other drawing is meant by it', async () => {
  const machine = await ask({ shared: () => [own[0]!] }, { drawing: 'new', name: ' Yoga  app ', detail: 'the first screen' });
  expect(machine.asked).toEqual([{ drawing: 'Yoga app', change: 'the first screen' }]);
  expect(machine.first.code).toBe('not-approved');
  expect((await ask({}, { drawing: 'new' })).first.code).toBe('what');
});

test('the whole way: the person asks, the tool makes the document, the played brain draws one screen, the card knows it is new', async () => {
  const repoRoot = mkdtempSync(join(tmpdir(), 'design-new-')), changes: unknown[] = [];
  try {
    const got = await ask({ line: '디자인으로 요가 앱 첫 화면을 그려 줘', own: () => [], onChanged: (change) => { changes.push(change); }, boards: { resolveRepository: () => ({ repoRoot, repoSource: 'config' }),
      askEdit: async (_system, user) => { expect(user).toContain('요가 앱 첫 화면'); return JSON.stringify({ say: '요가 앱 첫 화면을 그렸습니다.', ops: [{ op: 'add-frame', id: 'home', title: '첫 화면', width: 390, height: 844, layers: [{ id: 'hi', text: '오늘의 수업' }] }] }); } } }, { drawing: 'new', name: '요가 앱' });
    expect(got.asked).toEqual([]);
    expect(got.first).toMatchObject({ ok: true, said: '요가 앱 첫 화면을 그렸습니다.' });
    expect(got.again.code).toBe('once');
    const card = drawingChangeFromOutput('design_change', got.first)!, boards = createDesignStore({ projectRoot: repoRoot }).listBoards();
    expect(card).toMatchObject({ title: '요가 앱', frame: 'home', made: true });
    expect(changes).toEqual([card]);
    expect(boards.map((b) => [b.id, b.title])).toEqual([[card.board, '요가 앱']]);
    expect(createDesignStore({ projectRoot: repoRoot }).loadBoard(card.board)!.frames.map((f) => [f.id, f.layers.length])).toEqual([['home', 1]]);
  } finally { rmSync(repoRoot, { recursive: true, force: true }); }
});

test('a sketch of the person becomes a clean new drawing: the brain is told to keep what is there; without a sketch no document is made', async () => {
  const repoRoot = mkdtempSync(join(tmpdir(), 'design-sketch-')), wishes: string[] = [];
  const boards = { resolveRepository: () => ({ repoRoot, repoSource: 'config' }), askEdit: async (_system: string, user: string) => { wishes.push(user);
    return JSON.stringify({ say: '정리했습니다.', ops: [{ op: 'add-frame', id: 'flow', title: '흐름', width: 1440, height: 900, layers: [{ id: 'a', text: '주문' }] }] }); } } as never;
  const page = { type: 'image' as const, mediaType: 'image/png' as const, base64: 'AA==' };
  try {
    const none = await ask({ line: '깔끔하게 그려 줘', own: () => [], boards, sketch: async () => [] }, { drawing: 'new', name: '흐름', sketch: true });
    expect(none.first.code).toBe('no-sketch');
    expect(createDesignStore({ projectRoot: repoRoot }).listBoards()).toEqual([]);
    const made = await ask({ line: '깔끔하게 그려 줘', own: () => [], boards, sketch: async () => [page] }, { drawing: 'new', name: '흐름', sketch: true, detail: '주문에서 결제로 가는 화살표 하나' });
    expect(made.asked).toEqual([]);
    expect(made.first).toMatchObject({ ok: true, drawing: { title: '흐름', made: true } });
    expect(wishes.at(-1)).toContain('주문에서 결제로'); expect(wishes.at(-1)).toContain('add nothing that is not there');
    // Another new drawing in the same talk is not made from the sketch.
    await ask({ line: '디자인으로 새 시안 그려 줘', own: () => [], boards, sketch: async () => { throw new Error('not asked for'); } }, { drawing: 'new', name: '새 시안' });
    expect(wishes.at(-1)).not.toContain('sketch');
  } finally { rmSync(repoRoot, { recursive: true, force: true }); }
});
