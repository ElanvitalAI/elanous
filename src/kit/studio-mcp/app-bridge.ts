import product from '../../../graphs/policies/atelier-product.yaml';
import policy from '../../../graphs/policies/studio-mcp.yaml';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, chmod, lstat, mkdir, open, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { StudioCommand } from './registry.js';
import type { StudioLocale, StudioText } from './connect.js';

type BridgeRefusal =
  | 'atelier-not-installed' | 'app-timeout' | 'app-busy' | 'unknown-command' | 'bad-path' | 'bad-arguments'
  | 'panel-not-placed' | 'engine-missing' | 'engine-integrity' | 'engine-unavailable' | 'input' | 'cli' | 'verify' | 'save'
  | 'project-save' | 'project-open';

export const appPolicy = policy.app_bridge as {
  request_folder: string;
  timeout_ms: number;
  window_timeout_ms: number;
  poll_ms: number;
  max_message_bytes: number;
  max_text_length: number;
  install: Record<'win32' | 'darwin', string[]>;
  files: Record<'prop' | 'picture' | 'brand', { extensions: string[]; max_bytes: number }>;
  walls: string[];
  panels: string[];
  panel_words: string;
  psd: { command: string; extension: string; max_name_length: number; max_collision_attempts: number };
  edit_max_steps: number;
  titles: Record<'open' | 'place' | 'edit' | 'state' | 'panel' | 'render' | 'psd', StudioText>;
  refusals: Record<BridgeRefusal, StudioText>;
};
export const commandFlag = '--studio-command';
const requestName = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}\.json$/iu;

export type StudioResult = Record<string, unknown>;
export interface AppRequest {
  id: string;
  args: Record<string, unknown>;
  locale: StudioLocale;
  cwd?: string;
  /** The chat of Elanous asked: nothing may be sent out to answer it. */
  chat?: boolean;
}

export interface AppBridgeOptions {
  home?: string;
  platform?: NodeJS.Platform;
  localAppData?: string;
  ownerExecutable?: string;
  launch?: (executable: string, argv: string[]) => Promise<void>;
  timeoutMs?: number;
}

export function appRefusal(code: keyof typeof appPolicy.refusals, locale: StudioLocale): StudioResult {
  return { code, message: appPolicy.refusals[code][locale].replace('{app}', () => product.app.name[locale]) };
}

export const studioRequestDir = (home = homedir()) => resolve(home, appPolicy.request_folder);
export const studioResultPath = (path: string) => path.replace(/\.json$/u, '.result.json');

export function acceptsStudioRequest(path: string, home?: string): boolean {
  const name = basename(path);
  return requestName.test(name) && path === join(studioRequestDir(home), name);
}

export function isStudioRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export async function readStudioJson(path: string): Promise<unknown> {
  const info = await lstat(path);
  if (!info.isFile() || info.size > appPolicy.max_message_bytes
    || (process.platform !== 'win32' && (info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0))) {
    throw new Error('Invalid studio message');
  }
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const data = Buffer.alloc(appPolicy.max_message_bytes + 1);
    const { bytesRead } = await file.read(data, 0, data.length, null);
    if (bytesRead > appPolicy.max_message_bytes) throw new Error('Studio message too large');
    return JSON.parse(data.toString('utf8', 0, bytesRead));
  } finally {
    await file.close();
  }
}

export async function writeStudioJson(path: string, value: unknown): Promise<void> {
  const data = JSON.stringify(value);
  if (Buffer.byteLength(data) > appPolicy.max_message_bytes) throw new Error('Studio message too large');
  const file = await open(path, 'wx', 0o600);
  try {
    await file.writeFile(data);
  } finally {
    await file.close();
  }
}

async function findExecutable(options: AppBridgeOptions): Promise<string | undefined> {
  const platform = options.platform ?? process.platform;
  const local = options.localAppData ?? process.env.LOCALAPPDATA;
  const install = platform === 'win32' && local ? appPolicy.install.win32
    : platform === 'darwin' ? appPolicy.install.darwin : [];
  const candidates = [options.ownerExecutable, ...install.map(path => path
    .replace('{LOCALAPPDATA}', () => local ?? '').replaceAll('{base}', product.app.artifact_base))];
  for (const path of candidates) {
    if (!path || !isAbsolute(path)) continue;
    try {
      if (!(await stat(path)).isFile()) continue;
      await access(path, platform === 'win32' ? constants.F_OK : constants.X_OK);
      return path;
    } catch { /* Try the next registered installation. */ }
  }
}

async function launchApp(executable: string, argv: string[]): Promise<void> {
  const { ELECTRON_RUN_AS_NODE: _runAsNode, ...env } = process.env;
  await new Promise<void>((resolveSpawn, reject) => {
    const child = spawn(executable, argv, { detached: true, stdio: 'ignore', env });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolveSpawn(); });
  });
}

export async function callStudioApp(request: AppRequest, signal?: AbortSignal, options: AppBridgeOptions = {}): Promise<StudioResult> {
  const executable = await findExecutable(options);
  if (!executable) return appRefusal('atelier-not-installed', request.locale);
  const directory = studioRequestDir(options.home);
  const path = join(directory, `${randomUUID()}.json`);
  const result = studioResultPath(path);
  const timeout = Math.max(appPolicy.poll_ms, Math.min(options.timeoutMs ?? appPolicy.timeout_ms, appPolicy.timeout_ms));
  const deadline = performance.now() + timeout;
  try {
    signal?.throwIfAborted();
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const info = await lstat(directory);
    if (!info.isDirectory() || (process.platform !== 'win32' && info.uid !== process.getuid?.())) {
      return appRefusal('app-timeout', request.locale);
    }
    if (process.platform !== 'win32') await chmod(directory, 0o700);
    await writeStudioJson(path, request);
    await (options.launch ?? launchApp)(executable, [commandFlag, path]);
    while (performance.now() < deadline) {
      try {
        const response = await readStudioJson(result);
        if (isStudioRecord(response)) return response;
      } catch { /* A result can still be in the process of being written. */ }
      await delay(Math.min(appPolicy.poll_ms, Math.max(0, deadline - performance.now())), undefined, { signal });
    }
  } catch {
    // Errors may contain local paths or process details. Return the localized refusal only.
  } finally {
    await Promise.allSettled([rm(path, { force: true }), rm(result, { force: true })]);
  }
  return appRefusal('app-timeout', request.locale);
}

export type AppSchema = { description?: string } & (
  | { type: 'string'; maxLength?: number; enum?: readonly string[] }
  | { type: 'number' | 'boolean' }
  | { type: 'array'; items: AppSchema; minItems?: number; maxItems?: number }
  | { type: 'object'; properties: Record<string, AppSchema>; required?: readonly string[]; additionalProperties?: boolean });

function matches(value: unknown, schema: AppSchema): boolean {
  switch (schema.type) {
    case 'string':
      return typeof value === 'string' && Boolean(value.trim())
        && (schema.maxLength === undefined || value.length <= schema.maxLength)
        && (schema.enum === undefined || schema.enum.includes(value));
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'array':
      return Array.isArray(value) && (schema.minItems === undefined || value.length >= schema.minItems)
        && (schema.maxItems === undefined || value.length <= schema.maxItems)
        && value.every(item => schema.items.type === 'object' && schema.items.additionalProperties === true ? true : matches(item, schema.items));
    case 'object':
      return isStudioRecord(value)
        && (schema.required ?? []).every(key => Object.hasOwn(value, key))
        && Object.entries(value).every(([key, entry]) => Object.hasOwn(schema.properties, key) ? matches(entry, schema.properties[key]!) : schema.additionalProperties === true);
  }
}

export interface AppCommand extends StudioCommand {
  where: 'app';
  validate(args: unknown): args is Record<string, unknown>;
}

export function defineAppCommand(definition: {
  id: string;
  title: StudioText;
  input: Extract<AppSchema, { type: 'object' }>;
  output: Record<string, unknown>;
  check?(args: Record<string, unknown>): boolean;
  resolvePaths?(cwd: string, args: Record<string, unknown>): Record<string, unknown>;
}): AppCommand {
  const { id, title, input, output, check, resolvePaths } = definition;
  const validate = (args: unknown): args is Record<string, unknown> =>
    isStudioRecord(args) && matches(args, input) && (!check || check(args));
  return {
    id, title, where: 'app', input: { ...input, additionalProperties: false }, output,
    validate,
    run(ctx, args) {
      const locale = ctx.locale ?? 'en';
      if (!validate(args)) return Promise.resolve(appRefusal('bad-arguments', locale));
      return callStudioApp({ id, args: resolvePaths?.(ctx.cwd, args) ?? args, locale, cwd: ctx.cwd, ...(ctx.chat ? { chat: true } : {}) }, ctx.signal, { timeoutMs: appPolicy.window_timeout_ms, ...ctx.appBridge });
    },
  };
}
