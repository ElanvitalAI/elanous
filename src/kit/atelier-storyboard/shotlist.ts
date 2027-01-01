// Keep the Node YAML codec lazy. The sandboxed preload shares the pure model
// but cannot load the codec's process module.
const yaml = (): typeof import('yaml') => require('yaml');
import motion from '../../../graphs/policies/onboarding-motion.yaml';
import raw from '../../../graphs/policies/atelier-storyboard.yaml';
import higgsfield from '../../../graphs/policies/higgsfield.yaml';
import providers from '../../../graphs/policies/provider-pick.yaml';

export type Camera = { move: string; lens: string; framing: string };
export type ColorAdjustment = { brightness: number; contrast: number; saturation: number };
export function validColorAdjustment(value: unknown): value is ColorAdjustment {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const color = value as Record<string, unknown>;
  return ['brightness', 'contrast', 'saturation'].every((key) =>
    typeof color[key] === 'number' && Number.isFinite(color[key]) && (color[key] as number) >= 0 && (color[key] as number) <= 2,
  );
}
export type Source = 'own-key' | 'subscription' | 'free';
export type Brand = { primary: string; secondary: string; highlight: string; titleFont: string; bodyFont: string };
export type Brief = {
  goal: string;
  seconds: number;
  aspect: string;
  photo: string | null;
  /** The file of the cut photo, when it does not have the usual name: a file of that name lay beside the film already. */
  photo_file?: string;
  /** The person's pictures, whole, in the order they were added; a shot names one of them. */
  pictures?: string[];
  /** Which of them move, and how long each is in seconds. */
  clips?: Record<string, number>;
  brand: Brand | null;
  locale: 'ko' | 'en';
};
type Engine = { provider: string; source: Source };
export type PickSpec = Engine & { capability: 'video.shot'; model: null; est_usd: number | null; /** On a subscription: what the shot costs in credits; null = the supplier did not say. */ est_credits?: number | null };
export type Take = Engine & {
  id: string;
  seconds: number;
  cost_usd: number | null;
  /** On a subscription: the price in credits it was made at. */
  credits?: number;
  file: string;
  verdict: 'keep' | 'retry' | null;
  note: string;
  missing?: boolean;
  /** The shot was changed after this clip was made: what it was made from. Gone again when the shot is as it was, or when the person takes this clip all the same. */
  changed?: string;
};
export type MotionKeyframe = {
  kind: 'callout' | 'cursor' | 'zoom';
  time_ms: number;
  x: number;
  y: number;
  scale?: number;
};
export type Shot = {
  handEdits?: { length?: number; color?: { before: ColorAdjustment | null }; action?: { before: string; prompt?: string }; subtitle?: { before: string | null }; camera?: Partial<Record<keyof Camera, string>> };
  /** Provenance and motion timing for a shot made from a masked runner capture. */
  capture?: { recipeKey?: string; kind?: 'capture' | 'terminal' | 'generated'; reasons: string[]; keyframes?: MotionKeyframe[] };
  id: string;
  dur_s: number;
  color?: ColorAdjustment;
  /** Per-cut hand edits, independent of whichever generated take is selected. */
  edits?: { trim?: number; subtitle?: string; colour?: string };
  camera: Camera;
  action: string;
  vo?: string;
  /** Which picture of the brief this shot shows; none = words on a quiet ground. */
  picture?: string;
  /** Where the eye goes in that picture, 0–1 from the left and the top. */
  focus?: { x: number; y: number };
  /** The second of the person's clip this shot begins with. */
  from?: number;
  /** The clip's own sound is heard. */
  clip_sound?: boolean;
  /** Where the words stand when there is a picture; without it they are at the bottom. */
  words_at?: WordPlace;
  /** The words that count most, or a name: larger than the others. */
  words_large?: boolean;
  /** One small line under the words, never read aloud: what a person should know about the picture. */
  note?: string;
  /** Without a picture: the one light of the shot, where it starts and where it ends. */
  light?: ShotLight;
  /** Film techniques this shot carries out (atelier-film-craft.yaml). */
  craft?: string[];
  /** What a voice or the presenter says here, when it is not the words in the picture. Empty: those are shown and not read aloud. */
  say?: string;
  /** A person who says it, standing in front of the shot. */
  presenter?: { provider: string; id: string; name: string; text: string; file: string; seconds: number; cost_usd: number | null; licence: string };
  refs: string[];
  prompt?: string;
  pick: PickSpec;
  takes: Take[];
};
export type Shotlist = {
  shotlist: 1;
  brief: Brief;
  elements: { id: 'prod'; kind: 'product'; refs: string[] }[];
  scenes: { id: string; shots: Shot[] }[];
  sound?: FilmSound;
  /** An AI planned the shots, not the ready order. */
  directed?: true;
};
/** x and y are shares of the picture, size its reach, power how bright, 0–1. */
export type LightPoint = { x: number; y: number; size: number; power: number };
/** A piece of music found for a feeling. */
export interface Track { readonly id: string; readonly title: string; readonly artist: string; readonly seconds: number; readonly bpm: number }
/** What is heard in a film. The files lie beside the board; `drawn` music has none, this computer plays it. */
export interface FilmSound {
  /** Reads the words of the shots; none = the words are only shown. */
  voice?: { provider: string; id: string; name: string };
  /** A line that was made, with the words it says: other words need a new one. */
  lines?: { shot: string; text: string; voice: string; file: string; seconds: number; cost_usd: number | null; licence: string }[];
  /** `from`: the second of the piece at which the film begins. */
  music?: { provider: string; title: string; file?: string; seconds?: number; from?: number; licence: string; page?: string };
}
export type ShotLight = { from: LightPoint; to: LightPoint; /** What it passes on its way: a sheet of glass, clear or frosted, or a long line it runs along. */ passes: 'nothing' | 'clear-glass' | 'frosted-glass' | 'line' };
export const lightPasses = ['nothing', 'clear-glass', 'frosted-glass', 'line'] as const;
const lightPoint = (p: LightPoint | undefined) => !!p && [p.x, p.y].every(n => typeof n === 'number' && n >= -0.5 && n <= 1.5) && [p.size, p.power].every(n => typeof n === 'number' && n >= 0 && n <= 1); // not-policy: a light may come from outside the picture
export type FilmPolicy = {
  short_edge: number; fade_s: number; dissolve_s: number; caption_in_s: number;
  lens: Record<string, number>; framing: Record<string, number>;
  travel: number; pan: number; orbit_deg: number; orbit_over: number; settle: number; light: number; light_warm: string; light_breath_s: number; light_trail_s: number; light_dust: number; grain: number; light_from: number; light_height: number; light_reach: number; ground_dark: number; most_enlarged: number;
  caption_ratio: number; title_ratio: number; margin_ratio: number; line_height: number; beside_wide: number; beside_tall: number; beside_ratio: number; large: number; note_ratio: number; shade: number;
  ground: string; glow: string; paper: string;
};
export const policy = raw as {
  seconds: number[];
  /** The longest film, in seconds. */
  longest: number;
  default_seconds: number;
  aspects: string[];
  step: number;
  fps: number;
  regen_max: number;
  confirm_over_usd: number;
  confirm_over_credits: number;
  concurrency: number;
  long_edge: number;
  preview_bytes: number;
  window: { width: number; height: number };
  output_folder: string;
  files: Record<'board' | 'photo' | 'edl' | 'latest', string>;
  shot_sources: Exclude<Source, 'free'>[];
  free: { provider: string; source: 'free' };
  film: FilmPolicy;
  pictures: { most: number; long_edge: number; max_bytes: number; extensions: string[] };
  clips: { max_bytes: number; extensions: string[]; still_s: number };
  pending: string[];
  camera: Record<keyof Camera, string[]>;
  dialects: Record<string, string>;
  colors: string;
  fix: string;
  template: (Camera & { weight: number; action: string; prompt: string })[][];
  template_lights: (ShotLight & { action: string })[];
};
export type Technique = {
  use: string; not_when: string; marked?: boolean; needs?: 'picture' | 'light' | 'words';
  camera?: Partial<Record<keyof Camera, string[]>>; seconds?: [number, number]; prompt?: string;
  travel?: number; rise?: { dark_s: number; over_s: number; dark: number }; sweep?: { dark: number; width: number; open_at: number };
  /** How far a small picture may be enlarged here, instead of film.most_enlarged. */ enlarge?: number; size?: number; way?: number; run?: number; last?: boolean; reading?: boolean;
};
/** The studio's film techniques. The studio puts them here (film-craft.ts); a tree without the studio knows none. */
export const craft: {
  most_marked: number; marked_window_s: number; reading: { letter_s: number; breath_s: number; least_s: number }; techniques: Record<string, Technique>;
  /** The list as the director reads it. */ guide?: () => string;
  /** Leaves on a planned film only what it really carries out. */ keep?: (board: Shotlist) => void;
} = { most_marked: 0, marked_window_s: 0, reading: { letter_s: 0, breath_s: 0, least_s: 0 }, techniques: {} };
/** The road that costs nothing: the app draws the shot itself. */
export const FREE = policy.free;
export const shots = (board: Shotlist) => board.scenes.flatMap((s) => s.shots);
/** Seconds of the person's clip that a shot shows; undefined when it shows none. */
export const clipLength = (board: Shotlist, shot: Shot) => shot.picture ? board.brief.clips?.[shot.picture] : undefined;
export const chosen = (shot: Shot) => {
  const kept = shot.takes.find((t) => t.verdict === 'keep');
  if (kept?.missing) return undefined;
  const present = shot.takes.filter((t) => !t.missing && !t.changed);
  return present.find((t) => t.verdict === 'keep') ?? present.at(-1);
};
/** The clip that was used before the shot changed, while no clip is right for the shot as it is now. */
export const beforeChange = (shot: Shot) => {
  const present = chosen(shot) ? [] : shot.takes.filter((t) => !t.missing);
  return present.find((t) => t.verdict === 'keep') ?? present.at(-1);
};
/** The duration that the selected cut must cover after hand trimming. */
export const cutDuration = (shot: Shot) => shot.edits?.trim ?? shot.dur_s;
export const serializeShotlist = (board: Shotlist) => yaml().stringify(board, { aliasDuplicateObjects: false });
const validId = (s: unknown) => typeof s === 'string' && /^[a-zA-Z0-9_-]+$/.test(s);
const filename = (s: unknown) => typeof s === 'string' && /^[^\\/:\0\r\n]+$/.test(s) && s !== '.' && s !== '..';
const price = (n: unknown) => n === null || (typeof n === 'number' && Number.isFinite(n) && n >= 0);
const heard = (one: { file: string; seconds: number }) => !!one && filename(one.file) && Number.isFinite(one.seconds) && one.seconds > 0;
const engine = (e: Engine) =>
  e &&
  typeof e.provider === 'string' &&
  (e.source === FREE.source ? e.provider === FREE.provider :
  Object.hasOwn(providers.capabilities.video.providers, e.provider) &&
  Object.hasOwn(policy.dialects, e.provider) &&
  (policy.shot_sources as Source[]).includes(e.source));

export function parseShotlist(input: unknown): { ok: true; value: Shotlist } | { ok: false; errors: string[] } {
  let b: Shotlist;
  try {
    b = (typeof input === 'string' ? yaml().parse(input) : input) as Shotlist;
  } catch {
    return { ok: false, errors: ['yaml'] };
  }
  const errors: string[] = [];
  if (b?.shotlist !== 1) errors.push('shotlist');
  const brief = b?.brief;
  if (
    !brief ||
    typeof brief.goal !== 'string' ||
    !brief.goal.trim() ||
    !(brief.seconds > 0 && brief.seconds <= policy.longest) ||
    !policy.aspects.includes(brief.aspect) ||
    !['en', 'ko'].includes(brief.locale) ||
    !(brief.photo === null || filename(brief.photo)) ||
    !(brief.photo_file === undefined || filename(brief.photo_file)) ||
    !(brief.clips === undefined || (!!brief.clips && Object.entries(brief.clips).every(([name, seconds]) => brief.pictures?.includes(name) && seconds > 0))) ||
    !(brief.pictures === undefined || (Array.isArray(brief.pictures) && brief.pictures.every(filename)))
  )
    errors.push('brief');
  const brand = brief?.brand;
  if (
    brand !== null &&
    (!brand ||
      ![brand.primary, brand.secondary, brand.highlight].every((c) => /^#[a-f\d]{6}$/i.test(c)) ||
      typeof brand.titleFont !== 'string' ||
      typeof brand.bodyFont !== 'string')
  )
    errors.push('brief.brand');
  const product = b?.elements?.[0];
  if (
    !Array.isArray(b?.elements) ||
    b.elements.length !== 1 ||
    product?.id !== 'prod' ||
    product.kind !== 'product' ||
    !Array.isArray(product.refs) ||
    product.refs.length !== (brief?.photo ? 1 : 0) ||
    (brief?.photo && product.refs[0] !== brief.photo)
  )
    errors.push('elements');
  if (!Array.isArray(b?.scenes) || !b.scenes.length) return { ok: false, errors: [...errors, 'scenes'] };
  const ids = new Set<string>();
  let sum = 0;
  for (const scene of b.scenes) {
    if (!validId(scene?.id) || ids.has(scene.id) || !Array.isArray(scene.shots)) {
      errors.push('scene');
      continue;
    }
    ids.add(scene.id);
    for (const shot of scene.shots) {
      if (!validId(shot?.id) || ids.has(shot.id)) {
        errors.push('shot.id');
        continue;
      }
      ids.add(shot.id);
      const bad = (field: string) => errors.push(shot.id + '.' + field);
      if (!(typeof shot.dur_s === 'number' && shot.dur_s > 0 && Number.isInteger(shot.dur_s / policy.step)))
        bad('dur_s');
      else sum += shot.dur_s;
      if (shot.color !== undefined && !validColorAdjustment(shot.color)) bad('color');
      const edits = shot.edits;
      if (edits !== undefined && (!edits || typeof edits !== 'object' || Array.isArray(edits) ||
          Object.keys(edits).some(key => !['trim', 'subtitle', 'colour'].includes(key)) ||
          (edits.trim !== undefined && (!Number.isFinite(edits.trim) || edits.trim <= 0 || edits.trim > shot.dur_s || !Number.isInteger(edits.trim * policy.fps))) ||
          (edits.subtitle !== undefined && typeof edits.subtitle !== 'string') ||
          (edits.colour !== undefined && !/^#[0-9a-f]{6}$/i.test(edits.colour)))) bad('edits');
      for (const k of Object.keys(policy.camera) as (keyof Camera)[]) {
        if (!policy.camera[k].includes(shot.camera?.[k])) bad('camera.' + k);
      }
      if (
        typeof shot.action !== 'string' ||
        !shot.action.trim() ||
        ![shot.vo, shot.prompt].every((v) => v === undefined || typeof v === 'string')
      )
        bad('action');
      if (shot.picture !== undefined && !brief?.pictures?.includes(shot.picture)) bad('picture');
      if (shot.from !== undefined && !(typeof shot.from === 'number' && shot.from >= 0)) bad('from');
      if (shot.clip_sound !== undefined && typeof shot.clip_sound !== 'boolean') bad('clip_sound');
      if (shot.words_at !== undefined && !wordPlaces.includes(shot.words_at)) bad('words_at');
      if (shot.words_large !== undefined && typeof shot.words_large !== 'boolean') bad('words_large');
      if (shot.note !== undefined && typeof shot.note !== 'string') bad('note');
      if (shot.light !== undefined && !(lightPoint(shot.light?.from) && lightPoint(shot.light?.to) && lightPasses.includes(shot.light.passes))) bad('light');
      if (shot.craft !== undefined && !(Array.isArray(shot.craft) && shot.craft.every(id => typeof id === 'string' && (!craft.guide || Object.hasOwn(craft.techniques, id))))) bad('craft');
      if (shot.say !== undefined && typeof shot.say !== 'string') bad('say');
      if (shot.presenter !== undefined && !(shot.presenter && heard(shot.presenter) && typeof shot.presenter.text === 'string')) bad('presenter');
      if (shot.focus !== undefined && !(shot.focus && [shot.focus.x, shot.focus.y].every(n => typeof n === 'number' && n >= 0 && n <= 1))) bad('focus');
      if (!Array.isArray(shot.refs) || shot.refs.length !== 1 || shot.refs[0] !== 'prod') bad('refs');
      if (shot.handEdits !== undefined) {
        const e = shot.handEdits;
        if (!e || typeof e !== 'object' || Array.isArray(e) ||
            (e.length !== undefined && !(typeof e.length === 'number' && e.length > 0 && Number.isInteger(e.length / policy.step))) ||
            (e.color !== undefined && (!e.color || (e.color.before !== null && !validColorAdjustment(e.color.before)))) ||
            (e.action !== undefined && (!e.action || typeof e.action.before !== 'string' || (e.action.prompt !== undefined && typeof e.action.prompt !== 'string'))) ||
            (e.subtitle !== undefined && (!e.subtitle || (e.subtitle.before !== null && typeof e.subtitle.before !== 'string'))) ||
            (e.camera !== undefined && (!e.camera || typeof e.camera !== 'object' || Array.isArray(e.camera) || Object.entries(e.camera).some(([k, v]) => !Object.hasOwn(policy.camera, k) || !policy.camera[k as keyof Camera].includes(v as string))))) bad('handEdits');
      }
      if (shot.capture !== undefined) {
        const c = shot.capture;
        const keyframes = c?.keyframes;
        if (!c || (c.recipeKey !== undefined && !/^recipe-[0-9a-f]+$/.test(c.recipeKey)) ||
            (c.kind !== undefined && c.kind !== 'capture' && c.kind !== 'terminal' && c.kind !== 'generated') ||
            !Array.isArray(c.reasons) || !c.reasons.every(r => typeof r === 'string' && r.trim()) ||
            (keyframes !== undefined && (!Array.isArray(keyframes) || keyframes.some(k =>
              !k || !['callout', 'cursor', 'zoom'].includes(k.kind) || !Number.isSafeInteger(k.time_ms) || k.time_ms < 0 ||
              !Number.isFinite(k.x) || !Number.isFinite(k.y) || (k.scale !== undefined && (!Number.isFinite(k.scale) || k.scale <= 0)))))) bad('capture');
      }
      if (!engine(shot.pick)) bad('pick.provider');
      if (shot.pick?.capability !== 'video.shot' || shot.pick.model !== null || !price(shot.pick.est_usd) || (shot.pick.est_credits !== undefined && !price(shot.pick.est_credits))) bad('pick');
      const takes = new Set<string>();
      if (!Array.isArray(shot.takes)) bad('takes');
      else
        for (const take of shot.takes) {
          if (
            !engine(take) ||
            !validId(take.id) ||
            takes.has(take.id) ||
            !filename(take.file) ||
            !take.file.endsWith('.mp4') ||
            !Number.isFinite(take.seconds) ||
            take.seconds <= 0 ||
            !price(take.cost_usd) ||
            (take.credits !== undefined && (take.credits === null || !price(take.credits))) ||
            !['keep', 'retry', null].includes(take.verdict) ||
            typeof take.note !== 'string' ||
            (take.changed !== undefined && (typeof take.changed !== 'string' || !take.changed))
          )
            bad('takes');
          else takes.add(take.id);
        }
    }
  }
  const { voice, lines, music } = b.sound ?? {};
  if ((voice && typeof voice.id !== 'string') || (lines && !(Array.isArray(lines) && lines.every(line => heard(line) && ids.has(line.shot)))) || (music && !(typeof music.provider === 'string' && (music.file === undefined || filename(music.file)) && (music.from === undefined || (typeof music.from === 'number' && music.from >= 0))))) errors.push('sound');
  if (sum !== brief?.seconds) errors.push('brief.seconds');
  return errors.length ? { ok: false, errors } : { ok: true, value: b };
}

export function splitDurations(seconds: number, weights: number[], step = policy.step) {
  const units = seconds / step;
  const total = weights.reduce((a, b) => a + b, 0);
  if (
    !Number.isInteger(units) ||
    units < weights.length ||
    !weights.length ||
    weights.some((w) => !(w > 0 && Number.isFinite(w)))
  )
    throw Error('weights');
  const quotas = weights.map((w) => (units * w) / total);
  const counts = quotas.map(Math.floor);
  const order = counts.map((n, i) => ({ i, remainder: quotas[i] - n })).sort((a, b) => b.remainder - a.remainder);
  for (const { i } of order.slice(0, units - counts.reduce((a, b) => a + b))) counts[i]++;
  for (const [i, n] of counts.entries())
    if (!n) {
      counts[counts.indexOf(Math.max(...counts))]--;
      counts[i]++;
    }
  return counts.map((n) => n * step);
}

export function moveShot(board: Shotlist, id: string, sceneId: string, before?: string) {
  const from = board.scenes.find((s) => s.shots.some((x) => x.id === id));
  const to = board.scenes.find((s) => s.id === sceneId);
  if (!from || !to || id === before) return;
  const [shot] = from.shots.splice(
    from.shots.findIndex((x) => x.id === id),
    1,
  );
  const index = to.shots.findIndex((x) => x.id === before);
  to.shots.splice(index < 0 ? to.shots.length : index, 0, shot);
}
/** A new shot after this one: the same picture and camera, no words, drawn for free. A clip goes on where this shot stops; one that is used up begins again. */
export function addShot(board: Shotlist, id: string): Shot | 'lengthLimit' | undefined {
  const scene = board.scenes.find((s) => s.shots.some((x) => x.id === id));
  const old = scene?.shots.find((x) => x.id === id);
  if (!scene || !old) return undefined;
  const from = (old.from ?? 0) + old.dur_s, left = Math.floor(((clipLength(board, old) ?? 0) - from) / policy.step) * policy.step;
  const dur_s = left > 0 ? Math.min(2, left) : 2; // not-policy: the length most cards start with
  if (board.brief.seconds + dur_s > policy.longest) return 'lengthLimit';
  const { id: _, vo: _vo, say: _say, presenter: _person, craft: _craft, handEdits: _edits, capture: _capture, takes: _takes, clip_sound: _sound, from: _from, ...same } = structuredClone(old);
  const shot: Shot = { ...same, id: `shot-${crypto.randomUUID().slice(0, 8)}`, dur_s, ...(left > 0 ? { from } : {}), // not-policy: enough letters to tell shots apart
    pick: { capability: 'video.shot', provider: FREE.provider, source: FREE.source, model: null, est_usd: 0 }, takes: [] };
  scene.shots.splice(scene.shots.indexOf(old) + 1, 0, shot);
  board.brief.seconds += dur_s;
  return shot;
}
/** Takes a shot out and gives the one to look at next; the last shot of a film stays. */
export function dropShot(board: Shotlist, id: string): Shot | undefined {
  const list = shots(board), at = list.findIndex((x) => x.id === id);
  if (at < 0 || list.length < 2) return undefined; // not-policy: a film has one shot at least
  const scene = board.scenes.find((s) => s.shots.includes(list[at]!))!;
  scene.shots.splice(scene.shots.indexOf(list[at]!), 1);
  board.brief.seconds -= list[at]!.dur_s;
  if (board.sound?.lines) board.sound.lines = board.sound.lines.filter(line => line.shot !== id);
  return list[at + 1] ?? list[at - 1];
}
export function engineSeconds(seconds: number, durations: readonly number[] = higgsfield.video.durations) {
  const lengths = [...durations].sort((a, b) => a - b);
  return lengths.find((n) => n >= seconds) ?? lengths.at(-1)!;
}
/** Length sold for the planned paid shots, excluding shots that do not use the video supplier. */
export function billedShotLengths(list: Shot[]) {
  const paid = list.filter(s => !s.capture && s.pick.source !== FREE.source);
  if (!paid.length || !paid.some(s => engineSeconds(s.dur_s) > s.dur_s)) return undefined;
  return { count: paid.length, minimum: Math.min(...higgsfield.video.durations), seconds: paid.reduce((sum, s) => sum + engineSeconds(s.dur_s), 0) };
}
export function estimate(source: string, seconds: number, rate?: number | null) {
  return source === 'subscription' || source === FREE.source
    ? 0
    : source === 'own-key' && rate != null && Number.isFinite(rate) && rate >= 0
      ? engineSeconds(seconds) * rate
      : null;
}
export function totals(list: Shot[]) {
  return list.reduce(
    (sum, s) => {
      if (s.capture) return sum;
      if (s.pick.est_usd === null) sum.unknown++;
      else sum.usd += s.pick.est_usd;
      return sum;
    },
    { usd: 0, unknown: 0 },
  );
}
/** What the shots of a subscription cost in credits, and how many of them have no known price. */
export function creditsOf(list: Shot[]) {
  const asked = list.filter(s => !s.capture && s.pick.source === 'subscription');
  return { credits: asked.reduce((sum, s) => sum + (s.pick.est_credits ?? 0), 0), unknown: asked.filter(s => s.pick.est_credits == null).length };
}
/** Over the top of the picture, or on a quiet ground of their own beside it (above it in a film that is not wide), or only read aloud. */
export const wordPlaces = ['top', 'beside', 'none'] as const;
export type WordPlace = typeof wordPlaces[number];
/** A drawn shot is always there; a clip only after it was made. */
export const made = (shot: Shot): boolean => shot.pick.source === FREE.source || !!chosen(shot);
/** The clips of the shot as it is now; those from before a change do not use up its tries. */
export const tries = (s: Shot) => s.takes.filter((t) => !t.changed).length;
export const canRegenerate = (s: Shot) => s.takes.length > 0 && tries(s) <= Math.max(0, policy.regen_max);
export function editAction(s: Shot, action: string) {
  if (action.trim() && action.trim() !== s.action) {
    s.handEdits ??= {};
    s.handEdits.action ??= { before: s.action, ...(s.prompt !== undefined ? { prompt: s.prompt } : {}) };
    s.action = action.trim();
    delete s.prompt;
  }
}
export function editSubtitle(s: Shot, value: string) {
  if (value === (s.vo ?? '')) return;
  s.handEdits ??= {};
  s.handEdits.subtitle ??= { before: s.vo ?? null };
  s.vo = value;
}
export function editCamera(s: Shot, key: keyof Camera, value: string) {
  if (!policy.camera[key].includes(value) || s.camera[key] === value) return;
  s.handEdits ??= {};
  s.handEdits.camera ??= {};
  s.handEdits.camera[key] ??= s.camera[key];
  s.camera[key] = value;
}
export function removeHandEdit(s: Shot, key: string) {
  const edits = s.handEdits;
  if (!edits) return;
  if (key === 'length' && edits.length !== undefined) {
    s.dur_s = edits.length;
    delete edits.length;
  } else if (key === 'colour' && edits.color) {
    if (edits.color.before === null) delete s.color;
    else s.color = { ...edits.color.before };
    delete edits.color;
  } else if (key === 'action' && edits.action) {
    s.action = edits.action.before;
    if (edits.action.prompt !== undefined) s.prompt = edits.action.prompt;
    else delete s.prompt;
    delete edits.action;
  } else if (key === 'subtitle' && edits.subtitle) {
    if (edits.subtitle.before === null) delete s.vo;
    else s.vo = edits.subtitle.before;
    delete edits.subtitle;
  } else if (Object.hasOwn(policy.camera, key) && edits.camera?.[key as keyof Camera] !== undefined) {
    s.camera[key as keyof Camera] = edits.camera[key as keyof Camera]!;
    delete edits.camera[key as keyof Camera];
    if (!Object.keys(edits.camera).length) delete edits.camera;
  }
  if (edits.length === undefined && !edits.color && !edits.action && !edits.subtitle && !edits.camera) delete s.handEdits;
}
export function dialectPrompt(shot: Shot, brand: Brand | null, note = '') {
  const colors = brand
    ? policy.colors.replace('{palette}', [brand.primary, brand.secondary, brand.highlight].join(', '))
    : '';
  const fix = note.trim() ? policy.fix.replace('{note}', () => note.trim()) : '';
  const action = [shot.prompt || shot.action, ...(shot.craft ?? []).flatMap(id => craft.techniques[id]?.prompt ?? [])].join('. ');
  const fields: Record<string, string> = { ...shot.camera, action, colors, fix };
  return policy.dialects[shot.pick.provider].replace(/\{(\w+)\}/g, (_, key) => fields[key]).trim();
}
const pad = (n: number, width = 2) => String(n).padStart(width, '0');
export const clipName = (shot: Shot, index: number) => pad(index + 1) + '-' + shot.id + '.mp4';
export function toEdl(board: Shotlist, fps = policy.fps) {
  const time = (frames: number) => {
    const seconds = Math.floor(frames / fps);
    return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60, frames % fps]
      .map((n) => pad(n))
      .join(':');
  };
  let record = 0;
  return [
    'TITLE: STORYBOARD',
    'FCM: NON-DROP FRAME',
    '',
    ...shots(board).flatMap((shot, i) => {
      const length = Math.round(cutDuration(shot) * fps);
      const start = record;
      record += length;
      return [
        pad(i + 1, 3) + '  AX       V     C        ' + [0, length, start, record].map(time).join(' '),
        '* FROM CLIP NAME: ' + clipName(shot, i),
        '',
      ];
    }),
  ].join('\r\n');
}

export type OnboardingTopic = 'install' | 'signup' | 'chat';
export function onboardingShots(topic: OnboardingTopic, approvalAt?: number) {
  const seconds = Math.max(1, Math.min(policy.default_seconds, motion.seconds_per_shot));
  const captions: string[] = motion.recipes[topic];
  const list = captions.map((caption) => ({ caption, seconds, status: 'recorded' }));
  if (approvalAt !== undefined) {
    if (topic !== 'install' || !Number.isInteger(approvalAt) || approvalAt < 1 || approvalAt >= list.length)
      throw Error('Invalid secure desktop cut');
    list.splice(approvalAt, 0, { caption: 'Approve the Windows prompt once', seconds, status: 'needs-human' });
  }
  return list;
}
