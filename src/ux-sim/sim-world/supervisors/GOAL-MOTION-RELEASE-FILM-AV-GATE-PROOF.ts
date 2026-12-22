import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { releaseShowcase } from '../../../../scripts/release-loop/release-showcase.js';
import { showcaseFeatures } from '../../../video-pipeline/showcase-features.js';
import { measureReleaseFilm, type FilmReviewPorts, type PerceiveAv } from '../../../video-pipeline/release-film-gate.js';
import type { GraphContext } from '../../../../scripts/release-loop/node-verdict.js';
import type { SimWorldScenario } from '../types.js';

export const cleanReview: PerceiveAv = async request => ({ cards: [], flagged: [], complete: true,
  audioSupported: request.stage === 'av', costUsd: 0, budgetDowngraded: false, meter: request.meter });

export async function releaseFilmScene(defect: 'none' | 'qc' | 'av' | 'budget' | 'missing') {
  const root = mkdtempSync(join(tmpdir(), 'release-film-sim-'));
  const events: string[] = [];
  const realEncoder = !!Bun.which(process.env.ELANOUS_FFMPEG_BIN || 'ffmpeg') && !!Bun.which('ffprobe');
  const notes = '## Features\n- Export a project\n- Open result cards\n- Preview a scene';
  const critique = { schema: 'critique@1', t_start: 0, t_end: 0.45,
    channel: 'sync', severity: 'blocker', issue: 'Opening cue is out of sync.',
    shot_id: 'opening', evidence: 'Synthetic opening cue offset.', confidence: 1, provider: 'fixture',
    repair: { target_node: 'showcase-audio', param_patch: { offset: 0 } } } as const;
  const review: FilmReviewPorts = {
    measure: async film => {
      if (!readFileSync(film.master).includes('mdat') || film.duration !== 30) throw new Error('Invalid export');
      if (realEncoder) events.push('built');
      events.push('qc');
      return defect === 'qc' ? [critique] : realEncoder ? measureReleaseFilm(film) : [];
    },
    perceiveAv: defect === 'missing' ? undefined : async request => {
      events.push(request.stage);
      if (request.stage === 'av' && JSON.stringify(request.spans) !== '[{"start":0,"end":0.45}]')
        throw new Error('Paid AV received unflagged footage');
      return { ...await cleanReview(request),
        flagged: request.stage === 'frames' ? [{ start: 0, end: 0.45 }] : [],
        cards: request.stage === 'av' && defect === 'av' ? [critique] : [],
        costUsd: request.stage === 'av' && defect !== 'budget' ? 0.01 : 0,
        budgetDowngraded: request.stage === 'av' && defect === 'budget',
      };
    },
  };
  try {
    const result = await releaseShowcase({ input: { version: '0.4.24' }, outputs: {
      publish: { outcome: 'ok', tag: 'v0.4.24', showcaseFeatures: showcaseFeatures(notes) },
    } } as unknown as GraphContext, { root, review,
      // Synthetic encoder boundary: source frames really render; no external renderer/provider required.
      encode: realEncoder ? undefined : (dir, seconds, duration) => {
        const frames = [0, 1, 2].map(i => readFileSync(join(dir, i + '.png')).toString('base64'));
        if (new Set(frames).size !== 3 || seconds !== 10 || duration !== 30) throw new Error('Invalid film');
        events.push('built');
        return readFileSync(join(import.meta.dir, '../desktop/fixtures/higgsfield.mp4'));
      },
      store: async () => { events.push('store'); return 'https://delivery.invalid/film'; },
      send: async () => { events.push('send'); },
    });
    return { result, events, renderer: realEncoder ? 'ffmpeg' : 'fixture' };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MOTION-RELEASE-FILM-AV-GATE-PROOF',
  title: 'Release notes build a film; AV defects block private delivery with a card',
  async run(ctx) {
    for (const defect of ['none', 'qc', 'av', 'budget', 'missing'] as const) {
      const observed = await releaseFilmScene(defect);
      ctx.recorder.event('release.film.review', { defect, ...observed });
      const pass = defect === 'none';
      if (observed.result.videos !== Number(pass) || observed.result.review?.status !== (pass ? 'pass' : 'needs-human')
        || observed.events.includes('send') !== pass || observed.events.includes('store') !== pass
        || (!pass && !observed.result.review?.cards.length))
        return { ok: false, diff: JSON.stringify({ defect, ...observed }) };
    }
    return { ok: true };
  },
}];
