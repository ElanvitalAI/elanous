import { test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { proveCaptureDocument } from '../ux-sim/sim-world/supervisors/rtcu-auto-capture-windows-live-next.js';

test('live capture exports a document only for a validated recording', async () => {
  const root = mkdtempSync(join(tmpdir(), 'capture-document-'));
  try { await proveCaptureDocument(root); }
  finally { rmSync(root, { recursive: true, force: true }); }
});
