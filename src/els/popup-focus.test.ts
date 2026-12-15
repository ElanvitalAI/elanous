import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { probePopupFocus } from '../ux-sim/sim-world/els/els-popup-term-focus.js';

test.each([
  { tile: false, protect: false, want: { firstLayer: 'ov1', secondLayer: 'ov1', focus: 'ov1', popupBytes: ['\r'], paneBytes: [], openedLayer: 'ov3', openedBytes: ['y'] } },
  { tile: false, protect: true, want: { openWaiting: true, sendWaiting: true, blinkWaiting: false, firstBytes: ['x', '\r'], popupBytes: [], paneBytes: [] } },
  { tile: true, protect: true, want: { openWaiting: true, sendWaiting: true, blinkWaiting: false, firstBytes: ['x', '\r'], popupBytes: [], paneBytes: [] } },
])('CLI popup focus with active typing protection case $protect (tile: $tile)', async ({ protect, tile, want }) => {
  const cwd = mkdtempSync(join(tmpdir(), 'els-focus-cwd-'));
  try { expect(JSON.stringify(await probePopupFocus(cwd, protect, tile))).toBe(JSON.stringify(want)); }
  finally { rmSync(cwd, { recursive: true, force: true }); }
});
