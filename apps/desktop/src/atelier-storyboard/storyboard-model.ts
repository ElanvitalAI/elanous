import {
  chosen,
  policy,
  shots,
  splitDurations,
  type Brief,
  type Shotlist,
  type PickSpec,
  type Shot,
} from '../../../../src/kit/atelier-storyboard/shotlist.js';
import { t } from '../booth-studio/booth-strings.js';

export type DirectorPort = (brief: Brief, signal: AbortSignal) => Promise<Shotlist>;
export type EngineRow = PickSpec & { rate: number | null };
export type Engines = { rows: EngineRow[]; guidance: string; pending: string[] };
export type BrainState =
  | { status: 'ready'; provider: string }
  | { status: 'pending'; provider: string; guidance: string }
  | { status: 'none'; guidance: string };
export type State = {
  brief: Brief;
  board?: Shotlist;
  thumbnail?: string;
  engines: Engines;
  selected?: string;
  error?: string;
  errorVars?: Record<string, string>;
  capPrompt?: string;
  statuses: Record<string, 'running' | 'failed' | 'stopped'>;
  running?: { id: string; note: string; retry: number };
  stopping?: boolean;
  badge: string;
  brain?: BrainState;
  directing?: { attempt: number; max: number };
  fallbackReason?: string;
  brainGuidance?: string;
  costCard?: { usd: number; unknown: number; budget?: number | null; spent?: number };
  budgetPrompt?: boolean;
  /** The app holds at least one recorded browser session. */
  browserSessions?: boolean;
  browserMotion?: {
    shots: readonly { id: string; sentence: string }[];
    videoPath?: string;
    error?: string;
  };
};
export function initial(locale: Brief['locale']): State {
  return {
    brief: { locale, goal: '', photo: null, brand: null, aspect: policy.aspects[0], seconds: policy.default_seconds },
    engines: { rows: [], guidance: '', pending: policy.pending },
    statuses: {},
    badge: 'template',
  };
}
export function phase(s: State) {
  if (!s.board) return 'brief';
  if (s.running) return 'gen';
  if (shots(s.board).every((x) => chosen(x))) return 'done';
  return shots(s.board).some((x) => x.takes.length) || Object.keys(s.statuses).length ? 'gen' : 'board';
}
export const available = (s: State, shot: Shot) =>
  s.engines.rows.some((r) => r.source === shot.pick.source && r.provider === shot.pick.provider);
export function canGenerate(s: State) {
  const remaining = s.board && shots(s.board).filter((x) => !chosen(x));
  return !!(s.thumbnail && !s.running && remaining?.length && remaining.every((x) => available(s, x)));
}
export const templateDirector: DirectorPort = async (brief, signal) => {
  signal.throwIfAborted();
  const durations = splitDurations(
    brief.seconds,
    policy.template.flat().map((item) => item.weight),
  );
  let index = 0;
  return {
    shotlist: 1,
    brief,
    elements: [{ id: 'prod', kind: 'product', refs: brief.photo ? [brief.photo] : [] }],
    scenes: policy.template.map((items, i) => ({
      id: 's' + (i + 1),
      shots: items.map(({ move, lens, framing, action, prompt }, j) => ({
        id: 's' + (i + 1) + '-' + (j + 1),
        dur_s: durations[index++],
        camera: { move, lens, framing },
        refs: ['prod'],
        action: t(brief.locale, 'storyboard.' + action),
        prompt: brief.goal + ' — ' + prompt,
        pick: {
          capability: 'video.shot',
          provider: Object.keys(policy.dialects)[0],
          source: policy.shot_sources[0],
          model: null,
          est_usd: null,
        },
        takes: [],
      })),
    })),
  };
};
export function cropRect(width: number, height: number, aspect: string) {
  const [w, h] = aspect.split(':').map(Number);
  const cw = Math.max(1, Math.min(width, Math.round((height * w) / h)));
  const ch = Math.max(1, Math.min(height, Math.round((width * h) / w)));
  return { x: Math.floor((width - cw) / 2), y: Math.floor((height - ch) / 2), width: cw, height: ch };
}
