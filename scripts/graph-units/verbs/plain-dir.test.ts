import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { changedDocs, folderSnapshot, parsePlainVerdict, plainDraft, plainGate, plainReview, plainWorkdir, type PlainContext } from './plain-dir.js';

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'plain-dir-')); dirs.push(d); mkdirSync(join(d, 'w')); return d; };
const ctxFor = (d: string, extra: Record<string, unknown> = {}): PlainContext =>
  ({ graphId: 'verb-make-doc', runId: 'r', nodeId: 'document-draft', input: { ask: 'a', context: { workdir: join(d, 'w'), artifacts: join(d, 'a'), ...extra } }, outputs: {} });

test('a worktree keeps the code path · a plain workdir is the plain path', () => {
  const d = tmp();
  expect(plainWorkdir(ctxFor(d))).toBe(join(d, 'w'));
  expect(plainWorkdir({ input: { context: { workdir: join(d, 'w'), worktree: '/x' } }, outputs: {} })).toBeNull();
  expect(plainWorkdir({ input: { context: { workdir: join(d, 'w') } }, outputs: { prepare: { worktree: '/x' } } })).toBeNull();
  expect(() => plainWorkdir({ input: { context: { workdir: 'rel' } }, outputs: {} })).toThrow('absolute');
});

test('the folder snapshot finds changed documents without git and skips the artifacts dir', () => {
  const d = tmp(); const w = join(d, 'w');
  writeFileSync(join(w, 'old.md'), 'x');
  const before = folderSnapshot(w, [join(w, 'artifacts')]);
  writeFileSync(join(w, 'old.md'), 'y'); writeFileSync(join(w, 'new.md'), 'z'); writeFileSync(join(w, 'data.json'), '{}');
  mkdirSync(join(w, 'artifacts')); writeFileSync(join(w, 'artifacts', 'skip.md'), 'k');
  expect(changedDocs(before, folderSnapshot(w, [join(w, 'artifacts')]))).toEqual(['new.md', 'old.md']);
});

test('maker → handoff → gate ready → review pass · no document = failed', async () => {
  const d = tmp();
  const made = await plainDraft(ctxFor(d), 'Write', { brain: async (_p, cwd) => { writeFileSync(join(cwd, 'b.md'), '# b'); return { ok: true, reply: 'ok' }; } });
  expect(made.outcome).toBe('done');
  const handoff = (made.evidence as { handoff: string }).handoff;
  const vctx = { input: { context: { workdir: join(d, 'w'), handoff_in: handoff } }, outputs: {} };
  expect(plainGate(vctx).outcome).toBe('pass');
  const r = await plainReview(vctx, 'Write', { brain: async () => ({ ok: true, reply: '{"verdict":"pass","must-fix":[],"summary":"ok"}' }) });
  expect(r.outcome).toBe('pass');
  const none = await plainDraft(ctxFor(d), 'Write', { brain: async () => ({ ok: true, reply: 'nothing' }) });
  expect(none.outcome).toBe('failed');
});

test('no handoff → rework · a rework handoff wins over the maker one · verdict parse', () => {
  const d = tmp();
  expect(plainGate({ input: { context: { workdir: join(d, 'w') } }, outputs: {} }).outcome).toBe('rework');
  expect(plainGate({ input: { context: { workdir: join(d, 'w'), handoff_in: '/nope/handoff.json' } }, outputs: {} }).outcome).toBe('rework');
  expect(parsePlainVerdict('x\n{"verdict":"fail","must-fix":["add a title"],"summary":"s"}')).toEqual({ verdict: 'fail', mustFix: ['add a title'], summary: 's' });
  expect(parsePlainVerdict('no json')).toBeNull();
});

test('cleanup', () => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
