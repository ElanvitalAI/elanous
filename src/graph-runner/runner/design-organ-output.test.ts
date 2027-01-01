import { expect, test } from 'bun:test';
import { designOrganExit, designOrganLink } from './design-organ-output.js';

function makeOutput(outcome: 'done' | 'needs-human' | 'failed', facts: Record<string, unknown> | null) {
  return {
    ok: true,
    outcome,
    result: {
      package: facts === null
        ? null
        : {
            id: 'design-drafts',
            title: 'Design drafts',
            parts: [
              {
                apiVersion: 'elanous/elan-artifact@1',
                id: 'canvas.drafts',
                kind: 'package',
                title: 'Canvas drafts',
                path: '.elanous/design/boards/board-1.json',
                producedBy: { elan: 'canvas-1', template: 'mission', role: 'canvas' },
                version: 1,
                facts,
              },
            ],
          },
    },
  };
}

test('designOrganLink extracts validated canvas link with board, frame, and project', () => {
  const out = makeOutput('done', { boardId: 'board-1', frameId: 'frame-a', projectId: 'shop' });
  expect(designOrganLink(out)).toBe('/design/canvas?board=board-1&frame=frame-a&project=shop');
  expect(designOrganExit(out)).toBe('done');
});

test('designOrganLink extracts board link when only boardId is present', () => {
  const out = makeOutput('done', { boardId: 'board-2' });
  expect(designOrganLink(out)).toBe('/design/board?id=board-2');
  expect(designOrganExit(out)).toBe('done');
});

test('designOrganExit never reports done without a usable board or frame reference', () => {
  const emptyFacts = makeOutput('done', { drafts: 2 });
  expect(designOrganLink(emptyFacts)).toBeNull();
  expect(designOrganExit(emptyFacts)).toBe('failed');

  const noPkg = makeOutput('done', null);
  expect(designOrganLink(noPkg)).toBeNull();
  expect(designOrganExit(noPkg)).toBe('failed');
});

test('designOrganLink opens a frame whose name is Korean, holds a space or an emoji', () => {
  for (const frameId of ['보고서', '봄 세일', '🎉', 'CON']) {
    const link = `/design/canvas?board=board-1&frame=${encodeURIComponent(frameId)}`;
    expect(designOrganLink(makeOutput('done', { boardId: 'board-1', frameId }))).toBe(link);
    expect(designOrganLink(makeOutput('done', { designLink: link }))).toBe(link);
  }
  for (const frameId of ['../x', 'a\\b', 'a\nb', '\ud800', '가'.repeat(129)]) expect(designOrganLink(makeOutput('done', { boardId: 'board-1', frameId }))).toBeNull();
});

test('designOrganLink rejects unsafe or malformed board/frame/project references', () => {
  expect(designOrganLink(makeOutput('done', { boardId: '../secret', frameId: 'f1' }))).toBeNull();
  expect(designOrganLink(makeOutput('done', { boardId: 'board-1', frameId: 'a/b' }))).toBeNull();
  expect(designOrganLink(makeOutput('done', { boardId: 'board-1', projectId: '../escape' }))).toBeNull();
  expect(designOrganLink(makeOutput('done', { designLink: 'https://evil.example/steal' }))).toBeNull();
});

test('designOrganExit preserves needs-human without producing a link', () => {
  const needsHuman = makeOutput('needs-human', { boardId: 'board-1', frameId: 'frame-a' });
  expect(designOrganLink(needsHuman)).toBeNull();
  expect(designOrganExit(needsHuman)).toBe('needs-human');
});

test('designOrganExit preserves failed', () => {
  const failed = makeOutput('failed', { boardId: 'board-1', frameId: 'frame-a' });
  expect(designOrganLink(failed)).toBeNull();
  expect(designOrganExit(failed)).toBe('failed');
});
