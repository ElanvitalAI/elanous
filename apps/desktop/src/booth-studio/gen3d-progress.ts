// Adapted from #43728: keep the current asset on a stage failure, reject stale
// results by request ID, and calculate remaining time from policy and elapsed time.
import type { EngineAvailability } from '../../../../src/kit/atelier-gen3d/registry.js';
import pack from '../../../../graphs/policies/booth-studio-gen3d.yaml';

import { studioReducer, type StudioState } from './booth-model.js';
import { handlePropEvent, type PropBounds, type PropState } from './gen3d-props.js';

export function parseGen3dPolicy(raw: unknown) {
  const root = raw as { gen3d?: Record<string, unknown>; engines?: unknown };
  const config = root?.gen3d;
  function number(obj: Record<string, unknown> | undefined, key: string, integer = true) {
    const value = obj?.[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || (integer && !Number.isSafeInteger(value))) { // Source: policy timing and capacity fields must be positive
      throw new Error(`booth-studio-gen3d.yaml: invalid ${key}`);
    }
    return value;
  }
  const timeoutS = number(config, 'job_max_seconds') + number(config, 'timeout_margin_s');
  function tier(key: 'preview' | 'quality', model: 'triposr' | 'trellis2') {
    const row = config?.[key] as Record<string, unknown> | undefined;
    if (row?.model !== model) throw new Error(`booth-studio-gen3d.yaml: invalid ${key} model`);
    const cold = [number(row, 'cold_p50_s', false), number(row, 'cold_p90_s', false)] as const;
    const warm = [number(row, 'warm_p50_s', false), number(row, 'warm_p90_s', false)] as const;
    if (cold[0] > cold[1] || warm[0] > warm[1] || Math.max(cold[1], warm[1]) > timeoutS) { // Source: tier timing tuples are ordered as p50, p90
      throw new Error(`booth-studio-gen3d.yaml: invalid ${key} timings`);
    }
    return { model, cold, warm, timeoutS };
  }
  return {
    engines: Array.isArray(root.engines) ? root.engines.filter((id): id is string => typeof id === 'string' && !!id) : [],
    maxPhotoBytes: number(config, 'max_photo_mb') * 1_000_000, // Source: SI decimal megabyte-to-byte conversion
    budgetMicros: number(config, 'max_conversion_micros'),
    textureSize: number(config, 'texture_size'),
    decimation: number(config, 'decimation'),
    seed: number(config, 'seed'),
    preview: tier('preview', 'triposr'),
    quality: tier('quality', 'trellis2'),
  };
}

export const gen3dPolicy = parseGen3dPolicy(pack);
export type Model = typeof gen3dPolicy.preview.model;
export type ProgressUpdate =
  | { type: 'preview-ready' | 'quality-ready'; bytes: Uint8Array; cold?: boolean; faces?: number }
  | { type: 'preview-failed'; etaSeconds?: number }
  | { type: 'quality-failed' }
  /** a place in the class line · none = this one's turn has come */
  | { type: 'waiting'; place?: { ahead: number; seconds: number } };
export type Progress = {
  requestId: string;
  stage: 'card' | 'preview' | 'quality' | 'failed';
  phase: 'preview' | 'quality' | 'done';
  startedAt: number;
  cold: boolean;
  bytes?: Uint8Array;
  etaSeconds?: number;
  line?: { ahead: number; readyAt: number };
};

export function createGen3dProp(requestId: string, now: number, cold = true): Progress {
  return { requestId, stage: 'card', phase: 'preview', startedAt: now, cold };
}

export function reduceGen3dProp(state: Progress, requestId: string, event: ProgressUpdate, now: number): Progress {
  if (requestId !== state.requestId || (event.type !== 'waiting' && !event.type.startsWith(state.phase))) return state;
  switch (event.type) {
    case 'waiting':
      if (event.place) return { ...state, line: { ahead: event.place.ahead, readyAt: now + event.place.seconds * 1000 } }; // Source: SI seconds-to-milliseconds conversion
      return state.line ? { ...state, line: undefined, startedAt: now } : state; // the clock of the making starts at its turn
    case 'preview-ready':
      return { ...state, stage: 'preview', phase: 'quality', startedAt: now, bytes: event.bytes, cold: event.cold === true };
    case 'preview-failed':
      return { ...state, phase: 'quality', startedAt: now, cold: true, etaSeconds: event.etaSeconds };
    case 'quality-ready':
      return { ...state, stage: 'quality', phase: 'done', bytes: event.bytes };
    case 'quality-failed':
      return { ...state, stage: state.bytes ? 'preview' : 'failed', phase: 'done' };
  }
}

export function remainingSeconds(state: Progress, now: number): number | null {
  if (state.phase === 'done') return null;
  const policy = gen3dPolicy[state.phase];
  const [p50, p90] = state.cold ? policy.cold : policy.warm;
  const elapsed = Math.max(0, (now - state.startedAt) / 1000); // Source: SI seconds-to-milliseconds conversion with elapsed time clamped to zero
  return Math.max(0, Math.ceil((state.etaSeconds ?? (elapsed < p50 ? p50 : p90)) - elapsed)); // Source: countdown floors at zero after the estimate passes
}

export function gen3dStatus(state: Progress, now: number) {
  if (state.line && state.phase !== 'done') {
    const minutes = Math.max(1, Math.ceil((state.line.readyAt - now) / 60_000)); // Source: SI minutes-to-milliseconds conversion · never «0 minutes» while waiting
    return { key: state.line.ahead > 0 ? 'status.gen3dLine' : 'status.gen3dLineNext', seconds: null, ahead: state.line.ahead, minutes };
  }
  const seconds = remainingSeconds(state, now);
  if (seconds === 0) return { key: 'status.gen3dLonger', seconds }; // Source: countdown switches to longer-wait status at zero
  if (seconds !== null) {
    return { key: state.phase === 'preview' ? 'status.gen3dPreviewWait' : 'status.gen3dQualityWait', seconds };
  }
  return {
    key: state.stage === 'quality' ? 'status.gen3dQuality'
      : state.stage === 'preview' ? 'status.gen3dKeepPreview' : 'status.gen3dKeepPhoto',
    seconds,
  };
}

export function gen3dDownload(progress: Progress | undefined, photoName: string) {
  if (!progress?.bytes) return null;
  return { bytes: progress.bytes, name: `${photoName.replace(/\.[^.]+$/u, '')}.glb` };
}

export function gen3dEngineOptions(availability: EngineAvailability) {
  return gen3dPolicy.engines.map(id => {
    const available = availability[id]?.ok === true;
    return { id, available, connectKey: available ? undefined : 'ui.gen3dConnect' };
  });
}

/** What is said when the wall already holds a picture: the photo does not take its place. */
const keptKeys: Record<string, string> = {
  'status.gen3dPhotoConnect': 'status.gen3dKeptConnect',
  'status.gen3dSetup': 'status.gen3dKeptSetup',
  'status.gen3dBudget': 'status.gen3dKeptBudget',
  'status.gen3dFallback': 'status.gen3dKeptFallback',
  'status.gen3dMeshyExpired': 'status.gen3dKeptExpired',
  'status.gen3dProviderCreditOut': 'status.gen3dKeptCreditOut',
};

export function gen3dFallback(reason: string | undefined, panelId: string | null, assetId: string | undefined, line?: string, placed?: string | null) {
  const key = !panelId ? 'status.gen3dSelectPanel' : reason === 'budget' ? 'status.gen3dBudget'
    : reason === 'setup' ? 'status.gen3dSetup' : reason === 'connect' ? 'status.gen3dPhotoConnect' : 'status.gen3dFallback';
  if (panelId && placed && placed !== assetId) return { assignment: null, key: keptKeys[line ?? key] ?? line ?? key };
  const assignment = panelId && assetId ? { type: 'assign' as const, panelId, assetId } : null;
  return { assignment, key: line ?? key };
}

/** The person answered «no» to the cost question: that is not a failure, and nothing in the booth may change. */
export function gen3dDeclined(reply: unknown): boolean {
  return (reply as { reason?: string } | undefined)?.reason === 'cancelled';
}

export function gen3dMeasurements(bounds: { min: readonly number[]; max: readonly number[] }, heightM: number) {
  const scale = heightM / (bounds.max[1]! - bounds.min[1]!);
  return { heightM, widthM: (bounds.max[0]! - bounds.min[0]!) * scale,
    depthM: (bounds.max[2]! - bounds.min[2]!) * scale };
}

/** Run the renderer's generation action through the bridge, then apply the photo fallback if needed. */
export async function handleGen3dGenerate(
  panelId: StudioState['selectedPanel'],
  deps: {
    start(): Promise<unknown>;
    flushProgress(): Promise<void>;
    hasModel(): boolean;
    fallbackAsset(): Promise<string | undefined>;
    studio(): StudioState;
  },
) {
  let reason: string | undefined;
  let line: string | undefined;
  let wallPhoto = true;
  try {
    const reply = await deps.start();
    const result = reply as { reason?: string; line?: string; wallPhoto?: boolean } | undefined;
    wallPhoto = result?.wallPhoto !== false;
    reason = result?.reason ?? (reply ? undefined : 'connect');
    line = result?.line;
    await deps.flushProgress();
    if (gen3dDeclined(reply)) return { state: deps.studio(), key: 'status.gen3dNotMade', declined: true as const };
  } catch {
    reason = 'provider';
  }
  if (deps.hasModel()) return null;
  if (!wallPhoto) return { state: deps.studio(), key: 'status.gen3dConnect' };
  const assetId = await deps.fallbackAsset();
  const state = deps.studio();
  const { assignment, key } = gen3dFallback(reason, panelId, assetId, line, panelId && state.panels[panelId]?.assetId);
  return { state: assignment ? studioReducer(state, assignment) : state, key };
}

export function handleGen3dConfirm(
  state: PropState, floor: StudioState['dims'],
  asset: { id: string; name: string; bounds: PropBounds; faces: number; insteadOf?: string }, heightM: number,
) {
  return handlePropEvent({ type: 'booth.prop.requested', action: { type: 'add', ...asset, heightM } }, state, floor);
}
