import { expect, test, setDefaultTimeout } from 'bun:test';
import { releaseFilmScene, cleanReview, simWorldScenarios } from './GOAL-MOTION-RELEASE-FILM-AV-GATE-PROOF.js';
import { reviewReleaseFilm, measureReleaseFilm, type FilmInput } from '../../../video-pipeline/release-film-gate.js';
import type { SimWorldScenarioContext } from '../types.js';

// Source: a real 30-second film is encoded and decoded on CPU-only CI.
setDefaultTimeout(60_000);

test('release fixture builds then passes QC, frames and flagged AV before delivery', async () => {
  const { result, events } = await releaseFilmScene('none');
  expect(events).toEqual(['built', 'qc', 'frames', 'av', 'store', 'send']);
  expect(result).toMatchObject({ videos: 1, review: { status: 'pass', cards: [], costUsd: 0.01, audioReviewed: true } });
});
test('planted QC defect stops before the subscription reviewer', async () => {
  const { result, events } = await releaseFilmScene('qc');
  expect(events).toEqual(['built', 'qc']);
  expect(result).toMatchObject({ videos: 0, verdict: 'fail', review: { status: 'needs-human', cards: [{ severity: 'blocker' }] } });
});
test('registered SimKit scene blocks defects, missing adapter and budget downgrade', async () => {
  const events: unknown[] = [];
  const ctx = { recorder: { event: (_: string, value: unknown) => events.push(value) } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events).toHaveLength(5);
}, 60000);
const film: FilmInput = { master: 'fixture:missing', duration: 30, rights: 'owned', engines: ['Manim', 'Three.js', 'Chatterbox'] };
test('consent and license checks precede all processing; allowed OSS engines pass', async () => {
  let measured = 0;
  const ports = { measure: async () => { measured++; return []; }, perceiveAv: cleanReview };
  for (const engine of ['Remotion', 'fish-speech', 'AudioCraft weights', 'unapproved'])
    expect((await reviewReleaseFilm({ ...film, engines: [engine] }, ports)).status).toBe('needs-human');
  expect((await reviewReleaseFilm({ ...film, rights: 'unknown' as FilmInput['rights'] }, ports)).status).toBe('needs-human');
  expect(measured).toBe(0);
  expect((await reviewReleaseFilm(film, ports)).status).toBe('pass');
  expect(measured).toBe(1);
});
test('invalid adapter evidence and decode failures cannot become clean reviews', async () => {
  expect((await measureReleaseFilm(film))[0]?.severity).toBe('blocker');
  for (const patch of [{ costUsd: NaN }, { meter: 'unmetered' }, { complete: false },
    { flagged: [{ start: -1, end: 31 }] }]) {
    const result = await reviewReleaseFilm(film, { measure: async () => [],
      perceiveAv: async request => ({ ...await cleanReview(request), ...patch }) });
    expect(result.status).toBe('needs-human');
    expect(result.cards).toHaveLength(1);
  }
});
