import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import type { SimWorldScenarioContext } from '../types.js';
import { recordingProof } from './GOAL-BROWSER-RECORDING-SECRET-FRAME-MASK-PROOF.js';

// Explicit opt-in: requires Tesseract and a font-capable sharp installation.
test.skipIf(process.env.ELANOUS_LIVE_RECORDING_OCR !== '1')('live recording OCR', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'recording-mask-live-'));
  try {
    const scene = recordingProof({
      async source() {
        return sharp(Buffer.from(`<svg width="640" height="200">
          <rect width="100%" height="100%" fill="white"/>
          <g font-family="DejaVu Sans" font-size="40" fill="black">
          <text x="20" y="65">CANARY482719</text><text x="20" y="155">PUBLIC582613</text></g></svg>`))
          .ensureAlpha().raw().toBuffer();
      },
      async ocr(pixels, name) {
        const path = join(universeRoot, name + '.png');
        await sharp(pixels, { raw: { width: 640, height: 200, channels: 4 } }).png().toFile(path);
        return execFileSync('tesseract', [path, 'stdout', '--psm', '6', '--dpi', '150'], { encoding: 'utf8' });
      },
    });
    const ctx = { universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await scene.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 30000);
