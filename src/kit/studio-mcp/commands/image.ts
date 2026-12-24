import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import policy from '../../../../graphs/policies/studio-mcp.yaml';
import setup from '../../../../graphs/policies/booth-studio-strings/setup.yaml';
import type { ImageRefusal } from '../../compute-grant/client.js';
import type { StudioText } from '../connect.js';
import type { StudioCommand } from '../registry.js';

type Refusal = ImageRefusal | 'bad-path' | 'price-unavailable' | 'size-unavailable';
const config = policy.image as { title: StudioText; sizes: string[]; refusals: Record<Exclude<Refusal, 'price-unavailable' | 'size-unavailable'>, StudioText> };

export interface ImageRunner {
  run(input: { prompt: string; outDir: string; size?: string }, signal: AbortSignal): Promise<
    { png_path: string; seconds: number; left?: string } | { refused: ImageRefusal | 'price-unavailable' | 'size-unavailable' }
  >;
}

// Check every existing component, including dangling links and Windows junctions.
// The seat client creates missing directories only after a successful reply.
async function workspaceDir(cwd: string, output: string): Promise<string | undefined> {
  const sub = relative(cwd, resolve(cwd, output));
  if (isAbsolute(sub) || sub.split(sep)[0] === '..') return;
  let dir = await realpath(cwd);
  for (const part of sub.split(sep)) {
    if (!part) continue;
    dir = join(dir, part);
    try {
      const info = await lstat(dir);
      if (!info.isDirectory() || info.isSymbolicLink()) return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return dir;
}

export const image: StudioCommand = {
  id: 'image',
  title: config.title,
  input: {
    type: 'object', required: ['prompt'], additionalProperties: false,
    properties: {
      prompt: { type: 'string', minLength: 1 },
      width: { type: 'integer', enum: [...new Set(config.sizes.map(size => Number(size.split('x')[0])))] },
      height: { type: 'integer', enum: [...new Set(config.sizes.map(size => Number(size.split('x')[1])))] },
      out_dir: { type: 'string', minLength: 1 },
    },
  },
  async run(ctx, args) {
    const refuse = (code: Refusal) => ({ code, message: code === 'no-credit' ? setup.locales[ctx.locale ?? 'en']['setup.imageMissing'] : code === 'price-unavailable' ? setup.locales[ctx.locale ?? 'en']['setup.imagePriceUnavailable'] : code === 'size-unavailable' ? setup.locales[ctx.locale ?? 'en']['setup.imageSizeUnavailable'] : config.refusals[code][ctx.locale ?? 'en'] });
    const { prompt, width, height, out_dir = '.' } = args;
    if (typeof prompt !== 'string' || !prompt.trim()
      || Object.keys(args).some(key => !Object.hasOwn(image.input.properties, key))) return refuse('bad-prompt');
    let size: string | undefined;
    if (width !== undefined || height !== undefined) {
      if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height)) return refuse('bad-prompt');
      size = `${width}x${height}`;
      if (!config.sizes.includes(size)) return refuse('bad-prompt');
    }
    if (typeof out_dir !== 'string' || !out_dir.trim()) return refuse('bad-path');
    const outDir = await workspaceDir(ctx.cwd, out_dir).catch(() => undefined);
    if (!outDir) return refuse('bad-path');
    if (!ctx.imageRunner) return refuse('no-credit');
    try {
      const result = await ctx.imageRunner.run({ prompt, size, outDir }, ctx.signal ?? new AbortController().signal);
      return 'refused' in result ? refuse(result.refused) : result;
    } catch {
      return refuse('engine-unavailable');
    }
  },
};
