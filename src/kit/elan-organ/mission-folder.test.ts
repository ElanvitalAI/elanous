// ELAN-STAGE-LIVE-RUN — the mission wrapper of a live organ run: folder copy · copilot checks on the files · daemon feed.
import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CopilotCheck } from '../../copilot/event-schema.js';
import { folderName, missionEmit, stageFeed } from './mission-folder.js';

const dir = mkdtempSync(join(tmpdir(), 'mission-folder-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

type L = { v: 1; seq: number; at: string; organ: string; gen: number; type: string; [k: string]: unknown };
const line = (seq: number, type: string, f: Record<string, unknown> = {}): L => ({ v: 1, seq, at: '2026-12-06T08:30:00.000Z', organ: 'lecture-prep', gen: 1, type, ...f });

test('folderName keeps the file name and suffixes a clash', () => {
  expect(folderName('/a/b/notice-email.md', new Set())).toBe('notice-email.md');
  expect(folderName('/a/b/notice-email.md', new Set(['notice-email.md']))).toBe('notice-email-2.md');
  expect(folderName('/a/b/README', new Set(['README', 'README-2']))).toBe('README-3');
});

test('artifacts land in the folder (a rework version of the same artifact replaces it) · checks run on the files · one line per change', async () => {
  const body1 = join(dir, 'body1'); const body2 = join(dir, 'body2'); const folder = join(dir, 'package');
  mkdirSync(body1, { recursive: true }); mkdirSync(body2, { recursive: true });
  writeFileSync(join(body1, 'notice-email.md'), 'draft without the date');
  writeFileSync(join(body2, 'notice-email.md'), '일시: 2027-01-04 10:00');
  const check: CopilotCheck = { id: 'notice.file', kind: 'file', path: 'notice-email.md', contains: '2027-01-04' };
  let runs = 0;
  const runCheck = async (c: CopilotCheck, f: string) => {
    runs += 1;
    const text = readFileSync(join(f, (c as { path: string }).path), 'utf8');
    return { check: c.id, ok: text.includes('2027-01-04'), detail: text.includes('2027-01-04') ? 'has the date' : 'no date' };
  };
  const out: L[] = []; const fed: Record<string, unknown>[] = [];
  const m = missionEmit<L>((l) => out.push(l), { folder, checks: [{ unit: 'notice', checks: [check] }], runCheck, feed: { push: (l) => fed.push({ ...l }), flush: async () => ({ posted: fed.length, backlog: 0 }) } });
  m.emit(line(1, 'goal.received'));
  m.emit(line(2, 'artifact.produced', { node: 'notice', artifact: { id: 'notice.email', kind: 'doc', title: 'Notice', url: join(body1, 'notice-email.md') } }));
  m.emit(line(3, 'node.failed', { node: 'notice' }));
  await m.settle();
  m.emit(line(4, 'artifact.produced', { node: 'notice', artifact: { id: 'notice.email', kind: 'doc', title: 'Notice v2', url: join(body2, 'notice-email.md') } }));
  m.emit(line(5, 'node.done', { node: 'notice' }));
  const s = await m.settle();
  // goal.received → checks.declared with the copilot check's words
  expect(out[1]).toMatchObject({ type: 'checks.declared', folder, checks: [{ id: 'notice.file', part: 'notice', kind: 'file', label: 'notice-email.md contains «2027-01-04»' }] });
  // the shelf url is folder-relative and the rework replaced the file (no notice-email-2.md)
  expect(out.filter(l => l.type === 'artifact.produced').map(l => (l.artifact as { url: string }).url)).toEqual(['notice-email.md', 'notice-email.md']);
  expect(readFileSync(join(folder, 'notice-email.md'), 'utf8')).toContain('2027-01-04');
  // red then green: two check lines, never one per artifact line
  expect(out.filter(l => l.type === 'check.result').map(l => l.ok)).toEqual([false, true]);
  // 출처: 내부 문서 `ELAN-STAGE-UX` §8 — one check run per part at a time (a burst asks once more, not once per line)
  expect(runs).toBeLessThanOrEqual(4);
  expect(s.results).toEqual([{ check: 'notice.file', ok: true, detail: 'has the date' }]);
  // every line (the extra ones too) went to the stage feed in order
  expect(fed.map(l => l.type)).toEqual(out.map(l => l.type));
});

test('the stage feed posts in order, resets only a new generation, and keeps a backlog while the daemon is down', async () => {
  const posts: { types: string[]; reset: boolean }[] = []; let up = false;
  const feed = stageFeed('lecture-prep', { project: 'lecture-prep' }, { post: async (_o, b) => { if (!up) return false; posts.push({ types: (b.events as { type: string }[]).map(e => e.type), reset: b.reset === true }); return true; } });
  feed.push(line(1, 'goal.received')); feed.push(line(2, 'organ.formed'));
  expect(await feed.flush()).toEqual({ posted: 0, backlog: 2 });
  up = true; feed.push(line(3, 'member.joined'));
  expect(await feed.flush()).toEqual({ posted: 3, backlog: 0 });
  expect(posts[0]).toEqual({ types: ['goal.received', 'organ.formed', 'member.joined'], reset: true });
  // a resumed generation (the organ was still active when the driver started) appends to what the stage shows
  const resumed: boolean[] = [];
  const f2 = stageFeed('lecture-prep', {}, { post: async (_o, b) => { resumed.push(b.reset === true); return true; } }, false);
  f2.push(line(9, 'node.started')); await f2.flush();
  expect(resumed).toEqual([false]);
  // 출처: run 4 (12-06 17:55) — the new generation's first line was a door refusal, goal.received came second
  const fresh: boolean[] = [];
  const f3 = stageFeed('lecture-prep', {}, { post: async (_o, b) => { fresh.push(b.reset === true); return true; } });
  f3.push(line(1, 'signal.sent')); f3.push(line(2, 'goal.received')); await f3.flush();
  expect(fresh).toEqual([true, false]);
});

test('an envelope that names its file relative (the agy slides body) resolves next to the envelope — the shelf and the folder find it', () => {
  const { readArtifactEnvelopes } = require('./artifact') as typeof import('./artifact');
  const art = join(dir, 'slides-art'); mkdirSync(art, { recursive: true });
  // 출처: run 3 slides.draft envelope (12-06 17:43 · gemini-acp body) — path «slides-draft.md»
  writeFileSync(join(art, 'slides.draft.artifact.json'), JSON.stringify({ apiVersion: 'elanous/elan-artifact@1', id: 'slides.draft', kind: 'doc', title: 'slides-draft.md', path: 'slides-draft.md',
    producedBy: { elan: 'verb-make-doc', template: 'slide-drafter', role: 'document-draft' }, version: 1, facts: { lecture_date: '2027-01-04', slide_count: 16 } }));
  expect(readArtifactEnvelopes(art).envelopes[0]!.path).toBe(join(art, 'slides-draft.md'));
});

test('a file already in the folder is kept (the artifact takes a suffixed name) · a check that throws is a red result', async () => {
  const folder = join(dir, 'kept'); mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'notice-email.md'), 'the person\'s own draft');
  const body = join(dir, 'kept-body'); mkdirSync(body, { recursive: true });
  writeFileSync(join(body, 'notice-email.md'), '일시: 1월 4일');
  const out: L[] = [];
  const check: CopilotCheck = { id: 'notice.file', kind: 'file', path: 'notice-email.md' };
  const m = missionEmit<L>((l) => out.push(l), { folder, checks: [{ unit: 'notice', checks: [check] }], runCheck: async () => { throw new Error('folder unreadable'); } });
  m.emit(line(1, 'artifact.produced', { node: 'notice', artifact: { id: 'notice.email', kind: 'doc', title: 'Notice', url: join(body, 'notice-email.md') } }));
  await m.settle();
  expect(readFileSync(join(folder, 'notice-email.md'), 'utf8')).toBe('the person\'s own draft');
  expect(readFileSync(join(folder, 'notice-email-2.md'), 'utf8')).toBe('일시: 1월 4일');
  expect(out.find(l => l.type === 'check.result')).toMatchObject({ check: 'notice.file', ok: false, detail: 'check error: folder unreadable' });
});
