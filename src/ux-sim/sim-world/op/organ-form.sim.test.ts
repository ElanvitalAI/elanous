import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import { runOrganForm } from './organ-form.js';

test('organ-form: the OP organ forms around COS on OP-admitted rows and stays resident', async () => {
  const root = mkdtempSync(join(tmpdir(), 'op-organ-'));
  try {
    const scene = await runOrganForm(root);
    expect(scene.failures).toEqual([]);
    expect(scene.pending).toEqual(['crown-1', 'kpi-1']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
