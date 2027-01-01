import { afterEach, expect, test } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import policy from './design-history-policy.json';
import { createDesignBoard, DESIGN_DEVICE_SPECS, type DesignBoard } from './design-model.js';
import { createDesignStore } from './design-store.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const project = () => { const root = mkdtempSync(join(tmpdir(), 'design-history-')); roots.push(root); return root; };
const board = (title: string, layers: DesignBoard['frames'][number]['layers'] = []): DesignBoard => createDesignBoard({ id: 'b', projectId: 'p', title,
  updatedAt: '2026-12-29T00:00:00.000Z', frames: [{ ...DESIGN_DEVICE_SPECS.web, id: 'f', title: 'F', stepId: null, layers }] });
const photo = (bytes: number) => ({ id: 'photo', name: 'Photo', kind: 'image' as const, tokenRefs: {}, imageSrc: `data:image/png;base64,iVBORw0KGgoA${randomBytes(bytes * 3).toString('base64')}` });
const step = (root: string, kind: 'undo' | 'redo') => createDesignStore({ projectRoot: root }).applyFlowEvent({ type: 'design.board.flow.requested', mutation: { kind, boardId: 'b' } }).board;
const past = (root: string) => join(root, '.elanous', 'design', 'history', 'b');
const namesOf = (root: string) => (JSON.parse(readFileSync(join(root, '.elanous/design/boards/b.json'), 'utf8')) as { history: { undo: unknown[]; redo: unknown[] } }).history;

test('a new picture at every step: the bytes are bounded, the newest steps stay, the last one always', () => {
  const root = project(), store = createDesignStore({ projectRoot: root }), made: DesignBoard[] = [];
  for (let n = 0; n < 12; n++) { made.push(board(`s${n}`, [photo(2 << 20)])); store.saveBoard(made[n]!); } // 8 MB each
  const bytes = readdirSync(past(root)).reduce((sum, name) => sum + statSync(join(past(root), name)).size, 0);
  expect(bytes).toBeLessThanOrEqual(policy.maxBytes);
  expect(namesOf(root).undo).toHaveLength(7);
  expect(step(root, 'undo')).toEqual(made[10]!);
  expect(step(root, 'undo')).toEqual(made[9]!);
  expect(step(root, 'redo')).toEqual(made[10]!);
});

test('the newest hundred steps stay; undo walks back to the oldest of them and redo comes back', () => {
  const root = project(), store = createDesignStore({ projectRoot: root });
  for (let n = 0; n <= policy.maxSteps + 10; n++) store.saveBoard(board(`s${n}`));
  const back = Array.from({ length: policy.maxSteps }, () => step(root, 'undo').title);
  expect(back).toEqual(Array.from({ length: policy.maxSteps }, (_, n) => `s${policy.maxSteps + 9 - n}`));
  expect(step(root, 'undo').title).toBe('s10');
  for (let n = 0; n < policy.maxSteps; n++) step(root, 'redo');
  expect(step(root, 'redo').title).toBe(`s${policy.maxSteps + 10}`);
});

test('a small file of an older version, also one an older version wrote into again, keeps every step', () => {
  const root = project(), store = createDesignStore({ projectRoot: root });
  mkdirSync(store.boardsDir, { recursive: true });
  writeFileSync(store.boardPath('b'), JSON.stringify({ ...board('s2'), history: { undo: [board('s0'), board('s1')], redo: [] } }, null, 2));
  store.saveBoard(board('s3'));
  const now = JSON.parse(readFileSync(store.boardPath('b'), 'utf8')) as { history: { undo: unknown[] } };
  writeFileSync(store.boardPath('b'), JSON.stringify({ ...board('s4'), history: { undo: [...now.history.undo, board('s3')], redo: [] } }, null, 2));
  expect([3, 2, 1, 0, 0].map(() => step(root, 'undo').title)).toEqual(['s3', 's2', 's1', 's0', 's0']);
  expect([1, 2, 3, 4].map(() => step(root, 'redo').title)).toEqual(['s1', 's2', 's3', 's4']);
});

test('words that look like the name of a part come back as they were', () => {
  const root = project(), store = createDesignStore({ projectRoot: root });
  const odd = board(`elanous-part:${'a'.repeat(64)}`, [{ id: 't', name: 'elanous-part:x', kind: 'text', tokenRefs: {}, text: 'elanous-part:' }, photo(20_000)]);
  store.saveBoard(odd); store.saveBoard(board('next'));
  expect(step(root, 'undo')).toEqual(odd);
});

test('only the board was copied, or a step file is broken: the board opens and stays, and new steps work', () => {
  const root = project(), store = createDesignStore({ projectRoot: root });
  for (const title of ['a', 'b', 'c']) store.saveBoard(board(title));
  rmSync(past(root), { recursive: true });
  expect(step(root, 'undo').title).toBe('c');
  store.saveBoard(board('d'));
  expect([step(root, 'undo').title, step(root, 'undo').title]).toEqual(['c', 'c']);
  for (const name of readdirSync(past(root))) writeFileSync(join(past(root), name), '{');
  expect(step(root, 'redo').title).toBe('c');
});

test('a deleted board takes its past along; a refused edit writes nothing', () => {
  const root = project(), store = createDesignStore({ projectRoot: root });
  store.saveBoard(board('a')); store.saveBoard(board('b'));
  expect(existsSync(past(root))).toBe(true);
  expect(() => store.saveBoard({ ...board('c'), frames: [{ id: 'broken' }] } as unknown as DesignBoard)).toThrow();
  expect(namesOf(root).undo).toHaveLength(1);
  expect(store.deleteBoard('b')).toBe(true);
  expect(existsSync(past(root))).toBe(false);
  expect(store.deleteBoard('b')).toBe(false);
});

test('two programs write at once: every board of both is the present one or an undo step; a lock left behind is taken over', async () => {
  const root = project(), store = createDesignStore({ projectRoot: root });
  store.saveBoard(board('start'));
  writeFileSync(`${past(root)}.lock`, '999999999 gone');
  const work = `const {createDesignStore}=await import(${JSON.stringify(join(import.meta.dir, 'design-store.ts'))});const s=createDesignStore({projectRoot:${JSON.stringify(root)}});
    const b=s.loadBoard('b');for(let n=0;n<30;n++)s.saveBoard({...b,title:process.env.WHO+n});`;
  const both = ['x', 'y'].map(who => Bun.spawn([process.execPath, '-e', work], { env: { ...process.env, WHO: who }, stderr: 'pipe' }));
  expect(await Promise.all(both.map(one => one.exited))).toEqual([0, 0]);
  const titles = [store.loadBoard('b')!.title];
  for (let n = 0; n < 60; n++) titles.push(step(root, 'undo').title);
  expect(titles.at(-1)).toBe('start');
  expect(titles.slice(0, -1).sort()).toEqual(['x', 'y'].flatMap(who => Array.from({ length: 30 }, (_, n) => who + n)).sort());
  expect(existsSync(`${past(root)}.lock`)).toBe(false);
}, 60_000);
