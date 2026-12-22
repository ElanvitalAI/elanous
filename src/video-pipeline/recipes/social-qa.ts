/** Social pack: deterministic renderer first; perceive.av reviews the muted result, never renders it. */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { ffmpeg, run } from './ffmpeg.js';
import type { Recipe } from './types.js';

export interface Box { x: number; y: number; w: number; h: number }
export interface SocialSpan {
  start: number; end: number;
  /** Envelope of the subject over this entire span, in normalized master coordinates. */
  subject: Box; caption: string; keyText?: Box[];
}
export interface SocialInput {
  master: string; rights: 'owned' | 'consented'; engine: string; spans: SocialSpan[];
}
export interface SocialFinding { start: number; end: number; reason: string }
/** Pending WEAVE-PERCEIVE-AV-ADAPTER integration: no direct provider or paid client here.
 * Paid AV escalation belongs to that adapter's shared spend meter, and only flagged spans.
 * This muted profile only requests subscription frames; missing review fails closed. */
export type SocialReviewer = (request: {
  node: 'perceive.av'; mode: 'subscription-frames'; path: string; muted: true;
  phoneWidth: number; spans: { start: number; end: number }[];
}) => Promise<{ status: 'reviewed' | 'needs-human'; findings: SocialFinding[] }>;

export function socialPolicy() {
  const raw = parse(readFileSync(new URL('../../../graphs/policies/motion-social.yaml', import.meta.url), 'utf8'));
  const number = (key: string, lo: number, hi: number) => {
    if (!Number.isFinite(raw[key])) throw new Error(`Invalid Social policy: ${key}`);
    return Math.max(lo, Math.min(hi, raw[key]));
  };
  if (!raw || raw.version !== 1 || !Array.isArray(raw.allowed_engines) || !Array.isArray(raw.denied_engines)) throw new Error('Invalid Social policy');
  return { phone: number('phone_width', 240, 480), width: Math.floor(number('output_width', 360, 2160) / 18) * 18,
    safe: number('title_safe', 0.05, 0.25), font: number('caption_phone_px', 16, 32),
    cps: number('max_caption_chars_per_second', 10, 24),
    lines: Math.floor(number('max_caption_lines', 1, 4)), seconds: number('min_caption_seconds', 0.5, 5),
    allowed: raw.allowed_engines as string[], denied: raw.denied_engines as string[] };
}
const boxValid = (b: Box) => b && [b.x, b.y, b.w, b.h].every(Number.isFinite)
  && b.x >= 0 && b.y >= 0 && b.w > 0 && b.h > 0 && b.x + b.w <= 1 && b.y + b.h <= 1;
const filterPath = (path: string) => path.replace(/\\/g, '\\\\').replace(/'/g, "'\\''").replace(/[:;,\[\]]/g, '\\$&');

export const socialReframeQA: Recipe = async (ctx) => {
  const p = socialPolicy();
  const input = ctx.state.social_reframe as SocialInput;
  const findings: SocialFinding[] = [];
  const finish = (outcome: string, note: string, paths: string[] = []) => {
    const report = { profile: 'muted-phone', findings, outcome, note, phoneWidth: p.phone, muted: true };
    mkdirSync(ctx.workdir, { recursive: true });
    writeFileSync(join(ctx.workdir, 'social-qa.json'), JSON.stringify(report, null, 2));
    ctx.log('social.reframe.qa', report);
    return { outcome, note, produced: { social_paths: paths, social_qa: report } };
  };
  if (!input || !['owned', 'consented'].includes(input.rights)) return finish('error', 'Owned or explicitly consenting content is required.');
  if (typeof input.engine !== 'string' || p.denied.some(e => e.toLowerCase() === input.engine.trim().toLowerCase())
      || !p.allowed.includes(input.engine)) return finish('error', 'Engine license is not allowed; human review required.');
  if (typeof input.master !== 'string' || !Array.isArray(input.spans) || !input.spans.length) return finish('error', 'Master and timed subject envelopes are required.');
  const probe = run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:format=duration', '-of', 'json', input.master]);
  let w: number, h: number, duration: number;
  try { const meta = JSON.parse(probe.out); w = meta.streams[0].width; h = meta.streams[0].height; duration = Number(meta.format.duration); }
  catch { return finish('unmeasurable', 'Cannot measure master dimensions and duration.'); }
  if (!probe.ok || ![w, h, duration].every(v => Number.isFinite(v) && v > 0) || Math.abs(w / h - 16 / 9) > 0.01)
    return finish('error', 'A measured 16:9 master is required.');
  const width = p.width, height = width * 16 / 9;
  const cropW = Math.floor(h * 9 / 16 / 2) * 2;
  const font = Math.ceil(p.font * width / p.phone);
  const lineHeight = font * 1.25;
  const maxChars = Math.floor(width * (1 - 2 * p.safe) / font);
  const filters: string[] = [];
  const folder = join(ctx.workdir, 'social');
  mkdirSync(folder, { recursive: true });
  let previous = 0;
  for (const [i, s] of input.spans.entries()) {
    const flag = (reason: string) => findings.push({ start: s.start, end: s.end, reason });
    if (!s || typeof s !== 'object') return finish('error', 'Invalid timed subject envelope.');
    if (![s.start, s.end].every(Number.isFinite) || s.start !== previous || s.end <= s.start || s.end > duration) {
      flag('Invalid or incomplete timeline.'); break;
    }
    previous = s.end;
    if (!boxValid(s.subject)) { flag('Subject outside master frame or missing envelope.'); continue; }
    const x = Math.floor(Math.max(0, Math.min(w - cropW, (s.subject.x + s.subject.w / 2) * w - cropW / 2)) / 2) * 2;
    const inside = (b: Box, margin: number) => boxValid(b) && b.x * w >= x + cropW * margin
      && (b.x + b.w) * w <= x + cropW * (1 - margin) && b.y >= margin && b.y + b.h <= 1 - margin;
    if (!inside(s.subject, 0)) flag('Subject outside social frame; recut this span.');
    if (s.keyText && (!Array.isArray(s.keyText) || s.keyText.some(b => !inside(b, p.safe)))) flag('Key text outside title-safe; recompose this span.');
    const caption = typeof s.caption === 'string' ? s.caption.trim() : '';
    const lines: string[] = [''];
    for (const word of caption.split(/\s+/)) {
      if (word.length > maxChars) { flag('Caption word exceeds phone width.'); break; }
      const last = lines.length - 1;
      if (lines[last]!.length + word.length + (lines[last] ? 1 : 0) > maxChars) lines.push(word);
      else lines[last] += (lines[last] ? ' ' : '') + word;
    }
    if (!caption || /[^\x20-\x7e\s]/.test(caption) || lines.length > p.lines || s.end - s.start < p.seconds || caption.length / (s.end - s.start) > p.cps)
      flag('Caption unreadable at muted phone width; shorten or retime it.');
    const captionFile = join(folder, `caption-${i}.txt`);
    writeFileSync(captionFile, lines.join('\n'));
    const y = Math.floor(height * (1 - p.safe) - lines.length * lineHeight);
    filters.push(`[0:v]trim=start=${s.start}:end=${s.end},setpts=PTS-STARTPTS,crop=${cropW}:${h}:${x}:0,scale=${width}:${height},setsar=1,`
      + `drawtext=font=monospace:textfile='${filterPath(captionFile)}':expansion=none:fontsize=${font}:fontcolor=white:box=1:boxcolor=black:line_spacing=${lineHeight - font}:x=${Math.ceil(width * p.safe)}:y=${y}[s${i}]`);
  }
  if (previous !== duration) findings.push({ start: previous, end: duration, reason: 'Timeline does not cover the master.' });
  if (findings.length) return finish('error', 'Deterministic QC blocked export; repair the flagged spans.');
  const path = join(folder, 'reels_9x16.mp4');
  filters.push(input.spans.map((_, i) => `[s${i}]`).join('') + `concat=n=${input.spans.length}:v=1:a=0[out]`);
  const rendered = ffmpeg(['-i', input.master, '-filter_complex', filters.join(';'), '-map', '[out]', '-map', '0:a?', '-c:a', 'aac', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path]);
  if (!rendered.ok) return finish('error', 'Social renderer failed; no export released.');
  const reviewer = ctx.state.social_reviewer as SocialReviewer | undefined;
  if (typeof reviewer !== 'function') return finish('unmeasurable', 'Subscription frame reviewer unavailable; human review required.');
  try {
    const review = await reviewer({ node: 'perceive.av', mode: 'subscription-frames', path, muted: true, phoneWidth: p.phone,
      spans: input.spans.map(({ start, end }) => ({ start, end })) });
    if (review.status !== 'reviewed' || !Array.isArray(review.findings)) return finish('unmeasurable', 'Frame review incomplete; human review required.');
    for (const f of review.findings) {
      if (![f.start, f.end].every(Number.isFinite) || f.start < 0 || f.end <= f.start || f.end > duration || !f.reason)
        return finish('unmeasurable', 'Invalid reviewer timecode; human review required.');
      findings.push(f);
    }
  } catch { return finish('unmeasurable', 'Frame reviewer failed; human review required.'); }
  return findings.length ? finish('error', 'Frame review flagged spans; recompose before delivery.')
    : finish('ok', 'Subject retained; captions and key text title-safe; muted-phone review passed.', [path]);
};
