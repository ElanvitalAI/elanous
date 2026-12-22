import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as media from '../../../video-pipeline/recipes/ffmpeg.js';
import { FILM } from '../../../video-pipeline/recipes/film.js';
import { socialPolicy, type SocialInput, type SocialReviewer } from '../../../video-pipeline/recipes/social-qa.js';

// Synthetic media IO at the real recipe door. This proves routing, crop/filter generation,
// deterministic QC and review order, not ffmpeg rasterization or a live model's recall.
// Process lifecycle edges (setsid/double-fork/sync-busy/reaper/windows/inherited-fd):
// n/a: no new process owner; the existing media runner owns subprocess lifecycle.
let root: string, calls: string[], renderArgs: readonly string[], input: SocialInput;
let probe: ReturnType<typeof spyOn>, render: ReturnType<typeof spyOn>;
const ok = { ok: true, code: 0, signal: null, out: '', err: '' };
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'social-proof-'));
  calls = []; renderArgs = [];
  input = { master: join(root, 'owned.mp4'), rights: 'owned', engine: 'Manim', spans: [
    { start: 0, end: 2, subject: { x: 0.75, y: 0.2, w: 0.1, h: 0.6 }, caption: 'New feature',
      keyText: [{ x: 0.76, y: 0.3, w: 0.08, h: 0.1 }] },
  ] };
  probe = spyOn(media, 'run').mockImplementation(() => {
    calls.push('probe');
    return { ...ok, out: JSON.stringify({ streams: [{ width: 1920, height: 1080 }], format: { duration: '2' } }) };
  });
  render = spyOn(media, 'ffmpeg').mockImplementation(args => {
    calls.push('render'); renderArgs = args;
    writeFileSync(args.at(-1)!, 'synthetic render IO receipt'); return ok;
  });
});
afterEach(() => { probe.mockRestore(); render.mockRestore(); rmSync(root, { recursive: true, force: true }); });
const pass: SocialReviewer = async request => {
  calls.push('subscription-frames');
  expect(request).toMatchObject({ node: 'perceive.av', mode: 'subscription-frames', muted: true, phoneWidth: 360, spans: [{ start: 0, end: 2 }] });
  return { status: 'reviewed', findings: [] };
};
const door = (reviewer: SocialReviewer | undefined = pass) => FILM['reframe-social']!({ workdir: root,
  state: { social_reframe: input, social_reviewer: reviewer }, log: event => calls.push(event) });

test('C1/U1: real Social door crops the right-side subject and burns readable title-safe captions before frame review', async () => {
  const result = await door();
  expect(result.outcome).toBe('ok');
  expect(calls).toEqual(['probe', 'render', 'subscription-frames', 'social.reframe.qa']);
  const filter = renderArgs[renderArgs.indexOf('-filter_complex') + 1]!;
  expect(filter).toContain('crop=606:1080:1232:0,scale=1080:1920');
  expect(filter).toContain('fontsize=54'); // 54 / 1080 * 360 = 18px at phone width.
  expect(filter).toContain('x=108:y=1660'); // caption's entire line is inside 10% title-safe.
  expect(filter).toContain('expansion=none');
  expect(renderArgs).toContain('0:a?'); // preserve master audio; only the review is muted.
  expect(readFileSync(join(root, 'social/caption-0.txt'), 'utf8')).toBe('New feature');
  expect(result.produced?.social_paths).toEqual([join(root, 'social/reels_9x16.mp4')]);
  expect(JSON.parse(readFileSync(join(root, 'social-qa.json'), 'utf8')).findings).toEqual([]);
});

test('E1: planted subject outside frame is timed and blocked; repair the envelope and the same door passes', async () => {
  input.spans[0]!.subject.x = 0.95;
  const bad = await door();
  expect(bad.outcome).toBe('error');
  expect(bad.produced?.social_paths).toEqual([]);
  expect((bad.produced?.social_qa as any).findings).toEqual([{ start: 0, end: 2, reason: 'Subject outside master frame or missing envelope.' }]);
  expect(calls).not.toContain('render');
  expect(calls).not.toContain('subscription-frames');
  input.spans[0]!.subject.x = 0.75;
  expect((await door()).outcome).toBe('ok');
});

test('wide subject, unsafe key text and unreadable captions cannot pass deterministic QC', async () => {
  for (const mutate of [
    () => { input.spans[0]!.subject = { x: 0.5, y: 0.2, w: 0.4, h: 0.6 }; },
    () => { input.spans[0]!.keyText![0]!.x = 0; },
    () => { input.spans[0]!.caption = 'X'.repeat(60); },
    () => { input.spans[0]!.caption = ''; },
    () => { input.spans[0]!.caption = 'New feature with much more text to read'; },
    () => { input.spans[0]!.start = 1; },
  ]) {
    const saved = structuredClone(input); mutate();
    expect((await door()).outcome).toBe('error'); input = saved;
  }
  expect(render).not.toHaveBeenCalled();
});

test('rights and denied licenses block before any media access', async () => {
  for (const engine of ['Remotion', 'Fish Speech', 'AudioCraft', 'unknown']) {
    input.engine = engine; expect((await door()).outcome).toBe('error');
  }
  input.engine = 'Manim'; input.rights = 'unknown' as any;
  expect((await door()).outcome).toBe('error'); expect(probe).not.toHaveBeenCalled();
});

test('render failure, missing/failed reviewer, and reviewer off-frame event never release exports', async () => {
  render.mockImplementationOnce(() => ({ ...ok, ok: false, code: 1 }));
  expect((await door()).outcome).toBe('error');
  expect((await FILM['reframe-social']!({ workdir: root, state: { social_reframe: input }, log: () => {} })).outcome).toBe('unmeasurable');
  expect((await door(async () => { throw new Error('offline'); })).outcome).toBe('unmeasurable');
  const result = await door(async () => ({ status: 'reviewed', findings: [{ start: 1, end: 2, reason: 'Subject leaves frame.' }] }));
  expect(result.outcome).toBe('error'); expect(result.produced?.social_paths).toEqual([]);
  expect((result.produced?.social_qa as any).findings[0].start).toBe(1);
  expect((await door(async () => ({ status: 'reviewed', findings: [{ start: 2, end: 1, reason: 'invalid' }] }))).outcome).toBe('unmeasurable');
});

test('policy supplies the allowed OSS engines and muted phone ruler', () => {
  expect(socialPolicy().allowed).toEqual(['Manim', 'Three.js', 'Chatterbox']);
  expect(socialPolicy().font).toBe(18);
});

test('synthetic owned master renders a retained subject and visible captions at actual phone width', async () => {
  probe.mockRestore(); render.mockRestore();
  const source = media.ffmpeg(['-f', 'lavfi', '-i', 'color=c=black:s=1920x1080:d=2:r=24', '-vf',
    'drawbox=x=1440:y=216:w=192:h=648:color=white:t=fill', '-c:v', 'libx264', '-preset', 'ultrafast', input.master]);
  expect(source.ok).toBe(true);
  const result = await door(async request => {
    const dimensions = media.run('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height,codec_type', '-of', 'json', request.path]);
    expect(JSON.parse(dimensions.out).streams).toEqual([{ codec_type: 'video', width: 1080, height: 1920 }]);
    const pixels = (crop: string, statistic: string) => {
      const measured = media.run('ffmpeg', ['-hide_banner', '-i', request.path, '-vf',
        `scale=360:640,${crop},signalstats,metadata=print`, '-frames:v', '1', '-f', 'null', '-']);
      expect(measured.ok).toBe(true);
      const match = measured.err.match(new RegExp(`lavfi.signalstats.${statistic}=([0-9.]+)`));
      expect(match).not.toBeNull(); return Number(match![1]);
    };
    expect(pixels('crop=30:30:150:170', 'YAVG')).toBeGreaterThan(200); // retained white subject
    expect(pixels('crop=288:32:36:550', 'YMAX')).toBeGreaterThan(200); // visible burnt-in caption
    expect(pixels('crop=360:60:0:580', 'YMAX')).toBeLessThan(30); // no caption below title-safe
    return { status: 'reviewed', findings: [] }; // synthetic reviewer, no paid or live model call
  });
  expect(result.outcome).toBe('ok');
}, 30000);
