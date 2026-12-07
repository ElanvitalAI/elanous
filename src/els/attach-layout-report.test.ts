import { expect, test } from 'bun:test';
import { buildAttachLayoutReport, type AttachLayoutReportInput } from './attach-layout-report.js';
import { emptyStack } from './overlay-stack.js';

test('layout reporting follows focus ownership and hides chrome in tile view', () => {
  const input: AttachLayoutReportInput = {
    size: { cols: 100, rows: 30 },
    left: { shown: true, folded: false, selected: 'space', groups: [{ ws: 'space', folded: false }] },
    selectedTab: 'tab',
    selectedPane: 'pane',
    splitFocus: 'split',
    splits: null,
    right: { hiddenBySize: false, view: 'shell', width: 30, shellPane: 'shell' },
    rightFocus: true,
    overlay: emptyStack(),
    workspace: 'space',
    baseFocus: true,
    dialog: null,
    dialogCapturesFocus: false,
    tiles: null,
  };
  expect(buildAttachLayoutReport(input)).toMatchObject({
    focusedPane: null, right: { shown: true, focus: true, shellPane: 'shell' },
  });
  expect(buildAttachLayoutReport({ ...input, rightFocus: false }).focusedPane).toBe('split');
  expect(buildAttachLayoutReport({ ...input, dialog: 'pane-menu', dialogCapturesFocus: true })).toMatchObject({
    focusedPane: null, right: { shown: true, focus: false }, dialog: 'pane-menu',
  });
  expect(buildAttachLayoutReport({
    ...input, tiles: { level: 'space', page: 0, pages: 1, focus: 0, visible: ['space'] },
  })).toMatchObject({
    left: { shown: false, groups: [] },
    focusedPane: null,
    right: { shown: false, focus: false, width: 0, shellPane: null },
    dialog: null,
  });
});
