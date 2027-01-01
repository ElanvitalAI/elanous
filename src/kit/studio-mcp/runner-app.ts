import { callStudioApp, type AppBridgeOptions } from './app-bridge.js';
import type { Gen3dRunner } from './commands/gen3d.js';
import type { StudioLocale } from './connect.js';
import type { ImageRunner } from './commands/image.js';
import type { VideoRunner } from './commands/video.js';

/** No app here, or an app without a key: the class seat answers, as it did before. A call the app already took is never repeated. */
const seatAnswers = (code: unknown) => code === 'own-key-missing' || code === 'atelier-not-installed';

/** Ask the app to use its vault first; only an explicit missing-key result may fall back to the seat. */
export function withAppGen3d(seat: Gen3dRunner, locale: StudioLocale, bridge: AppBridgeOptions = {}): Gen3dRunner {
  return {
    ...(seat.recover ? { recover: input => seat.recover!(input) } : {}),
    async run(input, signal) {
      if (!input.image_path) return seat.run(input, signal);
      const result = await callStudioApp({ id: 'gen3d', locale, cwd: process.cwd(), args: {
        image_path: input.image_path, quality: input.quality, out_dir: input.out_dir,
        ...(input.prompt ? { prompt: input.prompt } : {}),
      } }, signal, bridge);
      if (seatAnswers(result.code)) return seat.run(input, signal);
      if (typeof result.glb_path === 'string' && (result.engine === 'meshy' || result.engine === 'runpod') && (result.source === 'own-key' || result.source === 'seat')) {
        return { glb_path: result.glb_path, engine: result.engine, source: result.source };
      }
      if (result.code === 'still-making') return { refused: result.code, ...(typeof result.about_minutes === 'number' ? { minutes: result.about_minutes } : {}) };
      return { refused: result.code === 'provider-credit-out' || result.code === 'no-credit' || result.code === 'seat-ended' || result.code === 'bad-image' ? result.code : 'engine-unavailable' };
    },
  };
}

export function withAppImage(seat: ImageRunner, locale: StudioLocale, bridge: AppBridgeOptions = {}): ImageRunner {
  return { async run(input, signal) {
    const [width, height] = input.size?.split('x').map(Number) ?? [];
    const result = await callStudioApp({ id: 'image', locale, cwd: process.cwd(), args: {
      prompt: input.prompt, out_dir: input.outDir, ...(input.size ? { width, height } : {}),
    } }, signal, bridge);
    if (seatAnswers(result.code)) return seat.run(input, signal);
    if (typeof result.png_path === 'string' && typeof result.seconds === 'number') return { png_path: result.png_path, seconds: result.seconds };
    return { refused: result.code === 'no-credit' || result.code === 'seat-ended' || result.code === 'bad-prompt' || result.code === 'price-unavailable' || result.code === 'size-unavailable' ? result.code : 'engine-unavailable' };
  } };
}

export function withAppVideo(seat: VideoRunner, locale: StudioLocale, bridge: AppBridgeOptions = {}): VideoRunner {
  return { recover: input => seat.recover(input), async run(input, signal) {
    const result = await callStudioApp({ id: 'video', locale, cwd: process.cwd(), args: {
      image_path: input.imagePath, out_dir: input.outDir, prompt: input.prompt, seconds: input.seconds,
    } }, signal, bridge);
    if (seatAnswers(result.code)) return seat.run(input, signal);
    if (typeof result.mp4_path === 'string' && typeof result.seconds === 'number') return { mp4_path: result.mp4_path, seconds: result.seconds };
    return { refused: result.code === 'no-credit' || result.code === 'seat-ended' || result.code === 'bad-image' || result.code === 'seat-cap-reached' ? result.code : 'engine-unavailable' };
  } };
}
