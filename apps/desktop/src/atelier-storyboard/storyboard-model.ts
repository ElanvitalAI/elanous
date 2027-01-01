import {
  chosen,
  policy,
  clipLength,
  shots,
  splitDurations,
  type Brief,
  type Shotlist,
  type PickSpec,
  type Shot,
  type MotionKeyframe,
  made,
  FREE,
  type Track,
} from '../../../../src/kit/atelier-storyboard/shotlist.js';
import { t } from '../booth-studio/booth-strings.js';

export type DirectorPort = (brief: Brief, signal: AbortSignal) => Promise<Shotlist>;
export type EngineRow = PickSpec & { rate: number | null; /** On a subscription: credits by length of clip in seconds. */ credits?: Record<number, number | null> };
export type Engines = { rows: EngineRow[]; guidance: string; pending: string[] };
export type BrainState =
  | { status: 'ready'; provider: string }
  | { status: 'pending'; provider: string; guidance: string }
  | { status: 'none'; guidance: string };
export type State = {
  brief: Brief;
  board?: Shotlist;
  foreignCards?: string[];
  /** The film can be shown on the canvas of the main window. */
  canvas?: boolean;
  thumbnail?: string;
  engines: Engines;
  selected?: string;
  error?: string;
  errorVars?: Record<string, string>;
  capPrompt?: string;
  statuses: Record<string, 'running' | 'failed' | 'still-making' | 'maybe-paid' | 'not-fetched' | 'stopped'>;
  running?: { id: string; note: string; retry: number };
  stopping?: boolean;
  /** The film is being written to a file. */
  filming?: boolean;
  /** Name of the film saved last. */
  saved?: string;
  badge: string;
  /** Voices, music and presenters of the suppliers the person connected. */
  roads?: { voices: { id: string; name: string }[]; feels: string[]; people: { id: string; name: string }[] };
  /** A supplier is making something to hear. */
  sounding?: { n: number; total: number };
  /** Tracks found for a feeling, to choose from. */
  tracks?: { feel: string; list: Track[] };
  brain?: BrainState;
  directing?: { attempt: number; max: number };
  fallbackReason?: string;
  /** Skill blocks omitted by the bridge; the board remains visible for review. */
  excludedShots?: { index: number; reason: string }[];
  humanConfirmationRequired?: boolean;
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
  if (shots(s.board).every(made)) return 'done';
  return shots(s.board).some((x) => x.takes.length) || Object.keys(s.statuses).length ? 'gen' : 'board';
}
export const available = (s: State, shot: Shot) =>
  s.engines.rows.some((r) => r.source === shot.pick.source && r.provider === shot.pick.provider);
export function canGenerate(s: State) {
  const remaining = s.board && shots(s.board).filter((x) => !made(x) && !x.capture);
  return !!(s.thumbnail && !s.running && remaining?.length && remaining.every((x) => available(s, x)));
}
const lightOf = (index: number, { goal, locale }: Brief): Pick<Shot, 'light' | 'action' | 'prompt'> => {
  const { action, ...light } = policy.template_lights[index]!;
  return { action: t(locale, 'storyboard.' + action), prompt: goal + ' — ' + t('en', 'storyboard.' + action), light: structuredClone(light) };
};
/** Shots that show the same clip go on where the last one stopped, as long as there is some of it left. */
export function layClips(board: Shotlist, still = false) {
  const used = new Map<string, number>();
  for (const shot of shots(board)) {
    const length = clipLength(board, shot);
    if (!length) continue;
    const from = used.get(shot.picture!) ?? 0;
    shot.from = from + shot.dur_s <= length ? from : 0;
    used.set(shot.picture!, shot.from + shot.dur_s);
    // What moves by itself needs no moving camera.
    if (still) shot.camera = { move: 'locked', lens: '24mm', framing: 'wide' };
  }
}
export const templateDirector: DirectorPort = async (brief, signal) => {
  signal.throwIfAborted();
  const durations = splitDurations(
    brief.seconds,
    policy.template.flat().map((item) => item.weight),
  );
  let index = 0;
  // Without a director the person's own sentence opens and closes the film, and the pictures follow in their order.
  const pictures = brief.pictures ?? [];
  const last = durations.length - 1;
  const lit = !pictures.length && !brief.photo;
  return {
    shotlist: 1,
    brief,
    elements: [{ id: 'prod', kind: 'product', refs: brief.photo ? [brief.photo] : [] }],
    scenes: policy.template.map((items, i) => ({
      id: 's' + (i + 1),
      shots: items.map(({ move, lens, framing, action, prompt }, j) => ({
        id: 's' + (i + 1) + '-' + (j + 1),
        action: t(brief.locale, 'storyboard.' + action),
        ...((lit || pictures.length) && (index === 0 || index === last) ? { vo: brief.goal } : {}),
        ...(pictures.length && index !== last ? { picture: pictures[index % pictures.length] } : {}),
        dur_s: durations[index++],
        camera: { move, lens, framing },
        refs: ['prod'],
        prompt: brief.goal + ' — ' + prompt,
        ...(lit ? lightOf(i * items.length + j, brief) : {}),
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

export type MotionCaptureStep = {
  start_ms: number;
  end_ms: number;
  frame: string;
  reason: string;
  sourceSeq: number;
  input?: { x: number; y: number };
};
export type MotionCapture = { steps: readonly MotionCaptureStep[] };
export type MotionCaptureIngest =
  | { ok: true; value: Shotlist }
  | { ok: false; reason: string };

export function ingestMotionCapture(board: Shotlist, capture: MotionCapture): MotionCaptureIngest {
  if (!capture || !Array.isArray(capture.steps) || !capture.steps.length)
    return { ok: false, reason: 'Capture timeline or masked frame is missing or invalid.' };
  let end = 0;
  for (const [index, step] of capture.steps.entries()) {
    if (!step || step.sourceSeq !== index + 1 || step.start_ms !== end ||
        !Number.isSafeInteger(step.start_ms) || !Number.isSafeInteger(step.end_ms) || step.end_ms <= step.start_ms ||
        !Number.isInteger((step.end_ms - step.start_ms) / 1000) || typeof step.reason !== 'string' || !step.reason.trim() ||
        !step.input || !Number.isFinite(step.input.x) || !Number.isFinite(step.input.y))
      return { ok: false, reason: 'Capture timeline or input steps are missing or invalid.' };
    end = step.end_ms;
  }
  const next = structuredClone(board);
  const ids = new Set(next.scenes.flatMap(scene => [scene.id, ...scene.shots.map(shot => shot.id)]));
  let sceneId = 'capture';
  let suffix = 2;
  while (ids.has(sceneId)) sceneId = 'capture-' + suffix++;
  const keyframes = (step: MotionCaptureStep): MotionKeyframe[] => [
    { kind: 'callout', time_ms: step.start_ms, x: step.input!.x, y: step.input!.y },
    { kind: 'cursor', time_ms: step.start_ms, x: step.input!.x, y: step.input!.y },
    { kind: 'zoom', time_ms: step.start_ms, x: step.input!.x, y: step.input!.y, scale: 1.2 },
  ];
  next.scenes.push({
    id: sceneId,
    shots: capture.steps.map((step, index) => ({
      id: 'capture-' + (index + 1),
      dur_s: (step.end_ms - step.start_ms) / 1000,
      action: step.reason,
      camera: { move: 'locked', lens: '24mm', framing: 'wide' },
      capture: { kind: 'capture', reasons: [step.reason], keyframes: keyframes(step) },
      refs: ['prod'],
      pick: { ...FREE, capability: 'video.shot', model: null, est_usd: null },
      takes: [],
    })),
  });
  return { ok: true, value: next };
}
