import { HiggsfieldClient } from '../../../../src/kit/higgsfield/client.js';
import type { HiggsfieldAuth } from '../../../../src/kit/higgsfield/auth.js';
import grantPolicy from '../../../../graphs/policies/compute-grant.yaml';
import { generateTour, tourPolicy, type TourEngine, type TourEngineKind, type TourResult } from './tour-video.js';

/** Main-process adapter. The project directory and credential stay on this side of the bridge. */
export function higgsfieldTourEngine(
  auth: HiggsfieldAuth,
  projectDir: string,
  observe?: ConstructorParameters<typeof HiggsfieldClient>[2],
): TourEngine<string> {
  const client = new HiggsfieldClient(auth, projectDir, observe);
  return {
    kind: auth.mode === 'subscription' ? 'subscription' : 'apiKey',
    durations: auth.policy.video.durations,
    waiting: input => client.waiting(input),
    async imageToVideo(input) {
      const result = await client.imageToVideo(input);
      return result.ok ? { ok: true, output: result.file } : result;
    },
  };
}

/** The question about money, as the app hands it in: a receipt when the call may start, nothing when the person said no. */
interface Receipt { finish(costMicros: number | null, ok: boolean): Promise<void> }
type Authorize = (engine: string, source: 'own-key' | 'seat', estimate: number | null, signal: AbortSignal) => Promise<Receipt | undefined>;

/**
 * What must be settled before a tour video starts. The person's own subscription has no price per video and never had a
 * question: it goes on as it is. A class code is prepaid. The person's own key is asked with its price; without a price
 * nothing starts, and the page says that the price is the reason.
 */
async function permitTour(input: {
  readonly kind: TourEngineKind; readonly seconds: number; readonly signal: AbortSignal;
  readonly auth?: HiggsfieldAuth; readonly authorize?: Authorize;
}): Promise<{ readonly receipt?: Receipt } | { readonly refused: 'cancelled' | 'priceUnknown' }> {
  const { kind, seconds, signal, auth, authorize } = input;
  if (!authorize || kind === 'subscription') return {};
  const estimate = kind === 'seat' ? grantPolicy.jobs['image-to-video-higgsfield'].usd_per_second * seconds
    : await auth?.estimate('video', { prompt: tourPolicy.prompt, duration: seconds, resolution: auth.policy.video.resolution }) ?? null;
  if (estimate === null) return { refused: 'priceUnknown' };
  const receipt = await authorize('higgsfield', kind === 'seat' ? 'seat' : 'own-key', estimate, signal);
  return receipt ? { receipt } : { refused: 'cancelled' };
}

/** The whole way of one tour in the main process: permission, the video, and the end of the reservation. */
export async function runTour(input: Parameters<typeof permitTour>[0] & {
  readonly image: Blob; readonly requested: number; readonly resolve: () => Promise<TourEngine<string> | undefined>;
}): Promise<TourResult<string> | { status: 'cancelled' | 'priceUnknown' }> {
  const permit = await permitTour(input);
  if ('refused' in permit) return { status: permit.refused };
  try {
    const result = await generateTour({ renders: [{ view: tourPolicy.startViews[0]!, data: input.image }],
      requested: input.requested, resolve: input.resolve });
    await permit.receipt?.finish(null, result.status === 'ready');
    return result;
  } catch {
    await permit.receipt?.finish(null, false).catch(() => {});
    throw new Error('tour failed');
  }
}
