import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { debug } from '../../debug/log.js';
import type { KitNodeHandler } from '../../graph-runner/kit-nodes/shared.js';
import { perceiveAv, type PerceiveAv, type AvEvent } from './perceive-av.js';

const stamp = (s: number) => {
  const ms = Math.round(s * 1000);
  return `${String(Math.floor(ms / 3600000)).padStart(2, '0')}:${String(Math.floor(ms / 60000) % 60).padStart(2, '0')}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`;
};
const text = (s: string) => s.replace(/[\r\n<>]/g, ' ').trim();

/** The graph's real entry point. Only the perceive.av transport is substituted by a synthetic scene. */
export function createMotionLectureNode(perceive: PerceiveAv = perceiveAv): KitNodeHandler {
  return async ({ inputs, artifactsDir }) => {
    const evidence = { executor: 'kit', kit: 'motion-lecture', node: 'perceive.av' };
    const handoff = (reason: string, detail: string) => {
      debug.log('motion.lecture', 'handoff', { reason });
      return { ok: false, outcome: 'handoff', result: { status: 'needs-human', reason, detail }, evidence };
    };
    const consent = inputs.consent;
    if (consent !== 'own' && consent !== 'consenting') return handoff('consent-required', 'Use only your own or explicitly consenting lecture content.');
    const p = parse(readFileSync(resolve(import.meta.dir, '../../../graphs/policies/motion-lecture.yaml'), 'utf8'));
    const bounded = (key: string, min: number, max: number) => {
      const n = p[key];
      if (typeof n !== 'number' || !Number.isFinite(n)) throw new Error(`Invalid lecture policy: ${key}`);
      return Math.min(max, Math.max(min, n));
    };
    const tolerance = bounded('subtitle_tolerance_s', 0, 1);
    const minChapters = Math.ceil(bounded('min_chapters', 1, 100));
    const maxDuration = bounded('max_duration_s', 1, 86400);
    const maxEvents = bounded('max_events', 1, 100000);
    const duration = inputs.durationSec;
    if (typeof inputs.recording !== 'string' || !inputs.recording.trim() ||
        typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0 || duration > maxDuration) {
      return handoff('invalid-recording', 'Provide a recording and its finite positive duration in seconds.');
    }
    let av;
    try { av = await perceive({ recording: inputs.recording, consent, durationSec: duration, language: 'ko' }); }
    catch { return handoff('perception-failed', 'Perception failed. Retry through the AV adapter.'); }
    if (av?.node !== 'perceive.av') return handoff('invalid-perception', 'Expected a perceive.av result.');
    if (av.mode !== 'audio-video') {
      const reason = av.reason ?? 'audio-unsupported';
      const detail = reason === 'key-missing' ? 'Key missing. Configure a vault secret handle through eln secret; never paste credentials here.'
        : reason === 'monthly-cap-exceeded' ? 'Monthly budget cap exceeded. Subscription CLI frame-only results cannot verify speech or subtitle timing.'
        : 'Audio evidence unavailable. Connect the AV adapter or supply a verified audio-capable result.';
      return handoff(reason, detail);
    }
    if (!Array.isArray(av.events) || !av.events.length || av.events.length > maxEvents || av.events.some((e: AvEvent) =>
      !e || !['slide', 'speaker', 'speech'].includes(e.kind) || !Number.isFinite(e.startSec) || !Number.isFinite(e.endSec) ||
      e.startSec < 0 || e.endSec < e.startSec || e.endSec > duration || typeof e.text !== 'string' || !text(e.text) ||
      (e.kind === 'speech' && (e.endSec <= e.startSec || e.language !== 'ko' || typeof e.speaker !== 'string' || !e.speaker.trim())))) {
      return handoff('invalid-events', 'Review event timing, speaker labels and Korean transcript evidence.');
    }
    const events = [...av.events].sort((a, b) => a.startSec - b.startSec);
    const speech = events.filter(e => e.kind === 'speech');
    const slides = events.filter(e => e.kind === 'slide');
    if (!speech.length || !slides.length) return handoff('missing-evidence', 'Speech and slide evidence are both required.');
    const boundaries = new Set([0]);
    for (const e of events.filter(e => e.kind !== 'speech')) {
      const aligned = speech.find(s => Math.abs(s.startSec - e.startSec) <= tolerance);
      const start = aligned?.startSec ?? e.startSec;
      if (start < duration) boundaries.add(start);
    }
    const starts = [...boundaries].sort((a, b) => a - b).filter((s, i, all) => i === 0 || s - all[i - 1]! > tolerance);
    const chapters = starts.map((startSec, i) => {
      const endSec = starts[i + 1] ?? duration;
      const spoken = speech.filter(s => s.startSec < endSec && s.endSec > startSec);
      const slide = slides.filter(s => s.startSec <= startSec + tolerance).at(-1);
      return { startSec, endSec, title: slide ? text(slide.text) : 'Introduction',
        speakers: [...new Set(spoken.map(s => s.speaker))],
        summary: spoken.map(s => text(s.text)).join(' ') };
    });
    if (chapters.length < minChapters || chapters.some(c => !c.summary)) {
      return handoff('insufficient-chapters', 'Review slide and speaker boundaries; each chapter needs speech evidence.');
    }
    const srt = speech.map((e, i) => `${i + 1}\n${stamp(e.startSec)} --> ${stamp(e.endSec)}\n${text(e.text)}\n`).join('\n');
    const summary = '# Lecture summary\n\n' + chapters.map(c => `## ${stamp(c.startSec)} ${c.title}\n\n${c.summary}`).join('\n\n') + '\n';
    await mkdir(artifactsDir, { recursive: true });
    const folder = await mkdtemp(join(artifactsDir, 'lecture-'));
    const manifest = { status: 'ready', source: 'perceive.av', consent, durationSec: duration,
      chapters: chapters.length, subtitleLanguage: 'ko', timing: 'preserved-from-perception',
      summaryKind: 'extractive', files: ['chapters.json', 'subtitles.ko.srt', 'summary.md'] };
    try {
      await writeFile(join(folder, 'chapters.json'), JSON.stringify(chapters, null, 2) + '\n');
      await writeFile(join(folder, 'subtitles.ko.srt'), srt);
      await writeFile(join(folder, 'summary.md'), summary);
      // Manifest is the completion marker: incomplete deliveries are never advertised as ready.
      await writeFile(join(folder, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
    } catch (error) { await rm(folder, { recursive: true, force: true }); throw error; }
    debug.log('motion.lecture', 'delivered', { chapters: chapters.length, subtitles: speech.length });
    return { ok: true, outcome: 'ok', result: { ...manifest, folder }, evidence };
  };
}
