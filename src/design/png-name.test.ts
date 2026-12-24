import { expect, test } from 'bun:test';
import { isProjectPngName } from './png-name.js';

test('project PNG names take any language and spaces, never a path', () => {
  for (const name of ['매출.png', '매출 표 (1).png', '매출.png'.normalize('NFD'), 'logo-2.PNG', '売上.png']) expect(isProjectPngName(name)).toBe(true);
  for (const name of ['../logo.png', '..\\logo.png', 'a/b.png', 'C:logo.png', '..png', '.png', '.hidden.png', 'a\0.png', 'a\n.png', 'logo.jpg', 'logo.png.exe', '']) expect(isProjectPngName(name)).toBe(false);
});
