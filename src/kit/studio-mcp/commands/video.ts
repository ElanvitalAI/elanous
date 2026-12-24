import { lstat, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import tour from '../../../../graphs/policies/booth-studio-tour-video.yaml';
import policy from '../../../../graphs/policies/studio-mcp.yaml';
import setup from '../../../../graphs/policies/booth-studio-strings/setup.yaml';
import { videoSpec, type VideoRefusal } from '../../compute-grant/client.js';
import type { StudioText } from '../connect.js';
import type { StudioCommand } from '../registry.js';

const requestIdPattern = /^[A-Za-z0-9._~-]+$/;
const config = policy.video as { title: StudioText; inputs: Record<string, StudioText>; refusals: Record<string, StudioText> };
const { durations } = videoSpec;
export const defaultSeconds = durations.reduce((best, value) =>
  Math.abs(value - tour.defaultSeconds) < Math.abs(best - tour.defaultSeconds) ? value : best);

export interface VideoRunner {
  run(input: { imagePath: string; outDir: string; prompt: string; seconds: number }, signal: AbortSignal): Promise<
    { mp4_path: string; seconds: number; left?: string } | { refused: VideoRefusal; request_id?: string }
  >;
  recover(input: { requestId: string; outDir: string }): Promise<
    { mp4_path: string; seconds?: number } | { refused: string; request_id?: string }
  >;
}

// Walk back to the workspace from either a regular input file or a possibly new output folder.
// lstat rejects links and junctions, including a dangling link above a missing output directory.
async function workspacePath(cwd: string, value: string, file: boolean) {
  const sub = relative(cwd, resolve(cwd, value));
  if (isAbsolute(sub) || sub.split(sep)[0] === '..' || (file && !sub)) return;
  const root = await realpath(cwd);
  const path = resolve(root, sub);
  for (let part = path; part !== root; part = dirname(part)) {
    if (dirname(part) === part) return;
    const info = await lstat(part).catch(error => {
      if (file || error.code !== 'ENOENT') throw error;
    });
    if (info && (info.isSymbolicLink() || !(file && part === path ? info.isFile() : info.isDirectory()))) return;
  }
  return path;
}

export const video: StudioCommand = {
  id: 'video', title: config.title,
  input: {
    type: 'object', additionalProperties: false,
    properties: {
      image_path: { type: 'string', minLength: 1, description: config.inputs.image_path.en },
      request_id: { type: 'string', pattern: requestIdPattern.source, description: config.inputs.request_id.en },
      prompt: { type: 'string', minLength: 1 },
      seconds: { type: 'integer', enum: durations, default: defaultSeconds },
      out_dir: { type: 'string', minLength: 1 },
    },
  },
  async run(ctx, args) {
    const refuse = (reason: string, id?: string) => {
      const code = Object.hasOwn(config.refusals, reason) ? reason : 'engine-unavailable';
      return { code, message: code === 'no-credit' ? setup.locales[ctx.locale ?? 'en']['setup.videoMissing'] : config.refusals[code][ctx.locale ?? 'en'],
        ...(typeof id === 'string' && requestIdPattern.test(id) ? { request_id: id } : {}) };
    };
    const { image_path, request_id, prompt = tour.prompt, seconds = defaultSeconds, out_dir = '.' } = args;
    const recovering = Object.hasOwn(args, 'request_id');
    if (recovering && (Object.hasOwn(args, 'image_path') || typeof request_id !== 'string' ||
        !requestIdPattern.test(request_id))) return refuse('bad-path');
    if (Object.keys(args).some(key => !Object.hasOwn(video.input.properties, key))) return refuse('bad-prompt');
    if (typeof out_dir !== 'string' || !out_dir.trim()) return refuse('bad-path');
    const outDir = await workspacePath(ctx.cwd, out_dir, false).catch(() => undefined);
    if (!outDir) return refuse('bad-path');
    try {
      if (recovering && typeof request_id === 'string') {
        if (!ctx.videoRunner) return refuse('no-credit');
        const result = await ctx.videoRunner.recover({ requestId: request_id, outDir });
        return 'refused' in result ? refuse(result.refused, result.request_id) : result;
      }
      if (typeof seconds !== 'number' || !durations.includes(seconds)) return refuse('bad-duration');
      if (typeof prompt !== 'string' || !prompt.trim()) return refuse('bad-prompt');
      if (typeof image_path !== 'string' || !image_path.trim()) return refuse('bad-path');
      const imagePath = await workspacePath(ctx.cwd, image_path, true).catch(() => undefined);
      if (!imagePath) return refuse('bad-path');
      if (!ctx.videoRunner) return refuse('no-credit');
      const result = await ctx.videoRunner.run({ imagePath, outDir, prompt, seconds }, ctx.signal ?? new AbortController().signal);
      return 'refused' in result ? refuse(result.refused, result.request_id) : result;
    } catch {
      return refuse('engine-unavailable');
    }
  },
};
