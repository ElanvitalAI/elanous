import { execFile } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { loadSharp } from '../image/load-sharp.js';
import { parse } from 'yaml';
import type { CdpClient } from '../browser-cdp/client.js';

export interface LiveMotionStep {
  /** Trusted recipe metadata, never supplied by page content. Unknown means masked. */
  visibility?: 'public' | 'secret';
  execute(): Promise<void>;
}
export interface MotionTools { ffmpeg: string; ffprobe: string; tesseract: string }
const exec = promisify(execFile);
export type MotionToolRunner = (binary: string, args: string[], timeout: number) => Promise<string>;
export const runMotionTool: MotionToolRunner = async (binary, args, timeout) =>
  (await exec(binary, args, { timeout, maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, OMP_THREAD_LIMIT: '1' } })).stdout;
function policy() {
  const raw = parse(readFileSync(new URL('../../graphs/policies/browser-motion.yaml', import.meta.url), 'utf8'));
  const bound = (key: string, min: number, max: number) => {
    if (!Number.isFinite(raw?.[key])) throw new Error(`Invalid motion policy: ${key}`);
    return Math.max(min, Math.min(max, Math.floor(raw[key])));
  };
  return { seconds: bound('durationSeconds', 1, 120), width: bound('width', 320, 1920) & ~1,
    height: bound('height', 240, 1080) & ~1, timeout: bound('processTimeoutMs', 1000, 120000),
    maxSteps: bound('maxSteps', 1, 120) };
}

/** Run trusted recipe steps on an owned CDP page and publish only a verified Showcase clip.
 * The caller owns browser lifecycle. Tools are local executables, supplied by the caller's world.
 * This is a step montage, not a wall-clock screen recording; secret steps remain visible as black slots.
 */
export async function liveSessionToMotion(input: {
  browser: Pick<CdpClient, 'screenshot'>; steps: readonly LiveMotionStep[];
  outputDir: string; canaries: readonly string[]; tools: MotionTools;
  runTool?: MotionToolRunner;
  observe(event: string, data: Record<string, unknown>): void;
}) {
  const p = policy();
  if (!input.steps.length || input.steps.length > Math.min(p.maxSteps, p.seconds)) throw new Error('Invalid motion step count');
  if (!input.canaries.length || input.canaries.some(c => c.replace(/[^a-z0-9]/gi, '').length < 8)) {
    throw new Error('Supply nonempty OCR canaries of at least eight alphanumeric characters');
  }
  const sharp = await loadSharp();
  const runId = randomUUID();
  const scratch = mkdtempSync(join(tmpdir(), 'browser-motion-'));
  const run = async (binary: string, args: string[]) => {
    try { return await (input.runTool ?? runMotionTool)(binary, args, p.timeout); }
    catch { throw new Error('Motion tool failed; check local encoder/OCR availability and retry'); }
  };
  const normalize = (s: string) => s.replace(/[^a-z0-9]/gi, '').toLowerCase();
  let publishDir: string | undefined;
  let stage = 'capture';
  try {
    const black = await sharp({ create: { width: p.width, height: p.height, channels: 3, background: '#000' } }).png().toBuffer();
    let maskedSteps = 0;
    for (let i = 0; i < input.steps.length; i++) {
      const step = input.steps[i]!;
      await step.execute();
      // Whole-frame replacement avoids DOM masking races, hidden fields, overlays and secret thumbnails.
      const masked = step.visibility !== 'public';
      if (masked) maskedSteps++;
      const frame = masked ? black : await sharp(await input.browser.screenshot())
        .resize(p.width, p.height, { fit: 'contain', background: '#000' }).png().toBuffer();
      const start = Math.floor(i * p.seconds / input.steps.length);
      const end = Math.floor((i + 1) * p.seconds / input.steps.length);
      for (let n = start; n < end; n++) writeFileSync(join(scratch, `in-${String(n).padStart(3, '0')}.png`), frame);
    }
    stage = 'encode';
    const video = join(scratch, 'showcase.mp4');
    await run(input.tools.ffmpeg, ['-v', 'error', '-y', '-threads', '1', '-framerate', '1', '-i', join(scratch, 'in-%03d.png'),
      '-c:v', 'libx264', '-threads', '1', '-pix_fmt', 'yuv420p', '-r', '1', video]);
    stage = 'probe';
    const probe = JSON.parse(await run(input.tools.ffprobe, ['-v', 'error', '-show_entries',
      'format=duration:stream=nb_frames', '-of', 'json', video]));
    const durationSeconds = Number(probe.format?.duration);
    if (durationSeconds !== p.seconds || Number(probe.streams?.[0]?.nb_frames) !== p.seconds) throw new Error('Motion duration/frame verification failed');
    stage = 'decode';
    await run(input.tools.ffmpeg, ['-v', 'error', '-threads', '1', '-i', video, '-threads', '1', join(scratch, 'out-%03d.png')]);
    const frames = readdirSync(scratch).filter(f => /^out-\d+\.png$/.test(f));
    if (frames.length !== p.seconds) throw new Error('Motion decode incomplete');
    stage = 'ocr';
    let canaryHits = 0;
    for (const frame of frames) {
      const text = normalize(await run(input.tools.tesseract, [join(scratch, frame), 'stdout', '--psm', '11']));
      canaryHits += input.canaries.filter(c => text.includes(normalize(c))).length;
      if (canaryHits) throw new Error('Motion canary detected; classify the sensitive step and retry');
    }
    stage = 'publish';
    const bytes = readFileSync(video);
    const evidence = { level: 'E4', cell: 'BROWSER-RUN-TO-MOTION-LIVE', runId,
      durationSeconds, decodedFrames: frames.length, canaryHits, maskedSteps,
      sha256: createHash('sha256').update(bytes).digest('hex') };
    mkdirSync(input.outputDir, { recursive: true });
    publishDir = join(input.outputDir, runId);
    mkdirSync(publishDir);
    writeFileSync(join(publishDir, 'showcase.mp4'), bytes);
    writeFileSync(join(publishDir, 'E4.json'), JSON.stringify(evidence, null, 2) + '\n');
    input.observe('browser.motion.published', evidence);
    return { videoPath: join(publishDir, 'showcase.mp4'), evidence };
  } catch {
    if (publishDir) rmSync(publishDir, { recursive: true, force: true });
    input.observe('browser.motion.blocked', { runId, stage, recovery: 'Check capture classification and encoder/OCR tools; rerun before sharing.' });
    // Never propagate page text, raw tool output or secrets from action errors.
    throw new Error(`Browser motion export blocked at ${stage}; inspect capture classification and local tools, then retry`);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}
