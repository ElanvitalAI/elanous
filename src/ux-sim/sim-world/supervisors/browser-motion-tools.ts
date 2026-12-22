// Synthetic process boundary: derive observations from renderer arguments and staged captions.
// This models tool I/O, not MP4 decoding; actual encoding belongs to the opt-in live test.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { MotionTools } from '../../../browser-motion/session-video.js';

export function syntheticMotionTools(fault?: 'timeout' | 'duration'): MotionTools {
  const result = (out = '', err = '') => ({ ok: !err, code: err ? 1 : 0, signal: null, out, err });
  const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
  return {
    ffmpeg(args, timeout, cwd) {
      const value = (key: string) => args[args.indexOf(key) + 1]!;
      if (args.includes('-ss')) {
        const video = read(value('-i'));
        return result(video.captions[Math.floor(Number(value('-ss')) / video.dur * video.captions.length)]);
      }
      if (!cwd || !timeout || !args.includes('-vf')) throw new Error('Missing render tool contract');
      writeFileSync(join(cwd, 'video.mp4'), 'incomplete render');
      if (fault === 'timeout') return result('', 'synthetic render timeout');
      const captions = [...value('-vf').matchAll(/textfile=(\d+\.txt)/g)]
        .map(match => readFileSync(join(cwd, match[1]!), 'utf8'));
      const dur = Number(value('-t'));
      const fps = Number(value('-i').match(/:r=(\d+)/)?.[1]);
      writeFileSync(join(cwd, 'video.mp4'), JSON.stringify({ dur, fps, captions }));
      return result();
    },
    probeDuration(path) {
      try {
        const video = read(path);
        const dur = fault === 'duration' ? video.dur - 1 : video.dur;
        return { dur, fps: video.fps, frames: dur * video.fps };
      } catch { return { dur: null, fps: null, frames: null, why: 'Synthetic artifact is invalid' }; }
    },
  };
}
