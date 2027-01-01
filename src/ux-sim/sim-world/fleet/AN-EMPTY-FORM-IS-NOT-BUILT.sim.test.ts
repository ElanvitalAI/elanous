import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { formScene, WANT } from './AN-EMPTY-FORM-IS-NOT-BUILT.js';

test('the untouched form of a scene is not a pull request', async () => {
  const root = mkdtempSync(join(tmpdir(), 'empty-form-'));
  try { expect(await formScene(root)).toEqual(WANT as never); } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
