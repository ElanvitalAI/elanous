// Real sidetab loader and section viewport, with a synthetic SQLite manifest in the sim universe.
import { spyOn } from 'bun:test';
import { join } from 'node:path';
import * as manifest from '../../../pty-shell/pty-manifest.js';
import { loadSidetabRows, readVisibleSidetabRows } from '../../../tui/sidetab/list.js';
import { DEFAULT_SIDETAB_SECTION_ORDER, formatSidetabSectionFrame } from '../../../tui/sidetab/sections.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIDETAB-READ-VISIBLE-ROWS',
  title: 'Visible sidetab PTYs while scrolling',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('sidetab.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    manifest.setPtyManifestDbPathForTesting(join(ctx.universeRoot, 'pty', 'manifest.db'));
    const spy = spyOn(manifest, 'readPtyManifestScreens');
    const fullScan = spyOn(manifest, 'listPtyManifestRowsWithoutScreens');
    try {
      for (let i = 0; i < 10; i++) manifest.upsertPtyManifest({
        id: `pty:${i}`, kind: 'shell', cmd: `shell-${i}`, startedAt: 1000 + i, now: 1000 + i,
        identity: { spaceId: 'space-a', parentPtyId: 'tui:parent' },
      });
      const rows = loadSidetabRows(false, undefined, { mode: 'workspaces' });
      check('workspace rows loaded without screen reads', [rows.length, spy.mock.calls.length], [11, 0]);
      fullScan.mockClear();
      for (const [start, expected] of [
        [0, ['pty:0', 'pty:1', 'pty:2']],
        [3, ['pty:2', 'pty:3', 'pty:4', 'pty:5']],
        [7, ['pty:6', 'pty:7', 'pty:8', 'pty:9']],
      ] as const) {
        spy.mockClear();
        const enriched = readVisibleSidetabRows(rows, 0, 28, 7, DEFAULT_SIDETAB_SECTION_ORDER, start);
        const queried = spy.mock.calls.flatMap(([ids]) => [...ids]);
        const frame = formatSidetabSectionFrame(enriched, 0, 28, 7, DEFAULT_SIDETAB_SECTION_ORDER, start);
        const visible = [...frame.targets.values()].flatMap((target) => target.kind === 'row' && enriched[target.index]?.ptyId ? [enriched[target.index]!.ptyId] : []);
        check(`queried IDs at scroll ${start}`, queried, expected);
        check(`rendered IDs at scroll ${start}`, visible, expected);
      }
      manifest.updatePtyManifestSnapshot('pty:0', () => 'first line\nsecond line', 2000);
      spy.mockClear();
      const withPreview = readVisibleSidetabRows(rows, 1, 28, 7, DEFAULT_SIDETAB_SECTION_ORDER, 0);
      check('preview clips other PTYs before reads', spy.mock.calls.flatMap(([ids]) => [...ids]), ['pty:0']);
      check('selected visible preview returned', (withPreview[1] as { previewSource?: string }).previewSource, 'first line\nsecond line');
      spy.mockClear();
      const again = readVisibleSidetabRows(withPreview, 1, 28, 7, DEFAULT_SIDETAB_SECTION_ORDER, 0);
      check('repeat viewport does not retain offscreen reads', spy.mock.calls.flatMap(([ids]) => [...ids]), ['pty:0']);
      check('repeat preserves preview', (again[1] as { previewSource?: string }).previewSource, 'first line\nsecond line');
      spy.mockClear();
      spy.mockImplementation(() => new Map()); // synthetic failed/empty external read: no fabricated preview
      const missing = readVisibleSidetabRows(rows, 0, 28, 7, DEFAULT_SIDETAB_SECTION_ORDER, 3);
      check('empty read does not invent a preview', (missing[1] as { previewSource?: string }).previewSource, '');
      check('zero-height viewport makes no PTY reads', (() => { spy.mockClear(); readVisibleSidetabRows(rows, 0, 28, 0, DEFAULT_SIDETAB_SECTION_ORDER, 0); return spy.mock.calls.flatMap(([ids]) => [...ids]); })(), []);
      check('painting never rescans the full manifest', fullScan.mock.calls.length, 0);
    } finally {
      fullScan.mockRestore();
      spy.mockRestore();
      manifest.setPtyManifestDbPathForTesting(null);
    }
    return failures.length ? simWorldFailure(failures.join('; ')) : { ok: true };
  },
}];
