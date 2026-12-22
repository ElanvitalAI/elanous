import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCdpClient, createCdpClientFromEndpoint } from '../../../browser-cdp/client.js';
import { liveSessionToMotion } from '../../../browser-motion/live-session-to-motion.js';
import type { SimWorldScenarioContext } from '../types.js';
import { CANARY, simWorldScenarios } from './GOAL-BROWSER-RUN-TO-MOTION-LIVE-PROOF.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'motion-live-sim-'));
  const events: string[] = [];
  try {
    const ctx = { universeRoot, recorder: { event: (name: string) => events.push(name) } } as unknown as SimWorldScenarioContext;
    expect(await scene.run(ctx)).toEqual({ ok: true });
    if (scene === simWorldScenarios[0]) {
      expect(events).toEqual(['browser.motion.published', 'browser.motion.blocked']);
      expect(readdirSync(join(universeRoot, 'motion-live'))).toHaveLength(1);
    } else expect(events).toEqual(['browser.motion.blocked']);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120000);

const tools = { ffmpeg: process.env.MOTION_FFMPEG ?? 'ffmpeg', ffprobe: process.env.MOTION_FFPROBE ?? 'ffprobe',
  tesseract: process.env.MOTION_TESSERACT ?? 'tesseract' };
const liveAvailable = process.env.MOTION_LIVE_CHROME &&
  [process.env.MOTION_LIVE_CHROME, ...Object.values(tools)].every(binary => Bun.which(binary));
// Explicit invocation: MOTION_LIVE_CHROME=<binary> MOTION_LIVE_PORT=<reserved port> bun test <this file>.
// No production profile or endpoint is attached. Existing CDP client owns startup and teardown.
test.skipIf(!liveAvailable)('one live Chromium run exports a verified Showcase clip and E4 row', async () => {
  const root = mkdtempSync(join(tmpdir(), 'motion-live-browser-'));
  const port = Number(process.env.MOTION_LIVE_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Supply an isolated CDP port');
  const owner = await createCdpClient({ binary: process.env.MOTION_LIVE_CHROME, port, headless: true,
    extraFlags: ['--no-sandbox', '--disable-dev-shm-usage'] });
  try {
    const browser = await createCdpClientFromEndpoint(port);
    try {
    const show = async (text: string) => { await browser.evaluate(`document.body.innerHTML = ${JSON.stringify(`<h1 style="font:48px sans-serif">${text}</h1>`)}`); };
    const made = await liveSessionToMotion({ browser, outputDir: root, tools, canaries: [CANARY],
      steps: [
        { visibility: 'public', execute: () => show('Open the product') },
        { visibility: 'secret', execute: () => show(CANARY) },
        { visibility: 'public', execute: () => show('Submission complete') },
      ], observe: () => {} });
    expect(made.evidence).toMatchObject({ level: 'E4', durationSeconds: 30, decodedFrames: 30, canaryHits: 0, maskedSteps: 1 });
    await expect(liveSessionToMotion({ browser, outputDir: root, tools, canaries: [CANARY],
      steps: [{ visibility: 'public', execute: () => show(CANARY) }], observe: () => {} })).rejects.toThrow('blocked at ocr');
    expect(readdirSync(root)).toHaveLength(1);
    console.info('E4 live isolated Chromium', JSON.stringify(made.evidence));
    } finally { await browser.close(); }
  } finally { await owner.close(); rmSync(root, { recursive: true, force: true }); }
}, 120000);
