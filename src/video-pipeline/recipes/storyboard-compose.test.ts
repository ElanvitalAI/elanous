import { test, expect } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { composeStoryboard, renderStoryboard, type StoryboardEdl } from './hyperframes.js';

test('composes four mixed shots and publishes only after measured QC', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'storyboard-test-'));
  try {
    const files = ['capture1', 'capture2', 'terminal', 'generated'].map((name) => {
      const file = join(dir, name); writeFileSync(file, name); return file;
    });
    let failure = '';
    const run: NonNullable<StoryboardEdl['run']> = (bin, args) => {
      const result = { ok: true, code: 0, signal: null, out: '', err: '' };
      if (bin === 'hyperframes') {
        if (failure === 'renderer') return { ...result, ok: false, code: null };
        writeFileSync(args[args.indexOf('-o') + 1], 'rendered');
      } else if (bin === 'ffprobe') result.out = JSON.stringify({ streams: [{ width: 1280, height: 720 }], format: { duration: '8' } });
      else if (args.includes('blackframe=amount=98:threshold=32')) result.err = failure === 'black' ? 'frame:1 pblack:100' : '';
      else result.err = 'mean_volume: -18.0 dB\nmax_volume: -2.0 dB';
      return result;
    };
    const kinds = ['capture', 'capture', 'terminal', 'generated'] as const;
    const edl: StoryboardEdl = { outputDir: join(dir, 'out'), width: 1280, height: 720, run,
      shots: files.map((file, i) => ({ file, kind: kinds[i], duration: 2, caption: `Shot ${i + 1}` })) };
    const project = composeStoryboard(edl);
    expect(project.timeline.map((shot) => shot.start)).toEqual([0, 2, 4, 6]);
    expect(project.duration).toBe(8);
    const result = await renderStoryboard(project);
    expect(result.outcome).toBe('ok');
    if (result.outcome !== 'ok') throw Error(result.reason);
    expect(readFileSync(result.master, 'utf8')).toBe('rendered');
    expect(readFileSync(result.subtitles, 'utf8')).toContain('00:00:06,000 --> 00:00:08,000\nShot 4');
    for (const issue of ['renderer', 'black', 'missing']) {
      failure = issue;
      const outputDir = join(dir, issue);
      const shots = issue === 'missing' ? [{ ...edl.shots[0], file: join(dir, 'absent') }] : edl.shots;
      const failed = await renderStoryboard(composeStoryboard({ ...edl, outputDir, shots }));
      expect(failed.outcome).not.toBe('ok');
      expect('reason' in failed && failed.reason.length > 0).toBe(true);
      expect(existsSync(join(outputDir, 'master.mp4'))).toBe(false);
      expect(existsSync(join(outputDir, 'subtitles.srt'))).toBe(false);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
