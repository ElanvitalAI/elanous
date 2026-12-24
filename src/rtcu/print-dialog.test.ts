import { expect, test } from 'bun:test';
import { printButton, readPrintDialog, type PrintWindow } from './print-dialog.js';

const button = (name: string, enabled = true) => ({ name, enabled, rect: { x: 10, y: 10, width: 20, height: 20 } });
const window = (platform: PrintWindow['platform'], title: string, names: ReturnType<typeof button>[]): PrintWindow => ({ platform, title, rect: { x: 0, y: 0, width: 100, height: 100 }, buttons: names });
test('matches the same policy row on each platform, including Windows mnemonics', () => {
  for (const [platform, title, name] of [['macos', 'Print', 'Print'], ['macos', '프린트', '프린트'], ['windows', 'Print', '&Print'], ['windows', '인쇄', '인쇄(P)']] as const)
    expect(printButton(window(platform, title, [button(name)]))?.name).toBe(name);
});
test('refuses unrelated, ambiguous, disabled, or unsafe buttons', () => {
  expect(printButton(window('windows', 'Print', [button('인쇄')]))).toBeNull();
  expect(printButton(window('macos', 'Print', [button('&Print')]))).toBeNull();
  expect(printButton(window('windows', 'Print', [button('Print'), button('Print')]))).toBeNull();
  expect(printButton(window('macos', 'Print', [button('Print', false)]))).toBeNull();
  for (const name of ['PDF', '미리보기', '취소', 'Save as PDF']) expect(printButton(window('macos', 'Print', [button(name)]))).toBeNull();
  expect(printButton({ ...window('macos', 'Print', [button('Print')]), rect: { x: 0, y: 0, width: 15, height: 15 } })).toBeNull();
  expect(printButton(window('macos', 'Print', [{ ...button('Print'), rect: { x: 0.5, y: 0, width: 3, height: 3 } }]))).toBeNull();
  expect(printButton(window('macos', 'Print', [button('Print'), {} as ReturnType<typeof button>]))).toBeNull();
  expect(printButton(window('macos', 'Print', [{ ...button('Print'), enabled: undefined as unknown as boolean }]))).toBeNull();
});

test('reads complete accessibility results and explains unreadable windows', async () => {
  const root = { role: 'window', title: '인쇄', node: 0, x: 0, y: 0, w: 100, h: 100 };
  const row = { role: 'button', title: '인쇄(P)', enabled: true, node: 1, parent: 0, x: 10, y: 10, w: 20, h: 20 };
  const helper = { platform: 'windows', async elements(_limit: number) { return [root, row]; } };
  expect(await readPrintDialog(helper, '인쇄')).toEqual({ button: button('인쇄(P)'), window: { x: 0, y: 0, width: 100, height: 100 }, title: '인쇄' });
  expect(await readPrintDialog(helper, 'Other')).toEqual({ error: 'Cannot identify one print window.' });
  expect(await readPrintDialog({ platform: 'windows', async elements() { return { error: 'unavailable' }; } })).toEqual({ error: 'Cannot read this window.' });
  expect(await readPrintDialog({ platform: 'windows', async elements() { throw new Error('timeout'); } })).toEqual({ error: 'Cannot read this window.' });
  expect(await readPrintDialog({ platform: 'windows', async elements() { return [root, row, { ...row, node: 2 }]; } })).toEqual({ error: 'Cannot identify one enabled print button.' });
  expect(await readPrintDialog({ platform: 'windows', async elements() { return [root, row, { ...row, node: 2, x: NaN }]; } })).toEqual({ error: 'Cannot measure this window.' });
  const macRoot = { ...root, role: 'AXWindow', title: 'Print' };
  const macButton = { ...row, role: 'AXButton', title: 'Print' };
  expect(await readPrintDialog({ platform: 'macos', async elements() { return [macRoot, macButton]; } })).toEqual({ error: 'Cannot identify one print window.' });
  expect(await readPrintDialog({ platform: 'macos', async elements() { return [{ ...macRoot, active: true }, macButton]; } })).toEqual({ button: button('Print'), window: { x: 0, y: 0, width: 100, height: 100 }, title: 'Print' });
});
