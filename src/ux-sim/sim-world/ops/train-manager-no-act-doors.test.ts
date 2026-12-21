import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runLandingOrder } from './train-manager-no-act-doors.js';

test('TRAIN-MANAGER executes the owned repair order without a voice turn', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-order-'));
  try { expect(await runLandingOrder(root)).toEqual({ ok: true }); }
  finally { rmSync(root, { recursive: true, force: true }); }
});
