import { test, expect } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { composeStoryboard, renderStoryboard, type StoryboardEdl } from './hyperframes.js';

test('silent still-only storyboard passes without loudness readings', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'storyboard-silent-'));
  try {
    const photo = join(dir, 'photo.png'); writeFileSync(photo, 'photo');
    const run: NonNullable<StoryboardEdl['run']> = (bin, args) => {
      const result = { ok: true, code: 0, signal: null, out: '', err: '' };
      if (bin === 'hyperframes') writeFileSync(args[args.indexOf('-o') + 1], 'rendered');
      if (bin === 'ffprobe') result.out = JSON.stringify({ streams: [{ width: 1280, height: 720 }], format: { duration: '2' } });
      return result;
    };
    const result = await renderStoryboard(composeStoryboard({ outputDir: join(dir, 'out'), width: 1280, height: 720, run,
      shots: [{ file: photo, kind: 'still', duration: 2, caption: 'Still' }] }));
    expect(result.outcome).toBe('ok');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('composes four mixed shots and publishes only after measured QC', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'storyboard-test-'));
  try {
    const files = ['capture1', 'capture2', 'terminal', 'still.png'].map((name) => {
      const file = join(dir, name); writeFileSync(file, name); return file;
    });
    let failure = '';
    let html = '';
    const run: NonNullable<StoryboardEdl['run']> = (bin, args, _timeout, cwd) => {
      const result = { ok: true, code: 0, signal: null, out: '', err: '' };
      if (bin === 'hyperframes') {
        if (failure === 'renderer') return { ...result, ok: false, code: null };
        html = readFileSync(join(cwd!, 'index.html'), 'utf8');
        writeFileSync(args[args.indexOf('-o') + 1], 'rendered');
      } else if (bin === 'ffprobe') result.out = JSON.stringify({ streams: [{ width: 1280, height: 720 }], format: { duration: '8' } });
      else if (args.includes('blackframe=amount=98:threshold=32')) result.err = failure === 'black' ? 'frame:1 pblack:100' : '';
      else result.err = 'mean_volume: -18.0 dB\nmax_volume: -2.0 dB';
      return result;
    };
    const kinds = ['capture', 'capture', 'terminal', 'still'] as const;
    const edl: StoryboardEdl = { outputDir: join(dir, 'out'), width: 1280, height: 720, run,
      shots: files.map((file, i) => ({ file, kind: kinds[i], duration: 2, caption: `Shot ${i + 1}` })) };
    const project = composeStoryboard(edl);
    expect(project.timeline.map((shot) => shot.start)).toEqual([0, 2, 4, 6]);
    expect(project.duration).toBe(8);
    const result = await renderStoryboard(project);
    expect(result.outcome).toBe('ok');
    if (result.outcome !== 'ok') throw Error(result.reason);
    expect(readFileSync(result.master, 'utf8')).toBe('rendered');
    expect(html).toContain('<img id="clip-3"');
    expect(html).toContain('src="clip-3.png" data-source-kind="still" data-start="6" data-duration="2"');
    expect(html).toContain('<video id="clip-0"');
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
