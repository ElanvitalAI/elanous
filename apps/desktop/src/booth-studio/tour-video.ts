import rawPolicy from '../../../../graphs/policies/booth-studio-tour-video.yaml';
import type { CameraView } from './booth-model.js';

type ExportKind = 'renders' | 'video' | 'print' | 'props' | 'project';
type TourPolicy = {
  readonly durations: readonly number[];
  readonly defaultSeconds: number;
  readonly startViews: readonly CameraView[];
  readonly path: readonly string[];
  readonly prompt: string;
  readonly imageType: string;
  readonly videoType: string;
  readonly exportKinds: readonly ExportKind[];
  readonly theme: { readonly accent: string };
  readonly bridgeUrl: string;
  readonly seatJob: string;
};

export const tourPolicy = rawPolicy as TourPolicy;

export function cameraPathPrompt(): string {
  return tourPolicy.prompt;
}

export function tourDurations(modelDurations: readonly number[]): number[] {
  return tourPolicy.durations.filter(seconds => modelDurations.includes(seconds));
}

export function closestTourDuration(requested: number, modelDurations: readonly number[]): number | undefined {
  const target = Number.isFinite(requested) ? requested : tourPolicy.defaultSeconds;
  return tourDurations(modelDurations).reduce<number | undefined>((closest, seconds) =>
    closest === undefined || Math.abs(seconds - target) < Math.abs(closest - target) ? seconds : closest, undefined);
}

export interface ExportFile<Data = Blob> {
  readonly name: string;
  readonly data: Data;
}

export interface RenderFile extends ExportFile {
  readonly view: CameraView;
}

export interface TourExports<Data = Blob> {
  readonly renders: readonly ExportFile<Data>[];
  readonly video?: ExportFile<Data>;
  readonly print?: readonly ExportFile<Data>[];
  readonly props?: readonly ExportFile<Data>[];
  readonly project?: ExportFile<Data>;
}

export function tourExportList<Data>(exports: TourExports<Data>) {
  const groups = {
    renders: exports.renders,
    video: exports.video ? [exports.video] : [],
    print: exports.print ?? [],
    props: exports.props ?? [],
    project: exports.project ? [exports.project] : [],
  };
  return tourPolicy.exportKinds.flatMap(id => groups[id].length ? [{ id, files: groups[id] }] : []);
}

type TourStatus = 'fallback' | 'failed' | 'seatLimit' | 'ready';
export type TourEngineKind = 'apiKey' | 'subscription' | 'seat';
export interface TourEngine<Output> {
  readonly kind: TourEngineKind;
  readonly durations: readonly number[];
  imageToVideo(input: { image: Blob; seconds: number; prompt: string }): Promise<
    { ok: true; output: Output; cost_usd?: number | null } | { ok: false; reason: string; cost_usd?: number | null }
  >;
}

export type TourResult<Output> =
  | { status: Exclude<TourStatus, 'ready'> }
  | { status: 'ready'; seconds: number; engine: TourEngineKind; output: Output };

export function tourStartRender<T extends Pick<RenderFile, 'view'>>(renders: readonly T[]): T | undefined {
  for (const view of tourPolicy.startViews) {
    const render = renders.find(item => item.view === view);
    if (render) return render;
  }
  return renders[0];
}

export async function generateTour<Output>({
  renders, requested, resolve,
}: {
  renders: readonly Pick<RenderFile, 'view' | 'data'>[];
  requested: number;
  // The caller can bind provider-pick resolve('video') or the seat job here.
  resolve: () => Promise<TourEngine<Output> | undefined>;
}): Promise<TourResult<Output>> {
  try {
    const engine = await resolve();
    if (!engine) return { status: 'fallback' };
    const seconds = closestTourDuration(requested, engine.durations);
    if (seconds === undefined) return { status: 'fallback' };
    const image = tourStartRender(renders)?.data;
    if (!image?.size || image.type !== tourPolicy.imageType) return { status: 'failed' };
    const result = await engine.imageToVideo({ image, seconds, prompt: cameraPathPrompt() });
    if (!result.ok) return { status: result.reason === 'seat-cap-reached' ? 'seatLimit' : 'failed' };
    return { status: 'ready', seconds, engine: engine.kind, output: result.output };
  } catch {
    return { status: 'failed' };
  }
}
