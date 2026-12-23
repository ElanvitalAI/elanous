import { test, expect } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { proveCaptureDocument } from '../ux-sim/sim-world/supervisors/rtcu-auto-capture-windows-live-next.js';
import { winStore } from './win-real-machine.js';
import { runScenario, type ScenarioTransport } from './win-scenario-runner.js';

test('live capture exports a document only for a validated recording', async () => {
  const root = mkdtempSync(join(tmpdir(), 'capture-document-'));
  try { await proveCaptureDocument(root); }
  finally { rmSync(root, { recursive: true, force: true }); }
});

test('live capture exports capture.mp4 and links it in capture.md for validated PNG frames', async () => {
  const root = mkdtempSync(join(tmpdir(), 'capture-video-'));
  try {
    const png = await sharp({ create: { width: 16, height: 16, channels: 3, background: '#0f172a' } }).png().toBuffer();
    const sha256 = createHash('sha256').update(png).digest('hex');
    const stepIds = ['install', 'first-window', 'no-wsl', 'doctor', 'atelier'];
    const rows = stepIds.map(id => JSON.stringify({
      id, result: 'pass', ms: 500, sha256,
      ...(id === 'doctor' ? { rc: 0 } : {}),
      ...(id === 'install' ? { install: { rc: 0, dir: true, key: true, fresh: true, busy: false, ms: 40 } } : {}),
    }));
    const steps = stepIds.map((id, i) => ({
      id, result: 'pass', start_ms: i * 500, end_ms: (i + 1) * 500, frames: [i + 1, i + 1], masks: [],
    }));
    const hasFfmpeg = Boolean(Bun.which(process.env.ELANOUS_FFMPEG_BIN || 'ffmpeg'));
    let runDir = '';
    const outcome = await runScenario({
      root,
      store: winStore(root, () => 'b'.repeat(40)),
      pr: 401,
      head: 'a'.repeat(40),
      scenario: 'first-run-no-wsl',
      capture: true,
      hosts: [{ host: 'host-a', tags: ['os:windows', 'role:win-test'], roles: [], hq: false, paid: false, paidApproved: false, health: 'healthy' }],
      ...(hasFfmpeg ? {} : {
        encodeVideo: async (_framesDir, outPath) => { writeFileSync(outPath, 'synthetic-mp4'); return true; },
      }),
      transport(_alias, dir): ScenarioTransport {
        runDir = dir;
        return {
          async deploy() {},
          async *run() { yield* rows; },
          async fetch(files) {
            if (files.includes('timeline.json')) writeFileSync(join(dir, 'timeline.json'), JSON.stringify({ complete: true, steps }));
            else for (const file of files) writeFileSync(join(dir, file), png);
          },
          async stop() { return true; },
        };
      },
    });
    expect(outcome.result).toBe('pass');
    expect(outcome.video).toEndWith('capture.mp4');
    expect(existsSync(join(runDir, 'capture.mp4'))).toBe(true);
    expect(Boolean(statSync(join(runDir, 'capture.mp4')).size)).toBe(true);
    const doc = readFileSync(join(runDir, 'capture.md'), 'utf8');
    expect(doc).toContain('[encoded video](capture.mp4)');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
