import { existsSync, readFileSync, readdirSync, copyFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import sharp from 'sharp';
import { liveSessionToMotion, type MotionTools, type MotionToolRunner } from '../../../browser-motion/live-session-to-motion.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const CANARY = 'CANARY93847261';
const syntheticTools: MotionTools = { ffmpeg: 'synthetic-ffmpeg', ffprobe: 'synthetic-ffprobe', tesseract: 'synthetic-ocr' };
export function syntheticRunner(fault?: 'timeout' | 'incomplete'): MotionToolRunner {
  return async (binary, args, timeout) => {
    if (timeout <= 0) throw new Error('Missing tool deadline');
    const destination = args[args.length - 1]!;
    if (binary === syntheticTools.ffmpeg) {
      if (fault === 'timeout') throw new Error('Synthetic encoder timeout');
      const root = dirname(destination);
      if (destination.endsWith('.mp4')) writeFileSync(destination, 'synthetic video');
      else {
        const frames = readdirSync(root).filter(f => f.startsWith('in-')).sort();
        for (const frame of fault === 'incomplete' ? frames.slice(1) : frames)
          copyFileSync(join(root, frame), join(root, frame.replace('in-', 'out-')));
      }
      return '';
    }
    if (binary === syntheticTools.ffprobe) {
      const count = readdirSync(dirname(destination)).filter(f => f.startsWith('in-')).length;
      return JSON.stringify({ format: { duration: count }, streams: [{ nb_frames: count }] });
    }
    if (binary === syntheticTools.tesseract) {
      const { data } = await sharp(args[0]).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      return data[0] === 255 && data[1] === 0 ? CANARY : '';
    }
    throw new Error('Unexpected synthetic tool');
  };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-BROWSER-RUN-TO-MOTION-LIVE-PROOF',
  title: 'Synthetic media ports verify masking and publication through the real exporter',
  async run(ctx) {
    let current = '';
    let captures = 0;
    const browser = { screenshot: async () => {
      captures++;
      return sharp({ create: { width: 960, height: 540, channels: 3,
        background: current === CANARY ? '#ff0000' : '#ffffff' } }).png().toBuffer();
    } };
    const steps = [
      { visibility: 'public' as const, execute: async () => { current = 'Open the product'; } },
      { visibility: 'secret' as const, execute: async () => { current = CANARY; } },
      { execute: async () => { current = CANARY; } }, // Missing classification is fail closed.
      { visibility: 'public' as const, execute: async () => { current = 'Submission complete'; } },
    ];
    const outputDir = join(ctx.universeRoot, 'motion-live');
    const input = { browser, steps, outputDir, canaries: [CANARY], tools: syntheticTools, runTool: syntheticRunner(),
      observe: (event: string, data: Record<string, unknown>) => ctx.recorder.event(event, data) };
    const made = await liveSessionToMotion(input);
    const e = made.evidence;
    if (captures !== 2 || e.durationSeconds !== 30 || e.decodedFrames !== 30 || e.canaryHits !== 0 || e.maskedSteps !== 2
      || !existsSync(made.videoPath) || JSON.parse(readFileSync(join(outputDir, e.runId, 'E4.json'), 'utf8')).sha256 !== e.sha256) {
      return simWorldFailure('Expected a masked 30-second video and verified E4 receipt');
    }
    // Positive OCR control: the same canary deliberately classified public must block publication.
    let rejected = false;
    try { await liveSessionToMotion({ ...input, steps: [{ ...steps[1]!, visibility: 'public' }] }); }
    catch { rejected = true; }
    if (!rejected) return simWorldFailure('OCR control did not reject a visible canary');
    return { ok: true };
  },
}, ...(['timeout', 'incomplete'] as const).map(fault => ({
  id: `GOAL-BROWSER-RUN-TO-MOTION-LIVE-${fault.toUpperCase()}`,
  title: `Synthetic ${fault} withholds publication and reports the failed stage`,
  async run(ctx: Parameters<SimWorldScenario['run']>[0]) {
    const outputDir = join(ctx.universeRoot, fault);
    const events: { event: string; data: Record<string, unknown> }[] = [];
    let rejected = false;
    let calls = 0;
    const runner = syntheticRunner(fault);
    try {
      await liveSessionToMotion({
        browser: { screenshot: async () => { throw new Error('Secret frame captured'); } },
        steps: [{ visibility: 'secret', execute: async () => {} }],
        outputDir, canaries: [CANARY], tools: syntheticTools, runTool: async (...args) => { calls++; return runner(...args); },
        observe: (event, data) => { events.push({ event, data }); ctx.recorder.event(event, data); },
      });
    } catch { rejected = true; }
    const stage = fault === 'timeout' ? 'encode' : 'decode';
    if (!rejected || calls === 0 || existsSync(outputDir) || events.length !== 1 ||
      events[0]?.event !== 'browser.motion.blocked' || events[0]?.data.stage !== stage)
      return simWorldFailure(`Expected ${stage} failure with no published artifacts`);
    return { ok: true as const };
  },
}))];
