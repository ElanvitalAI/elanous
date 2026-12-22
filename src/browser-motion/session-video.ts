// Caption-card video from the existing redacted storyboard. No browser pixels are published.
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { ffmpeg, probeDuration } from '../video-pipeline/recipes/ffmpeg.js';
import type { MotionStoryboard } from './session-to-motion.js';

export function motionPolicy() {
  const raw = parse(readFileSync(new URL('../../graphs/policies/browser-scene-motion.yaml', import.meta.url), 'utf8'));
  const bounded = (key: string, min: number, max: number) => {
    const value = Number(raw[key]);
    if (!Number.isFinite(value)) throw new Error(`Invalid motion policy: ${key}`);
    return Math.max(min, Math.min(max, Math.floor(value)));
  };
  return { seconds: bounded('duration_seconds', 1, 30), timeoutMs: bounded('render_timeout_ms', 1, 180_000),
    fps: bounded('fps', 1, 60), width: bounded('width', 160, 1920) & ~1, height: bounded('height', 90, 1080) & ~1 };
}

export interface MotionTools {
  ffmpeg: typeof ffmpeg;
  probeDuration: typeof probeDuration;
}
export const liveMotionTools: MotionTools = { ffmpeg, probeDuration };

/** Publish only a decoded, duration-checked MP4; failed renders leave no partial delivery. */
export function renderStoryboardVideo(storyboard: MotionStoryboard, dir: string, tools: MotionTools = liveMotionTools) {
  if (!storyboard.shots.length || storyboard.shots.some(shot => shot.redacted !== true))
    throw new Error('Motion requires a non-empty redacted storyboard');
  const policy = motionPolicy();
  mkdirSync(dir, { recursive: true });
  const stage = mkdtempSync(join(resolve(dir), '.render-'));
  const started = performance.now();
  try {
    const filters = storyboard.shots.map((shot, i) => {
      // Relative numeric filenames keep arbitrary paths and captions out of FFmpeg's filter syntax.
      writeFileSync(join(stage, `${i}.txt`), shot.sentence);
      const start = i * policy.seconds / storyboard.shots.length;
      const end = (i + 1) * policy.seconds / storyboard.shots.length;
      return `drawtext=textfile=${i}.txt:expansion=none:fontcolor=white:fontsize=24:x=24:y=(h-text_h)/2:enable='gte(t,${start})*lt(t,${end})'`;
    });
    const result = tools.ffmpeg(['-f', 'lavfi', '-i', `color=c=0x182030:s=${policy.width}x${policy.height}:r=${policy.fps}`,
      '-vf', filters.join(','), '-t', String(policy.seconds), '-an', '-c:v', 'libx264', '-preset', 'ultrafast',
      '-threads', '1', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', 'video.mp4'], policy.timeoutMs, stage);
    if (!result.ok) throw new Error(`Motion render failed: ${result.err}`);
    const stagedVideo = join(stage, 'video.mp4');
    const measured = tools.probeDuration(stagedVideo);
    const renderMs = performance.now() - started;
    if (measured.dur !== policy.seconds || measured.frames !== policy.seconds * policy.fps)
      throw new Error(`Motion duration mismatch: ${JSON.stringify(measured)}`);
    if (renderMs > policy.timeoutMs) throw new Error('Motion render exceeded its policy budget');
    const videoPath = join(resolve(dir), 'video.mp4');
    renameSync(stagedVideo, videoPath);
    return { storyboard, videoPath, bytes: statSync(videoPath).size, renderMs, ...measured };
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}
