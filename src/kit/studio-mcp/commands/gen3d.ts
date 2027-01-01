import { randomUUID } from 'node:crypto';
import { mkdir, open, rm } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { writeGen3dViewer } from '../../../../apps/desktop/src/booth-studio/gen3d-file-viewer.js';
import product from '../../../../graphs/policies/atelier-product.yaml';
import policy from '../../../../graphs/policies/studio-mcp.yaml';
import { studioMcpPolicy, type Gen3dQuality, type Gen3dRefusal, type StudioText } from '../connect.js';
import type { StudioCommand } from '../registry.js';

export const requestIdPattern = /^[A-Za-z0-9._~-]+$/;
const config = policy as {
  inputs: Record<'image_path' | 'request_id', StudioText>;
  refusals: Record<string, StudioText>;
};

export type Gen3dRunnerResult =
  | { glb: Uint8Array; engine: 'runpod' | 'meshy'; source: 'own-key' | 'seat'; left?: string }
  | { glb_path: string; engine: 'runpod' | 'meshy'; source: 'own-key' | 'seat'; seconds?: number; left?: string }
  | { refused: Gen3dRefusal; detail?: string; request_id?: string; minutes?: number };

export type Gen3dRecoverResult =
  | { glb_path: string; engine: 'runpod' | 'meshy'; source: 'own-key' | 'seat'; seconds?: number; left?: string }
  | { refused: string; request_id?: string };

export interface Gen3dRunner {
  run(
    input: { image_path?: string; prompt?: string; quality: Gen3dQuality; out_dir: string },
    signal: AbortSignal,
  ): Promise<Gen3dRunnerResult>;
  recover?(input: { requestId: string; outDir: string }): Promise<Gen3dRecoverResult>;
}

const gltfMagic = Buffer.from('glTF');

async function hasGltfMagic(path: string): Promise<boolean> {
  const file = await open(path, 'r');
  try {
    const header = Buffer.alloc(gltfMagic.length);
    const { bytesRead } = await file.read(header, 0, header.length, 0);
    return bytesRead === gltfMagic.length && header.equals(gltfMagic);
  } finally {
    await file.close();
  }
}

export const gen3d: StudioCommand = {
  id: 'gen3d',
  title: studioMcpPolicy.title,
  input: {
    type: 'object',
    additionalProperties: false,
    properties: {
      image_path: { type: 'string', minLength: 1, description: config.inputs.image_path.en },
      request_id: { type: 'string', pattern: requestIdPattern.source, description: config.inputs.request_id.en },
      prompt: { type: 'string', minLength: 1 },
      quality: { type: 'string', enum: studioMcpPolicy.qualities },
      out_dir: { type: 'string', minLength: 1 },
    },
  },
  async run(ctx, args) {
    const refuse = (reason: string, id?: string, minutes?: number) => {
      if (reason === 'provider-credit-out') return { code: reason, message: product.code_entry.refusals[ctx.locale ?? 'en'][reason] };
      const code = Object.hasOwn(config.refusals, reason) ? reason : 'engine-unavailable';
      return {
        code,
        message: config.refusals[code]![ctx.locale ?? 'en'],
        ...(typeof id === 'string' && requestIdPattern.test(id) ? { request_id: id } : {}),
        ...(minutes ? { about_minutes: minutes } : {}),
      };
    };
    const { image_path, request_id, prompt, quality = studioMcpPolicy.default_quality, out_dir } = args;
    const recovering = Object.hasOwn(args, 'request_id');
    if (Object.keys(args).some(key => !Object.hasOwn(gen3d.input.properties, key))) {
      return refuse(recovering ? 'bad-arguments' : 'bad-image');
    }
    if (out_dir !== undefined && (typeof out_dir !== 'string' || !out_dir.trim())) {
      return refuse(recovering ? 'bad-arguments' : 'bad-image');
    }
    if (recovering) {
      if (
        Object.hasOwn(args, 'image_path')
        || Object.hasOwn(args, 'prompt')
        || (Object.hasOwn(args, 'quality') && !studioMcpPolicy.qualities.some(value => value === quality))
        || typeof request_id !== 'string'
        || !requestIdPattern.test(request_id)
      ) {
        return refuse('bad-arguments');
      }
    } else {
      const pathsAndPrompt = [image_path, prompt, out_dir];
      if (
        pathsAndPrompt.some(value => value !== undefined && (typeof value !== 'string' || !value.trim()))
        || (!image_path && !prompt)
        || !studioMcpPolicy.qualities.some(value => value === quality)
      ) {
        return refuse('bad-image');
      }
    }

    const signal = ctx.signal ?? new AbortController().signal;
    const directory = resolve(ctx.cwd, typeof out_dir === 'string' ? out_dir : '.');
    const start = performance.now();
    try {
      signal.throwIfAborted();
      const result = recovering && typeof request_id === 'string'
        ? ctx.runner.recover
          ? await ctx.runner.recover({ requestId: request_id, outDir: directory })
          : { refused: 'no-credit' as const }
        : await ctx.runner.run({
            image_path: typeof image_path === 'string' ? resolve(ctx.cwd, image_path) : undefined,
            prompt: typeof prompt === 'string' ? prompt : undefined,
            quality: quality as Gen3dQuality,
            out_dir: directory,
          }, signal);
      signal.throwIfAborted();
      if ('refused' in result) return refuse(result.refused, result.request_id, 'minutes' in result && typeof result.minutes === 'number' ? result.minutes : undefined);
      let glb_path: string;
      if ('glb_path' in result) {
        if (!(await hasGltfMagic(result.glb_path))) {
          return refuse('engine-unavailable');
        }
        glb_path = result.glb_path;
      } else {
        if (!Buffer.from(result.glb.subarray(0, gltfMagic.length)).equals(gltfMagic)) {
          return refuse('engine-unavailable');
        }
        await mkdir(directory, { recursive: true });
        glb_path = resolve(directory, `model-${randomUUID()}.glb`);
        const file = await open(glb_path, 'wx', 0o600);
        try {
          try {
            signal.throwIfAborted();
            await file.writeFile(result.glb);
          } finally {
            await file.close();
          }
        } catch (error) {
          await rm(glb_path, { force: true });
          throw error;
        }
      }
      writeGen3dViewer(dirname(glb_path), basename(glb_path));
      // Display only a numeric balance. Provider-supplied detail is always private.
      const left = result.left && /^\$?\d+(?:\.\d+)?(?: credits?)?$/.test(result.left) ? result.left : undefined;
      return { glb_path, engine: result.engine, source: result.source, seconds: (performance.now() - start) / 1000, left };
    } catch {
      return refuse('engine-unavailable');
    }
  },
};
