import { expect, test } from 'bun:test';
import { CellShell } from './CellShell';
import { renderCellAndAttach } from '../../../../../src/ux-sim/sim-world/desktop/cell-shell-attach-korean';

test('CellShell bottom button names follow the device language', async () => {
  const ko = await renderCellAndAttach('ko-KR', CellShell);
  const en = await renderCellAndAttach('en-US', CellShell);
  expect(ko.some(b => b.label === '새 터미널 칸' && b.title === '새 터미널 칸 (⌘T)')).toBe(true);
  expect(en.some(b => b.label === 'New terminal cell' && b.title === 'New terminal cell (⌘T)')).toBe(true);
});
