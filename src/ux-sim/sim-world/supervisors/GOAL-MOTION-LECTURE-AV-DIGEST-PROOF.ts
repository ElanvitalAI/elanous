import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createMotionLectureNode } from '../../../kit/motion-lecture/digest.js';
import type { AvEvent } from '../../../kit/motion-lecture/perceive-av.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
// Ten-minute synthetic OWN lecture; oracle is the fixture timeline, not the output generator.
export const lectureEvents: AvEvent[] = Array.from({ length: 6 }, (_, i) => [
  { kind: 'slide' as const, startSec: i * 100, endSec: i * 100, text: `Lesson ${i + 1}` },
  { kind: 'speaker' as const, startSec: i * 100, endSec: i * 100, text: `Speaker ${i % 2}` },
  { kind: 'speech' as const, startSec: i * 100 + 0.2, endSec: i * 100 + 24.8,
    speaker: `Speaker ${i % 2}`, language: 'ko', text: `강의 ${i + 1}의 핵심 내용을 설명합니다.` },
]).flat();
export const request = (artifactsDir: string) => ({ kitName: 'motion-lecture', normalizedAction: '',
  root, artifactsDir, inputs: { recording: 'own-lecture-fixture.webm', consent: 'own', durationSec: 600 } });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MOTION-LECTURE-AV-DIGEST-PROOF',
  title: 'Ten-minute lecture: aligned chapters, Korean SRT and delivery; degraded audio is a handoff',
  async run(ctx) {
    let calls = 0;
    const node = createMotionLectureNode(async input => {
      calls++;
      if (input.language !== 'ko' || input.consent !== 'own' || input.durationSec !== 600) throw new Error('Incorrect AV request');
      return { node: 'perceive.av', mode: 'audio-video', events: lectureEvents };
    });
    const req = request(join(ctx.universeRoot, 'deliveries'));
    const r = await node(req);
    const result = r.result as { folder?: string };
    if (!r.ok || !result.folder || calls !== 1) return simWorldFailure('Lecture entry did not deliver');
    const chapters = JSON.parse(readFileSync(join(result.folder, 'chapters.json'), 'utf8'));
    const manifest = JSON.parse(readFileSync(join(result.folder, 'manifest.json'), 'utf8'));
    const summary = readFileSync(join(result.folder, 'summary.md'), 'utf8');
    const srt = readFileSync(join(result.folder, 'subtitles.ko.srt'), 'utf8');
    const stamps = [...srt.matchAll(/(\d{2}):(\d{2}):(\d{2}),(\d{3})/g)].map(m =>
      Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000);
    if (chapters.length < 5 || manifest.status !== 'ready' || manifest.durationSec !== 600 || stamps.length !== 12) {
      return simWorldFailure('Missing chapters, subtitle cues or completed manifest');
    }
    for (let i = 0; i < 6; i++) {
      if (Math.abs(stamps[i * 2]! - (i * 100 + 0.2)) > 0.5 ||
          Math.abs(stamps[i * 2 + 1]! - (i * 100 + 24.8)) > 0.5 ||
          Math.abs(chapters[i].startSec - i * 100) > 0.5 || chapters[i].title !== `Lesson ${i + 1}` ||
          chapters[i].speakers[0] !== `Speaker ${i % 2}` || !summary.includes(`강의 ${i + 1}`) || !srt.includes(`강의 ${i + 1}`)) {
        return simWorldFailure('Slide, speaker, speech or Korean subtitle alignment failed');
      }
    }
    const noConsent = await node({ ...req, inputs: { ...req.inputs, consent: 'unknown' } });
    if (noConsent.ok || calls !== 1) return simWorldFailure('Consent did not gate perception');
    for (const reason of ['monthly-cap-exceeded', 'key-missing'] as const) {
      // Adapter response boundary only: the upstream meter itself is NOT simulated or claimed proven here.
      const degraded = createMotionLectureNode(async () => ({ node: 'perceive.av', mode: 'frame-only', reason, events: lectureEvents }));
      const refusal = await degraded(req);
      if (refusal.ok || (refusal.result as { reason: string }).reason !== reason || 'folder' in (refusal.result as object)) {
        return simWorldFailure('Frame-only fallback falsely advertised a subtitled lecture');
      }
    }
    ctx.recorder.event('motion.lecture.delivery', { chapters: chapters.length, cues: stamps.length / 2,
      durationSec: 600, paidCalls: 0, subtitleToleranceSec: 0.5, budgetEdge: 'adapter-response-only' });
    return { ok: true };
  },
}];
