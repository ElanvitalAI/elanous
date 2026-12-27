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
export type Source = 'own-key' | 'subscription';
export type Brand = { primary: string; secondary: string; highlight: string; titleFont: string; bodyFont: string };
export type Brief = {
  goal: string;
  seconds: number;
  aspect: string;
  photo: string | null;
  brand: Brand | null;
  locale: 'ko' | 'en';
};
type Engine = { provider: string; source: Source };
export type PickSpec = Engine & { capability: 'video.shot'; model: null; est_usd: number | null };
export type Take = Engine & {
  id: string;
  seconds: number;
  cost_usd: number | null;
  file: string;
  verdict: 'keep' | 'retry' | null;
  note: string;
  missing?: boolean;
};
export type Shot = {
  handEdits?: { action?: { before: string; prompt?: string }; subtitle?: { before: string | null }; camera?: Partial<Record<keyof Camera, string>> };
  capture?: { recipeKey?: string; kind?: 'capture' | 'terminal'; reasons: string[] };
  id: string;
  dur_s: number;
  color?: ColorAdjustment;
  camera: Camera;
  action: string;
  vo?: string;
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
};
export const policy = raw as {
  seconds: number[];
  default_seconds: number;
  aspects: string[];
  step: number;
  fps: number;
  regen_max: number;
  confirm_over_usd: number;
  concurrency: number;
  long_edge: number;
  preview_bytes: number;
  window: { width: number; height: number };
  output_folder: string;
  files: Record<'board' | 'photo' | 'edl' | 'latest', string>;
  shot_sources: Source[];
  pending: string[];
  camera: Record<keyof Camera, string[]>;
  dialects: Record<string, string>;
  colors: string;
  fix: string;
  template: (Camera & { weight: number; action: string; prompt: string })[][];
};
export const shots = (board: Shotlist) => board.scenes.flatMap((s) => s.shots);
export const chosen = (shot: Shot) => {
  const present = shot.takes.filter((t) => !t.missing);
  return present.find((t) => t.verdict === 'keep') ?? present.at(-1);
};
export const serializeShotlist = (board: Shotlist) => yaml().stringify(board, { aliasDuplicateObjects: false });
const validId = (s: unknown) => typeof s === 'string' && /^[a-zA-Z0-9_-]+$/.test(s);
const filename = (s: unknown) => typeof s === 'string' && /^[^\\/:\0\r\n]+$/.test(s) && s !== '.' && s !== '..';
const price = (n: unknown) => n === null || (typeof n === 'number' && Number.isFinite(n) && n >= 0);
const engine = (e: Engine) =>
  e &&
  typeof e.provider === 'string' &&
  Object.hasOwn(providers.capabilities.video.providers, e.provider) &&
  Object.hasOwn(policy.dialects, e.provider) &&
  policy.shot_sources.includes(e.source);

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
    !policy.seconds.includes(brief.seconds) ||
    !policy.aspects.includes(brief.aspect) ||
    !['en', 'ko'].includes(brief.locale) ||
    !(brief.photo === null || filename(brief.photo))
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
      for (const k of Object.keys(policy.camera) as (keyof Camera)[]) {
        if (!policy.camera[k].includes(shot.camera?.[k])) bad('camera.' + k);
      }
      if (
        typeof shot.action !== 'string' ||
        !shot.action.trim() ||
        ![shot.vo, shot.prompt].every((v) => v === undefined || typeof v === 'string')
      )
        bad('action');
      if (!Array.isArray(shot.refs) || shot.refs.length !== 1 || shot.refs[0] !== 'prod') bad('refs');
      if (shot.handEdits !== undefined) {
        const e = shot.handEdits;
        if (!e || typeof e !== 'object' || Array.isArray(e) ||
            (e.action !== undefined && (!e.action || typeof e.action.before !== 'string' || (e.action.prompt !== undefined && typeof e.action.prompt !== 'string'))) ||
            (e.subtitle !== undefined && (!e.subtitle || (e.subtitle.before !== null && typeof e.subtitle.before !== 'string'))) ||
            (e.camera !== undefined && (!e.camera || typeof e.camera !== 'object' || Array.isArray(e.camera) || Object.entries(e.camera).some(([k, v]) => !Object.hasOwn(policy.camera, k) || !policy.camera[k as keyof Camera].includes(v as string))))) bad('handEdits');
      }
      if (shot.capture !== undefined) {
        const c = shot.capture;
        if (!c || (c.recipeKey !== undefined && !/^recipe-[0-9a-f]+$/.test(c.recipeKey)) ||
            (c.kind !== undefined && c.kind !== 'capture' && c.kind !== 'terminal') ||
            !Array.isArray(c.reasons) || !c.reasons.every(r => typeof r === 'string' && r.trim())) bad('capture');
      }
      if (!engine(shot.pick)) bad('pick.provider');
      if (shot.pick?.capability !== 'video.shot' || shot.pick.model !== null || !price(shot.pick.est_usd)) bad('pick');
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
            !['keep', 'retry', null].includes(take.verdict) ||
            typeof take.note !== 'string'
          )
            bad('takes');
          else takes.add(take.id);
        }
    }
  }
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
export function engineSeconds(seconds: number, durations: readonly number[] = higgsfield.video.durations) {
  const lengths = [...durations].sort((a, b) => a - b);
  return lengths.find((n) => n >= seconds) ?? lengths.at(-1)!;
}
export function estimate(source: string, seconds: number, rate?: number | null) {
  return source === 'subscription'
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
export const canRegenerate = (s: Shot) => s.takes.length > 0 && s.takes.length <= Math.max(0, policy.regen_max);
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
  if (key === 'action' && edits.action) {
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
  if (!edits.action && !edits.subtitle && !edits.camera) delete s.handEdits;
}
export function dialectPrompt(shot: Shot, brand: Brand | null, note = '') {
  const colors = brand
    ? policy.colors.replace('{palette}', [brand.primary, brand.secondary, brand.highlight].join(', '))
    : '';
  const fix = note.trim() ? policy.fix.replace('{note}', () => note.trim()) : '';
  const fields: Record<string, string> = { ...shot.camera, action: shot.prompt || shot.action, colors, fix };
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
      const length = Math.round(shot.dur_s * fps);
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
