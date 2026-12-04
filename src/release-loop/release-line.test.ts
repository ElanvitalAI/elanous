import { expect, test } from 'bun:test';
import { boardTokensNextDepth, releaseBoards, releaseLine, resolveBoardTokens, type BoardTokenView } from './release-line.js';
import { nextReleaseAfter } from './release-next.js';

const VIEW: BoardTokenView = { current: '0.4.5', working: '0.4.6', lastReleased: '0.4.4', next: [{ version: '0.4.7' }, { version: '0.4.8' }] };

test('a whole-token list item splices its versions; a token inside a string joins them', () => {
  const out = resolveBoardTokens({ board: { versions: ['{board.working}', '{board.next:2}'], other: ['x'] }, note: 'on {board.current} after {board.released}', n: 3 }, VIEW);
  expect(out).toEqual({ board: { versions: ['0.4.6', '0.4.7', '0.4.8'], other: ['x'] }, note: 'on 0.4.5 after 0.4.4', n: 3 });
});

test('{board.next} = one next · keys are never rewritten · input is not mutated', () => {
  const doc = { '{board.current}': ['{board.next}'] };
  expect(resolveBoardTokens(doc, VIEW)).toEqual({ '{board.current}': ['0.4.7'] });
  expect(doc).toEqual({ '{board.current}': ['{board.next}'] });
});

test('a token that cannot resolve throws (a policy never runs on a half-filled value)', () => {
  expect(() => resolveBoardTokens(['{board.next:3}'], VIEW)).toThrow('only 2 next releases');
  expect(() => resolveBoardTokens(['{board.released}'], { ...VIEW, lastReleased: null })).toThrow('nothing published');
  expect(() => resolveBoardTokens(['{board.next:0}'], VIEW)).toThrow('N must be');
});

test('the loader reads only as deep as the document asks', () => {
  expect(boardTokensNextDepth({ a: ['{board.working}'] })).toBe(0);
  expect(boardTokensNextDepth({ a: ['{board.next}'], b: 'x {board.next:4} y' })).toBe(4);
});

test('nextReleaseAfter: policy transition → schedule → next patch', () => {
  expect(nextReleaseAfter('0.3.40', { schedules: [{ version: '0.3.41' }] })).toEqual({ version: '0.4.1', source: 'policy' });
  expect(nextReleaseAfter('0.4.5', { schedules: [{ version: '0.4.5' }, { version: '0.4.7' }] })).toEqual({ version: '0.4.7', source: 'schedule' });
  expect(nextReleaseAfter('0.4.5-dev.0', { schedules: [] })).toEqual({ version: '0.4.6', source: 'patch' });
  expect(nextReleaseAfter('0.4.9', { schedules: [] })).toEqual({ version: '0.4.10', source: 'patch' });
  expect(() => nextReleaseAfter('next', { schedules: [] })).toThrow('not an x.y.z');
});

test('releaseLine composes the injected facts — current · working · next chain · cut · last released', () => {
  const nexts: Record<string, string> = { '0.4.6': '0.4.7', '0.4.7': '0.4.8' };
  const r = releaseLine(2, {
    ledgerRoot: '/nonexistent-release-line-test',
    current: () => '0.4.5', pointerSource: () => 'board',
    working: () => ({ version: '0.4.6', reason: 'cut-done', passed: [{ version: '0.4.5', evidence: 'cut.json' }] }),
    next: (v) => ({ version: nexts[v]!, source: 'schedule' }),
    released: () => '0.4.4',
  });
  expect({ current: r.current, working: r.working, reason: r.workingReason, next: r.next.map(n => n.version), cut: r.cut, last: r.lastReleased })
    .toEqual({ current: '0.4.5', working: '0.4.6', reason: 'cut-done', next: ['0.4.7', '0.4.8'], cut: { version: '0.4.5', evidence: 'cut.json' }, last: '0.4.4' });
  expect(r.line).toBe('현재 판 0.4.5 (board) · 작업 판 0.4.6 (cut-done) · 다음 0.4.7 → 0.4.8 · 컷 0.4.5 (cut.json) · 마지막 발행 0.4.4');
});

test('releaseLine: no cut walked past → the current board\'s own cut evidence · nothing published → null', () => {
  const r = releaseLine(0, {
    ledgerRoot: '/nonexistent-release-line-test', current: () => '0.4.5', pointerSource: () => 'package',
    working: () => ({ version: '0.4.5', reason: 'board', passed: [] }), cutEvidence: () => 'cut.sha', released: () => '',
  });
  expect([r.cut, r.lastReleased, r.next]).toEqual([{ version: '0.4.5', evidence: 'cut.sha' }, null, []]);
});

test('releaseBoards: working, then the next N SCHEDULED boards above it (an unscheduled +1 is not a board)', () => {
  const r = releaseLine(1, {
    ledgerRoot: '/nonexistent-release-line-test', current: () => '0.4.5', pointerSource: () => 'board',
    working: () => ({ version: '0.4.6', reason: 'cut-done', passed: [{ version: '0.4.5', evidence: 'cut.json' }] }),
    next: () => ({ version: '0.4.7', source: 'patch' }), released: () => '',
    schedules: () => ['0.4.8', '0.4.5', '0.4.6', '0.4.10', ' 0.4.8', 'x'],
  });
  expect(r.scheduled).toEqual(['0.4.8', '0.4.10']);
  expect(releaseBoards(1, r)).toEqual(['0.4.6', '0.4.8']);
  expect(releaseBoards(5, r)).toEqual(['0.4.6', '0.4.8', '0.4.10']);
  expect(releaseBoards(0, r)).toEqual(['0.4.6']);
});
