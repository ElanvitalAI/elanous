// DESKTOP-WORK-CANVAS — the Work view's pure helpers. Literal expectations (rule 11).
import { describe, expect, test } from 'bun:test';
import { attachLine, canvasEvents, elapsedLabel, moveFocus, previewTarget, shelfKinds, statusWord, thumbUrl, type ArtifactView } from './work-canvas';

const art = (over: Partial<ArtifactView>): ArtifactView => ({
  id: '0000000000000000', ref: 'x', organ: 'kd', project: null, node: null, dept: null, owner: 'Design Elan', color: null, kind: 'doc', icon: 'doc',
  title: 'x', sub: null, ext: null, preview: null, url: null, thumb: null, hasFile: true, at: '2026-12-03T15:25:00.000Z', firstAt: '2026-12-03T15:25:00.000Z',
  version: 1, chain: [], showcase: false, ...over,
});
const LIST: ArtifactView[] = [
  art({ id: 'aaaaaaaaaaaaaaaa', ref: 'admin/budget.xlsx', kind: 'sheet', icon: 'sheet', ext: 'xlsx', thumb: 'admin/budget.html' }),
  art({ id: 'bbbbbbbbbbbbbbbb', ref: 'admin/budget.html', kind: 'page', icon: 'page', ext: 'html', preview: 'html' }),
  art({ id: 'cccccccccccccccc', ref: 'design/booth-v2.png', kind: 'image', ext: 'png', preview: 'image', version: 2, title: 'booth v2',
    chain: [{ id: 'dddddddddddddddd', ref: 'design/booth-v1.png', version: 1, title: 'booth v1', at: '2026-12-03T15:25:00.000Z' }] }),
  art({ id: 'eeeeeeeeeeeeeeee', ref: 'promo/a.mp4', kind: 'video', ext: 'mp4', preview: 'video', thumb: 'design/booth-v2.png' }),
];

test('work canvas delegates its public helpers to independent responsibility modules', async () => {
  const boardModule = './work-canvas-board';
  const artifactModule = './work-canvas-artifacts';
  const apiModule = './work-canvas-api';
  const [board, artifacts, api, workCanvas] = await Promise.all([
    import(boardModule), import(artifactModule), import(apiModule), import('./work-canvas'),
  ]);
  expect(workCanvas.moveFocus).toBe(board.moveFocus);
  expect(workCanvas.previewTarget).toBe(artifacts.previewTarget);
  expect(workCanvas.canvasEvents).toBe(artifacts.canvasEvents);
  expect(workCanvas.workApi).toBe(api.workApi);
});

describe('work canvas helpers', () => {
  test('status words and elapsed labels', () => {
    expect(['waiting', 'running', 'verifying', 'needs-you', 'failed', 'done'].map((s) => statusWord(s as never))).toEqual(['idle', 'running', 'running', 'need', 'need', 'ok']);
    expect([elapsedLabel(null), elapsedLabel(4_900), elapsedLabel(65_000), elapsedLabel(3_725_000)]).toEqual(['', '4s', '1m 05s', '1h 02m']);
  });
  test('a sheet previews its html rendering; a video thumbs with its poster image', () => {
    expect(previewTarget(LIST[0]!, LIST)).toEqual({ kind: 'html', url: '/v1/artifacts/bbbbbbbbbbbbbbbb/file' });
    expect(thumbUrl(LIST[3]!, LIST)).toBe('/v1/artifacts/cccccccccccccccc/file');
    expect(previewTarget(art({ hasFile: false }), LIST)).toBeNull();
    expect(shelfKinds(LIST)).toEqual(['sheet', 'page', 'image', 'video']);
  });
  test('attach line names the artifact, its version and where it is', () => {
    expect(attachLine(LIST[2]!, 'http://mbp:7777')).toBe('[artifact] booth v2 (v2) · image · Design Elan — http://mbp:7777/v1/artifacts/cccccccccccccccc/file');
  });
  test('keyboard focus skips empty columns and clamps rows', () => {
    expect(moveFocus([2, 0, 1, 3], [0, 1], 'l')).toEqual([2, 0]);
    expect(moveFocus([2, 0, 1, 3], [2, 0], 'h')).toEqual([0, 0]);
    expect(moveFocus([2, 0, 1, 3], [3, 2], 'j')).toEqual([3, 2]);
    expect(moveFocus([2, 0, 1, 3], [0, -1], 'ArrowDown')).toEqual([0, 0]);
  });
  test('canvas lines point artifact urls and thumbs (older versions too) at the daemon', () => {
    const out = canvasEvents([
      { type: 'artifact.produced', artifact: { id: 'design/booth-v1.png', url: 'design/booth-v1.png', thumb: 'design/booth-v1.png' } },
      { type: 'node.done', node: 'n' },
    ], LIST, 'http://mbp:7777');
    expect(out).toEqual([
      { type: 'artifact.produced', artifact: { id: 'design/booth-v1.png', url: 'http://mbp:7777/v1/artifacts/dddddddddddddddd/file', thumb: 'http://mbp:7777/v1/artifacts/dddddddddddddddd/file' } },
      { type: 'node.done', node: 'n' },
    ]);
  });
});
