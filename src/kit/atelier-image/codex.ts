import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCodexPicture, textPolicy, type CodexRunner } from '../../../apps/desktop/src/booth-studio/gen3d-text.js';
import type { ImageEngine, ImageReply, ImageResult, ProviderPick } from './contract.js';
import { createImageRegistry, imagePolicy } from './registry.js';
import { createHiggsfieldImageEngine } from './higgsfield.js';

const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex');

export function createCodexImageEngine(run: CodexRunner = runCodexPicture, maxWords = textPolicy.maxDescriptionChars): ImageEngine {
  async function picture(prompt: string, signal?: AbortSignal): Promise<ImageResult> {
    const timeout = AbortSignal.timeout(textPolicy.timeoutMs);
    const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
    try {
      deadline.throwIfAborted();
      const result = await run(prompt, deadline);
      deadline.throwIfAborted();
      if (result.status === 'missing' || result.status === 'login') return { status: 'unavailable', need: 'login' };
      if (result.status !== 'ready' || result.bytes.byteLength > textPolicy.maxBytes
        || !Buffer.from(result.bytes.subarray(0, pngSignature.length)).equals(pngSignature)) return { status: 'failed' };
      return { status: 'ready', image: { bytes: result.bytes, mime: 'image/png' } };
    } catch {
      return { status: 'failed' };
    }
  }

  return {
    async generateImage(prompt, size, signal) {
      const instruction = prompt.trim();
      if (!instruction || instruction.length > textPolicy.maxDescriptionChars
        || ![size.width, size.height].every(value => Number.isSafeInteger(value) && value > 0)) return { status: 'failed' };
      const { width, height } = imagePolicy.panelSize;
      const template = imagePolicy.codex.generate_prompt
        .replace('{{width}}', String(Math.min(width, size.width)))
        .replace('{{height}}', String(Math.min(height, size.height)));
      return picture(template.replace('{{instruction}}', () => instruction), signal);
    },
    async editImage(image, prompt, signal) {
      const instruction = prompt.trim();
      const extensions = imagePolicy.codex.edit_extensions;
      if (!instruction || instruction.length > maxWords || !Object.hasOwn(extensions, image.mime)
        || !image.bytes.byteLength || image.bytes.byteLength > textPolicy.maxBytes || signal?.aborted) return { status: 'failed' };
      const directory = await mkdtemp(join(tmpdir(), 'atelier-image-'));
      try {
        const input = join(directory, `input.${extensions[image.mime]}`);
        await writeFile(input, image.bytes);
        const template = imagePolicy.codex.edit_prompt.replace('{{input}}', () => JSON.stringify(input));
        return await picture(template.replace('{{instruction}}', () => instruction), signal);
      } catch {
        return { status: 'failed' };
      } finally {
        await rm(directory, { recursive: true, force: true }).catch(() => {});
      }
    },
  };
}

export function createPanelImageRequest(deps: { higgsfield?: ImageEngine; code?: ImageEngine; providerPick?: ProviderPick } = {}) {
  const registry = createImageRegistry({
    codex: createCodexImageEngine(),
    higgsfield: createHiggsfieldImageEngine(deps.higgsfield),
    code: deps.code,
  }, deps.providerPick);
  return async (prompt: unknown, signal?: AbortSignal): Promise<ImageReply> => {
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > textPolicy.maxDescriptionChars) return { status: 'failed' };
    return registry.generateImage(prompt, imagePolicy.panelSize, signal);
  };
}

export interface ImageSessionPort {
  handleGenerate(handler: (isMainFrame: boolean, prompt: unknown) => Promise<ImageReply>): void;
}

export function bindPanelImageRequest(
  session: ImageSessionPort,
  signal: AbortSignal,
  generate = createPanelImageRequest(),
): void {
  let busy = false;
  session.handleGenerate(async (isMainFrame: boolean, prompt: unknown) => {
    if (signal.aborted || busy || !isMainFrame) return { status: 'failed' };
    busy = true;
    try {
      return await generate(prompt, signal);
    } finally {
      busy = false;
    }
  });
}
