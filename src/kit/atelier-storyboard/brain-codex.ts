import { mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import rawStoryboard from '../../../graphs/policies/atelier-storyboard.yaml';
import rawProviderPick from '../../../graphs/policies/provider-pick.yaml';
import {
  checkCodexLogin,
  isCodexMissingError,
  runCodexCli,
  type CodexExecFn,
  type CodexLoginStatus,
} from '../codex-exec/index.js';
import type { KeyStore } from '../provider-pick/key-store.js';
import {
  parseProviderPickPolicy,
  type Locale,
  type ProviderPickPolicy,
  type Source as ProviderSource,
} from '../provider-pick/model.js';
import { resolve, type ResolveCtx } from '../provider-pick/resolve.js';
import {
  catalogRouteModelId,
  loadLlmCatalog,
  resolveCatalog,
  type LlmCatalog,
} from '../resource-facts/llm-catalog.js';

export interface DirectorCodexFlags {
  readonly schema: string;
  readonly output: string;
  readonly model: string;
  readonly image: string;
}

export interface DirectorPolicy {
  readonly brains: readonly string[];
  readonly codex_route: string;
  readonly forbidden_families: readonly string[];
  readonly scenes: number;
  readonly shots: number;
  readonly seconds_per_shot: number;
  readonly duration_tolerance_s: number;
  readonly max_attempts: number;
  readonly check_s: number;
  readonly timeout_s: number;
  readonly max_output_bytes: number;
  readonly max_error_lines: number;
  readonly codex_args: readonly string[];
  readonly codex_flags: DirectorCodexFlags;
  readonly brand_format: string;
  readonly brand_none: string;
  readonly provider_format: string;
  readonly prompt_template: string;
  readonly provider_any: string;
  readonly pictures_format: string;
  readonly clip_format: string;
  readonly pictures_none: string;
  readonly retry_template: string;
}

export type BrainFailureStatus = 'login' | 'missing' | 'failed' | 'timeout' | 'cancelled';
export type BrainResult = { status: 'ready'; text: string } | { status: BrainFailureStatus; busy?: true; spent?: true };
export type BrainPort = (
  prompt: string,
  schema: Record<string, unknown>,
  image?: string | Uint8Array | readonly Uint8Array[] | null,
  signal?: AbortSignal,
) => Promise<BrainResult>;

export type BrainPick =
  | { status: 'ready'; provider: string; source: 'subscription'; brain: BrainPort }
  | { status: 'pending'; provider: string; source: Exclude<ProviderSource, 'subscription'>; guidance: string }
  | { status: 'none'; guidance: string };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isNonEmptyStr = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const isStrList = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.every(isNonEmptyStr);

export function parseDirectorPolicy(raw: unknown): DirectorPolicy {
  const root = isObj(raw) ? raw : {};
  const d = isObj(root.director) ? root.director : null;
  if (!d) throw new Error('atelier-storyboard.yaml: missing director section');
  const positiveInt = (key: string): number => {
    const value = d[key];
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
      throw new Error(`atelier-storyboard.yaml: invalid director.${key}`);
    }
    return value;
  };
  const nonNegativeNum = (key: string): number => {
    const value = d[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      throw new Error(`atelier-storyboard.yaml: invalid director.${key}`);
    }
    return value;
  };
  const str = (key: string): string => {
    const value = d[key];
    if (!isNonEmptyStr(value)) throw new Error(`atelier-storyboard.yaml: invalid director.${key}`);
    return value;
  };
  const list = (key: string): string[] => {
    const value = d[key];
    if (!isStrList(value)) throw new Error(`atelier-storyboard.yaml: invalid director.${key}`);
    return value;
  };
  const flagsRaw = isObj(d.codex_flags) ? d.codex_flags : null;
  if (!flagsRaw) throw new Error('atelier-storyboard.yaml: invalid director.codex_flags');
  const flag = (key: keyof DirectorCodexFlags): string => {
    const value = flagsRaw[key];
    if (!isNonEmptyStr(value)) throw new Error(`atelier-storyboard.yaml: invalid director.codex_flags.${key}`);
    return value;
  };
  return {
    brains: list('brains'),
    codex_route: str('codex_route'),
    forbidden_families: list('forbidden_families'),
    scenes: positiveInt('scenes'),
    shots: positiveInt('shots'),
    seconds_per_shot: positiveInt('seconds_per_shot'),
    duration_tolerance_s: nonNegativeNum('duration_tolerance_s'),
    max_attempts: positiveInt('max_attempts'),
    check_s: positiveInt('check_s'),
    timeout_s: positiveInt('timeout_s'),
    max_output_bytes: positiveInt('max_output_bytes'),
    max_error_lines: positiveInt('max_error_lines'),
    codex_args: list('codex_args'),
    codex_flags: {
      schema: flag('schema'),
      output: flag('output'),
      model: flag('model'),
      image: flag('image'),
    },
    brand_format: str('brand_format'),
    brand_none: str('brand_none'),
    provider_format: str('provider_format'),
    prompt_template: str('prompt_template'),
    provider_any: str('provider_any'),
    pictures_format: str('pictures_format'),
    clip_format: str('clip_format'),
    pictures_none: str('pictures_none'),
    retry_template: str('retry_template'),
  };
}

export const directorPolicy: DirectorPolicy = parseDirectorPolicy(rawStoryboard);

/** Resolve and validate the catalog route for the Codex director brain. */
export function resolveDirectorRoute(
  routeName: string,
  forbiddenFamilies: readonly string[],
  catalog: LlmCatalog = loadLlmCatalog(),
): { route: string; modelId: string; family: string } {
  const resolved = resolveCatalog(routeName, catalog);
  if (!resolved || !resolved.route) {
    throw new Error(`director.codex_route: unknown catalog route "${routeName}"`);
  }
  if (forbiddenFamilies.includes(resolved.model.family)) {
    throw new Error(
      `director.codex_route "${routeName}" resolves to forbidden model family "${resolved.model.family}"`,
    );
  }
  return {
    route: resolved.route.name,
    modelId: catalogRouteModelId(routeName, catalog),
    family: resolved.model.family,
  };
}

function classifyAbort(signal?: AbortSignal): 'timeout' | 'cancelled' {
  const reason = signal?.reason as { name?: string } | undefined;
  return reason?.name === 'TimeoutError' ? 'timeout' : 'cancelled';
}

export interface CreateCodexBrainOptions {
  policy?: DirectorPolicy;
  catalog?: LlmCatalog;
  env?: NodeJS.ProcessEnv;
  exec?: CodexExecFn;
}

/** Create a BrainPort backed by the customer's Codex subscription CLI. */
export function createCodexBrain(options: CreateCodexBrainOptions = {}): BrainPort {
  const policy = options.policy ?? directorPolicy;
  const { modelId } = resolveDirectorRoute(policy.codex_route, policy.forbidden_families, options.catalog);
  const maxBytes = Math.max(1, policy.max_output_bytes);
  const flags = policy.codex_flags;

  return async (prompt, schema, image, signal) => {
    if (signal?.aborted) return { status: classifyAbort(signal) };
    const dir = await mkdtemp(join(tmpdir(), 'atelier-director-'));
    try {
      const login = await checkCodexLogin({ cwd: dir, env: options.env, signal, exec: options.exec });
      if (login === 'missing') return { status: 'missing' };
      if (login === 'cancelled') return { status: classifyAbort(signal) };
      if (login !== 'logged-in') return { status: 'login' };

      const schemaPath = join(dir, 'schema.json');
      const outputPath = join(dir, 'last-message.json');
      await writeFile(schemaPath, JSON.stringify(schema), 'utf8');

      const imagePaths: string[] = [];
      if (typeof image === 'string' && image.trim()) {
        imagePaths.push(image.trim());
      } else if (image && typeof image !== 'string') {
        for (const [i, bytes] of (image instanceof Uint8Array ? [image] : image).entries()) {
          if (!bytes.byteLength) continue;
          const path = join(dir, i ? `picture-${i + 1}.png` : 'product.png');
          await writeFile(path, bytes);
          imagePaths.push(path);
        }
      }

      const args = [
        ...policy.codex_args,
        flags.schema,
        schemaPath,
        flags.output,
        outputPath,
        ...imagePaths.flatMap(path => [flags.image, path]),
        flags.model,
        modelId,
        '--',
        prompt,
      ];

      await runCodexCli(args, { cwd: dir, env: options.env, signal, exec: options.exec });
      if (signal?.aborted) return { status: classifyAbort(signal) };

      const handle = await open(outputPath, 'r');
      try {
        const info = await handle.stat();
        if (info.size <= 0 || info.size > maxBytes) return { status: 'failed' };
        const buffer = Buffer.alloc(maxBytes + 1);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
        if (bytesRead <= 0 || bytesRead > maxBytes) return { status: 'failed' };
        const text = buffer.subarray(0, bytesRead).toString('utf8').trim();
        return text ? { status: 'ready', text } : { status: 'failed' };
      } finally {
        await handle.close();
      }
    } catch (error) {
      if (signal?.aborted) return { status: classifyAbort(signal) };
      if (isCodexMissingError(error, signal)) return { status: 'missing' };
      // The CLI gives up at the first «too many requests» and tells it in its last lines: the caller may ask again after a moment.
      const said = isObj(error) && typeof error.stdout === 'string' ? error.stdout.slice(error.stdout.lastIndexOf('"turn.failed"')) : '';
      return { status: 'failed', ...(/status:? (?:429|503)\b/u.test(said) ? { busy: true as const } : {}) };
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  };
}

const defaultProviderPick = parseProviderPickPolicy(rawProviderPick);

export interface PickBrainOptions {
  keys: KeyStore;
  seatsFile: string;
  locale: Locale;
  policy?: DirectorPolicy;
  providerPickPolicy?: ProviderPickPolicy;
  catalog?: LlmCatalog;
  env?: NodeJS.ProcessEnv;
  exec?: CodexExecFn;
  codexLogin?: () => Promise<CodexLoginStatus>;
  createCodexBrain?: () => BrainPort;
  now?: () => number;
}

/** A Codex that never answers (blocked by the system, waiting for a key) counts as not signed in; its process is ended. */
async function askInTime(ask: (signal: AbortSignal) => Promise<CodexLoginStatus>, ms: number): Promise<CodexLoginStatus> {
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<CodexLoginStatus>(resolve => { timer = setTimeout(() => { stop.abort(new DOMException('too late', 'TimeoutError')); resolve('cancelled'); }, ms); }); // wait-reason: the program has check_s to answer
  try { return await Promise.race([ask(stop.signal), late]); } finally { clearTimeout(timer); }
}

/** Pick the first adapted director brain in policy order via provider-pick `llm`. */
export async function pickBrain(options: PickBrainOptions): Promise<BrainPick> {
  const policy = options.policy ?? directorPolicy;
  const pickPolicy = options.providerPickPolicy ?? defaultProviderPick;

  if (policy.brains.includes('codex-subscription')) {
    resolveDirectorRoute(policy.codex_route, policy.forbidden_families, options.catalog);
  }

  let loginPromise: Promise<CodexLoginStatus> | undefined;
  const checkLogin = () =>
    (loginPromise ??= (
      options.codexLogin ?? (() => askInTime(signal => checkCodexLogin({ env: options.env, exec: options.exec, signal }), policy.check_s * 1000))
    )());

  const ctx: ResolveCtx = {
    policy: pickPolicy,
    keys: options.keys,
    seatsFile: options.seatsFile,
    locale: options.locale,
    subscriptions: {
      'codex-subscription': async () => (await checkLogin()) === 'logged-in',
    },
    now: options.now,
  };

  for (const provider of policy.brains) {
    const match = await resolve('llm', { ...ctx, pinned: { provider } });
    if (!('none' in match) && match.provider === 'codex-subscription' && match.source === 'subscription') {
      const brain = (
        options.createCodexBrain ??
        (() => createCodexBrain({ policy, catalog: options.catalog, env: options.env, exec: options.exec }))
      )();
      return { status: 'ready', provider: match.provider, source: 'subscription', brain };
    }
  }

  const guidance = pickPolicy.capabilities.llm?.guidance[options.locale] ?? '';
  const anyAvailable = await resolve('llm', ctx);
  if (!('none' in anyAvailable) && !policy.brains.includes(anyAvailable.provider)) {
    return {
      status: 'pending',
      provider: anyAvailable.provider,
      source: anyAvailable.source as Exclude<ProviderSource, 'subscription'>,
      guidance,
    };
  }
  return { status: 'none', guidance: 'none' in anyAvailable ? anyAvailable.guidance : guidance };
}
