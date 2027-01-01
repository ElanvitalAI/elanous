import pack from '../../../graphs/policies/atelier-image.yaml';
import type { Image, ImageEngine, ImageEngineId, ImageReply, ImageResult, ImageSize, ProviderPick } from './contract.js';

function isEngineId(value: string): value is ImageEngineId {
  return value === 'codex' || value === 'higgsfield' || value === 'code';
}

const { providers, panel_size: panelSize, codex } = pack as {
  providers: readonly string[];
  panel_size: ImageSize;
  codex: {
    generate_prompt: string;
    edit_prompt: string;
    edit_extensions: Readonly<Record<string, string>>;
  };
};
if (!providers.length || !providers.every(isEngineId) || new Set(providers).size !== providers.length
  || ![panelSize.width, panelSize.height].every(value => Number.isSafeInteger(value) && value > 0)) {
  throw new Error('Invalid atelier-image policy');
}

export const imagePolicy = { order: providers as readonly ImageEngineId[], panelSize, codex };

export function createImageRegistry(engines: Partial<Record<ImageEngineId, ImageEngine>>, providerPick?: ProviderPick) {
  async function run(operation: (engine: ImageEngine) => Promise<ImageResult>, signal?: AbortSignal): Promise<ImageReply> {
    let engine: ImageEngineId | undefined;
    try {
      signal?.throwIfAborted();
      const order = providerPick ? await providerPick.resolve('image') : imagePolicy.order;
      signal?.throwIfAborted();
      for (const id of new Set(order)) {
        signal?.throwIfAborted();
        if (!isEngineId(id)) continue;
        const candidate = engines[id];
        if (!candidate) continue;
        engine = id;
        const result = await operation(candidate);
        signal?.throwIfAborted();
        if (result.status === 'unavailable') continue;
        if (result.status === 'not-open') return result;
        if (result.status === 'ready' && result.image.bytes.byteLength) {
          return { status: 'ready', engine, image: result.image };
        }
        return { status: 'failed', engine };
      }
      return { status: 'connect' };
    } catch {
      return engine ? { status: 'failed', engine } : { status: 'failed' };
    }
  }

  return {
    generateImage: (prompt: string, size: ImageSize, signal?: AbortSignal) =>
      run(engine => engine.generateImage(prompt, size, signal), signal),
    editImage: (image: Image, instruction: string, signal?: AbortSignal) =>
      run(engine => engine.editImage(image, instruction, signal), signal),
  };
}
