import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { probeDuration, run } from './recipes/ffmpeg.js';

export interface Critique {
  schema: 'critique@1';
  t_start: number; t_end: number;
  channel: 'picture' | 'sound' | 'sync' | 'text';
  severity: 'blocker' | 'major' | 'minor';
  issue: string; shot_id: string; evidence: string; confidence: number; provider: string;
  repair: { target_node: string; param_patch: Record<string, unknown> };
}
export interface Span { start: number; end: number }
export interface FilmInput {
  master: string; duration: number;
  rights: 'owned' | 'consenting';
  engines: string[];
}
// Port for WEAVE-PERCEIVE-AV-ADAPTER until it lands. Only that adapter may
// authorize paid requests against its shared monthly meter; no API calls here.
export interface PerceiveAv {
  (request: FilmInput & { stage: 'frames' | 'av'; spans: Span[]; meter: string }): Promise<{
    cards: Critique[]; flagged: Span[]; complete: boolean; audioSupported: boolean;
    costUsd: number; budgetDowngraded: boolean; meter: string;
  }>;
}
export interface FilmReviewPorts {
  measure?: (film: FilmInput) => Promise<Critique[]>;
  perceiveAv?: PerceiveAv;
}
export interface FilmReview {
  qcPassed: boolean;
  status: 'pass' | 'needs-human';
  cards: Critique[]; costUsd: number; stages: string[];
  audioReviewed: boolean; budgetDowngraded: boolean;
  repair: string;
}
const policy = parse(readFileSync(join(import.meta.dir, '../../graphs/policies/release-film-gate.yaml'), 'utf8'));
function bounded(value: unknown, min: number, max: number) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('Invalid film policy');
  return Math.max(min, Math.min(max, value));
}
const tolerance = bounded(policy.duration_tolerance_seconds, 0, 1);
const blackSeconds = bounded(policy.black_seconds, 0.01, 1);
const peakDb = bounded(policy.max_peak_db, -20, 0);
const card = (film: FilmInput, issue: string, evidence = 'Review could not complete.'): Critique => ({ schema: 'critique@1',
  t_start: 0, t_end: film.duration, channel: 'picture', severity: 'blocker', issue,
  shot_id: 'release-film', evidence, confidence: 1, provider: 'deterministic-qc',
  repair: { target_node: 'showcase-render', param_patch: {} } });

export async function measureReleaseFilm(film: FilmInput): Promise<Critique[]> {
  const duration = probeDuration(film.master).dur;
  if (duration === null || Math.abs(duration - film.duration) > tolerance)
    return [card(film, 'Decoded film duration does not match the release policy.', JSON.stringify({ decoded: duration, expected: film.duration }))];
  const decoded = run(process.env.ELANOUS_FFMPEG_BIN || 'ffmpeg', ['-hide_banner', '-v', 'info', '-xerror',
    '-i', film.master, '-map', '0:v:0', '-map', '0:a:0',
    '-vf', `blackdetect=d=${blackSeconds}`, '-af', 'volumedetect', '-f', 'null', '-']);
  const peak = /max_volume:\s*([\d.-]+) dB/.exec(decoded.err);
  if (!decoded.ok || !peak || Number(peak[1]) > peakDb)
    return [card(film, 'Film decode or audio peak check failed.', JSON.stringify({ decoded: decoded.ok, peakDb: peak?.[1] ?? null }))];
  return [...decoded.err.matchAll(/black_start:([\d.]+) black_end:([\d.]+)/g)]
    .map(m => ({ ...card(film, 'Black interval detected.', `blackdetect: ${m[1]}–${m[2]}s`), t_start: Number(m[1]), t_end: Number(m[2]) }));
}

export async function reviewReleaseFilm(film: FilmInput, ports: FilmReviewPorts = {}): Promise<FilmReview> {
  const result: FilmReview = { qcPassed: false, status: 'needs-human', cards: [], costUsd: 0, stages: [],
    audioReviewed: false, budgetDowngraded: false, repair: 'Repair the flagged span and rerun the release film gate.' };
  const stop = (issue: string) => { result.cards.push(card(film, issue)); return result; };
  const validSpan = (s: Span) => Number.isFinite(s.start) && Number.isFinite(s.end)
    && s.start >= 0 && s.end > s.start && s.end <= film.duration;
  const validCard = (c: Critique) => c.schema === 'critique@1' && validSpan({ start: c.t_start, end: c.t_end })
    && ['blocker', 'major', 'minor'].includes(c.severity) && ['picture', 'sound', 'sync', 'text'].includes(c.channel)
    && typeof c.issue === 'string' && !!c.issue.trim() && typeof c.evidence === 'string' && !!c.evidence
    && typeof c.shot_id === 'string' && !!c.shot_id && typeof c.provider === 'string' && !!c.provider
    && Number.isFinite(c.confidence) && c.confidence >= 0 && c.confidence <= 1
    && typeof c.repair?.target_node === 'string' && !!c.repair.target_node
    && typeof c.repair.param_patch === 'object' && c.repair.param_patch !== null;
  const blocked = () => result.cards.some(c => c.severity === 'blocker');
  try {
    if (!['owned', 'consenting'].includes(film.rights)) return stop('Content ownership or explicit consent is required.');
    const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
    const denied = policy.denied_engines.map(normalize);
    const allowed = policy.allowed_engines.map(normalize);
    if (!film.engines.length || film.engines.some(e => denied.includes(normalize(e)) || !allowed.includes(normalize(e))))
      return stop('The film engine is denied or has no approved license.');
    result.stages.push('deterministic-qc');
    const measured = await (ports.measure ?? measureReleaseFilm)(film);
    if (!measured.every(validCard)) return stop('QC returned invalid evidence.');
    result.cards.push(...measured);
    if (blocked()) return result;
    result.qcPassed = true;
    if (!ports.perceiveAv) return stop('AV reviewer unavailable. Connect the shared perception adapter and retry.');
    let spans: Span[] = [{ start: 0, end: film.duration }];
    for (const stage of ['frames', 'av'] as const) {
      result.stages.push(stage);
      const review = await ports.perceiveAv({ ...film, stage, spans, meter: policy.meter });
      if (!Number.isFinite(review.costUsd) || review.costUsd < 0 || review.meter !== policy.meter
        || !review.cards.every(validCard) || !review.flagged.every(validSpan)) return stop('Invalid AV review receipt.');
      result.costUsd += review.costUsd;
      result.cards.push(...review.cards);
      result.budgetDowngraded ||= review.budgetDowngraded;
      if (!review.complete || review.budgetDowngraded || (stage === 'av' && !review.audioSupported))
        return stop('AV review incomplete or budget downgraded. Human review is required.');
      if (blocked()) return result;
      if (stage === 'av') {
        if (review.flagged.length) return stop('AV review left unresolved spans.');
        result.audioReviewed = true;
      }
      spans = review.flagged;
      if (!spans.length) break;
    }
    result.status = 'pass';
    result.repair = '';
    return result;
  } catch { return stop('Film review failed. Retry the shared perception adapter.'); }
}
