import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import {
  emptyGraphCapabilityRegistry,
  registerGraphCapabilityContract,
  registerGraphCapabilityProviderDeclaration,
  type GraphCapabilityContract,
  type GraphCapabilityProvider,
  type GraphCapabilityRegistry,
  type GraphContractId,
  type LegacyGraphCapabilityProviders,
} from '../capabilities.js';
import type { InProcessHandlerContext } from '../in-process-registry.js';
import type { STTOpts, STTProvider, STTResult } from '../../voice/stt-provider.js';

export interface SttCapabilityPolicy {
  readonly version: number;
  readonly contractId: GraphContractId;
  readonly providerId: string;
  readonly tier: 'free' | 'byok' | 'paid';
  readonly maxPayloadBytes: number;
  readonly maxPromptChars: number;
  readonly minTemperature: number;
  readonly maxTemperature: number;
  readonly allowedMimeTypes: readonly string[];
  readonly defaultMimeType: string;
}

export interface SttCapabilityRequest {
  readonly audio: Buffer;
  readonly mimeType: string;
  readonly language?: string;
  readonly prompt?: string;
  readonly temperature?: number;
}

export interface SttExecutionResult {
  readonly providerId: string;
  readonly result: STTResult;
}

export type SttCapabilityExecutor = (
  audio: Buffer,
  opts: STTOpts,
  context: InProcessHandlerContext,
) => Promise<SttExecutionResult>;

export interface SttCapabilityOptions {
  readonly policy?: SttCapabilityPolicy;
  readonly policyPath?: string;
  /** Ordered STT providers to attempt (primary first, fallback on runtime error). */
  readonly providers?: readonly STTProvider[];
  /** Single-provider shorthand; appended if `providers` is omitted. */
  readonly provider?: STTProvider;
  /** Override executor seam for tests or custom adapters. */
  readonly execute?: SttCapabilityExecutor;
  readonly available?: () => boolean | Promise<boolean>;
}

export const STT_TRANSCRIBE_CONTRACT_ID = 'stt.transcribe@1' as const;

export const STT_TRANSCRIBE_CONTRACT: GraphCapabilityContract = Object.freeze({
  id: STT_TRANSCRIBE_CONTRACT_ID,
  input: {
    type: 'object',
    properties: {
      bytes: { type: 'object' },
      base64: { type: 'string' },
      mimeType: { type: 'string' },
      language: { type: 'string' },
      prompt: { type: 'string' },
      temperature: { type: 'number' },
    },
  },
  output: {
    type: 'object',
    required: ['text', 'provider', 'mimeType', 'bytes', 'sha256'],
    properties: {
      text: { type: 'string' },
      language: { type: 'string' },
      durationMs: { type: 'number' },
      provider: { type: 'string' },
      mimeType: { type: 'string' },
      bytes: { type: 'number' },
      sha256: { type: 'string' },
    },
  },
  guarantees: {
    sourceAttribution: true,
  },
});

const PRESERVED_FAILURE_CODES = Object.freeze([
  'INVALID_INPUT',
  'UNSUPPORTED_MEDIA_TYPE',
  'PAYLOAD_TOO_LARGE',
  'STT_NO_AVAILABLE_PROVIDER',
  'STT_FAILED',
] as const);

const DEFAULT_POLICY_PATH = resolve(
  import.meta.dir,
  '../../../graphs/policies/cap-provider-stt.yaml',
);

const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;
const LANGUAGE_CODE_RE = /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function asPositiveInt(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw new Error(`cap-provider-stt policy invalid ${field}`);
  }
  return value;
}

function asFiniteNumber(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`cap-provider-stt policy invalid ${field}`);
  }
  return value;
}

function asNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`cap-provider-stt policy invalid ${field}`);
  }
  return value.trim();
}

function asStringList(value: unknown, field: string): readonly string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error(`cap-provider-stt policy invalid ${field}`);
  }
  const normalized = value.map((item) => {
    if (typeof item !== 'string' || !item.trim()) {
      throw new Error(`cap-provider-stt policy invalid ${field} entry`);
    }
    return item.trim().toLowerCase();
  });
  return Object.freeze(normalized);
}

export function parseSttCapabilityPolicy(raw: unknown): SttCapabilityPolicy {
  if (!isRecord(raw)) {
    throw new Error('cap-provider-stt policy must be an object');
  }
  const version = asPositiveInt(raw.version, 'version');
  const contractId = asNonEmptyString(raw.contract_id, 'contract_id') as GraphContractId;
  const providerId = asNonEmptyString(raw.provider_id, 'provider_id');
  const tierRaw = asNonEmptyString(raw.tier, 'tier');
  if (tierRaw !== 'free' && tierRaw !== 'byok' && tierRaw !== 'paid') {
    throw new Error(`cap-provider-stt policy invalid tier: ${tierRaw}`);
  }
  const maxPayloadBytes = asPositiveInt(raw.max_payload_bytes, 'max_payload_bytes');
  const maxPromptChars = asPositiveInt(raw.max_prompt_chars, 'max_prompt_chars');
  const minTemperature = asFiniteNumber(raw.min_temperature, 'min_temperature');
  const maxTemperature = asFiniteNumber(raw.max_temperature, 'max_temperature');
  if (minTemperature < 0 || maxTemperature < minTemperature) {
    throw new Error('cap-provider-stt policy invalid temperature range');
  }
  const allowedMimeTypes = asStringList(raw.allowed_mime_types, 'allowed_mime_types');
  const defaultMimeType = asNonEmptyString(raw.default_mime_type, 'default_mime_type').toLowerCase();
  if (!allowedMimeTypes.includes(defaultMimeType)) {
    throw new Error('cap-provider-stt policy default_mime_type not in allowed_mime_types');
  }

  return Object.freeze({
    version,
    contractId,
    providerId,
    tier: tierRaw,
    maxPayloadBytes,
    maxPromptChars,
    minTemperature,
    maxTemperature,
    allowedMimeTypes,
    defaultMimeType,
  });
}

let cachedDefaultPolicy: SttCapabilityPolicy | undefined;

export function loadSttCapabilityPolicy(policyPath: string = DEFAULT_POLICY_PATH): SttCapabilityPolicy {
  if (policyPath === DEFAULT_POLICY_PATH && cachedDefaultPolicy) {
    return cachedDefaultPolicy;
  }
  const text = readFileSync(policyPath, 'utf8');
  const parsed = parseSttCapabilityPolicy(parseYaml(text));
  if (policyPath === DEFAULT_POLICY_PATH) {
    cachedDefaultPolicy = parsed;
  }
  return parsed;
}

export function resolveSttCapabilityPolicyPath(repoRoot: string): string {
  return join(repoRoot, 'graphs/policies/cap-provider-stt.yaml');
}

function decodeBase64Strict(encoded: string): Buffer | undefined {
  const compact = encoded.replace(/\s+/g, '');
  if (!compact || compact.length % 4 !== 0 || !BASE64_RE.test(compact)) {
    return undefined;
  }
  const buf = Buffer.from(compact, 'base64');
  return buf.byteLength > 0 ? buf : undefined;
}

function extractAudioBuffer(value: Record<string, unknown>): Buffer | undefined {
  if (Buffer.isBuffer(value.bytes)) {
    return value.bytes.byteLength > 0 ? value.bytes : undefined;
  }
  if (value.bytes instanceof Uint8Array) {
    return value.bytes.byteLength > 0
      ? Buffer.from(value.bytes.buffer, value.bytes.byteOffset, value.bytes.byteLength)
      : undefined;
  }
  if (typeof value.base64 === 'string') {
    return decodeBase64Strict(value.base64);
  }
  return undefined;
}

export type ParseSttInputResult =
  | { readonly ok: true; readonly request: SttCapabilityRequest }
  | { readonly ok: false; readonly error: 'INVALID_INPUT' | 'UNSUPPORTED_MEDIA_TYPE' | 'PAYLOAD_TOO_LARGE' };

export function parseSttCapabilityInput(
  raw: unknown,
  policy: SttCapabilityPolicy,
): ParseSttInputResult {
  if (!isRecord(raw)) return { ok: false, error: 'INVALID_INPUT' };
  const audio = extractAudioBuffer(raw);
  if (!audio) return { ok: false, error: 'INVALID_INPUT' };

  const mimeRaw = raw.mimeType === undefined ? policy.defaultMimeType : raw.mimeType;
  if (typeof mimeRaw !== 'string' || !mimeRaw.trim()) {
    return { ok: false, error: 'INVALID_INPUT' };
  }
  const mimeType = mimeRaw.trim().toLowerCase();
  if (!policy.allowedMimeTypes.includes(mimeType)) {
    return { ok: false, error: 'UNSUPPORTED_MEDIA_TYPE' };
  }

  if (audio.byteLength > policy.maxPayloadBytes) {
    return { ok: false, error: 'PAYLOAD_TOO_LARGE' };
  }

  let language: string | undefined;
  if (raw.language !== undefined) {
    if (typeof raw.language !== 'string' || !LANGUAGE_CODE_RE.test(raw.language.trim())) {
      return { ok: false, error: 'INVALID_INPUT' };
    }
    language = raw.language.trim();
  }

  let prompt: string | undefined;
  if (raw.prompt !== undefined) {
    if (typeof raw.prompt !== 'string' || raw.prompt.length > policy.maxPromptChars) {
      return { ok: false, error: 'INVALID_INPUT' };
    }
    prompt = raw.prompt;
  }

  let temperature: number | undefined;
  if (raw.temperature !== undefined) {
    if (
      typeof raw.temperature !== 'number'
      || !Number.isFinite(raw.temperature)
      || raw.temperature < policy.minTemperature
      || raw.temperature > policy.maxTemperature
    ) {
      return { ok: false, error: 'INVALID_INPUT' };
    }
    temperature = raw.temperature;
  }

  return {
    ok: true,
    request: {
      audio,
      mimeType,
      ...(language ? { language } : {}),
      ...(prompt !== undefined ? { prompt } : {}),
      ...(temperature !== undefined ? { temperature } : {}),
    },
  };
}

function resolveProviderList(options: SttCapabilityOptions): readonly STTProvider[] {
  if (options.providers) return options.providers;
  if (options.provider) return [options.provider];
  return [];
}

/** Graph capability provider for `stt.transcribe@1` (GAP row 6). Fails closed on invalid input, policy violation, or provider exhaustion. */
export function createSttCapabilityProvider(options: SttCapabilityOptions = {}): GraphCapabilityProvider {
  const policy = options.policy ?? loadSttCapabilityPolicy(options.policyPath);

  return async (context) => {
    const rawInput = context.nodeInput !== undefined ? context.nodeInput : context.input;
    const parsed = parseSttCapabilityInput(rawInput, policy);
    if (!parsed.ok) {
      return { ok: false, outcome: 'failed', error: parsed.error };
    }

    const { request } = parsed;
    const opts: STTOpts = {
      ...(request.language ? { language: request.language } : {}),
      ...(request.prompt !== undefined ? { prompt: request.prompt } : {}),
      ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
    };

    try {
      let execution: SttExecutionResult | undefined;
      let attempts = 0;

      if (options.execute) {
        attempts = 1;
        execution = await options.execute(request.audio, opts, context);
      } else {
        const providers = resolveProviderList(options);
        if (providers.length === 0) {
          return {
            ok: false,
            outcome: 'failed',
            error: 'STT_NO_AVAILABLE_PROVIDER',
            evidence: { attempts: 0 },
          };
        }
        let lastErrorMessage = 'all STT providers failed';
        for (const provider of providers) {
          attempts += 1;
          try {
            const result = await provider.transcribeBatch(request.audio, opts);
            execution = { providerId: provider.id, result };
            break;
          } catch (err) {
            lastErrorMessage = err instanceof Error ? err.message : String(err);
          }
        }
        if (!execution) {
          return {
            ok: false,
            outcome: 'failed',
            error: 'STT_FAILED',
            evidence: { attempts, message: lastErrorMessage },
          };
        }
      }

      if (typeof execution.result.text !== 'string') {
        return {
          ok: false,
          outcome: 'failed',
          error: 'STT_FAILED',
          evidence: { provider: execution.providerId, attempts },
        };
      }

      const sha256 = createHash('sha256').update(request.audio).digest('hex');
      const output = {
        text: execution.result.text,
        ...(execution.result.language !== undefined ? { language: execution.result.language } : {}),
        ...(execution.result.durationMs !== undefined ? { durationMs: execution.result.durationMs } : {}),
        provider: execution.providerId,
        mimeType: request.mimeType,
        bytes: request.audio.byteLength,
        sha256,
      };
      return {
        ok: true,
        outcome: 'done',
        result: output,
        evidence: {
          source: execution.providerId,
          provider: execution.providerId,
          mimeType: request.mimeType,
          bytes: request.audio.byteLength,
          sha256,
          textLength: execution.result.text.length,
          attempts,
        },
      };
    } catch {
      return { ok: false, outcome: 'failed', error: 'STT_FAILED' };
    }
  };
}

export function createSttCapabilityProviders(
  options: SttCapabilityOptions = {},
): LegacyGraphCapabilityProviders {
  return { stt: createSttCapabilityProvider(options) };
}

export const sttCapabilityProviders = createSttCapabilityProviders();

export function registerSttCapability(
  registry: GraphCapabilityRegistry,
  options: SttCapabilityOptions = {},
): GraphCapabilityRegistry {
  const policy = options.policy ?? loadSttCapabilityPolicy(options.policyPath);
  const withContract = registerGraphCapabilityContract(registry, {
    ...STT_TRANSCRIBE_CONTRACT,
    id: policy.contractId,
  });
  return registerGraphCapabilityProviderDeclaration(withContract, {
    id: policy.providerId,
    provides: [policy.contractId],
    tier: policy.tier,
    ...(options.available ? { available: options.available } : {}),
    guarantees: { sourceAttribution: true },
    preserveFailureCodes: PRESERVED_FAILURE_CODES,
    invoke: createSttCapabilityProvider({ ...options, policy }),
  });
}

export function createSttCapabilityRegistry(
  options: SttCapabilityOptions = {},
): GraphCapabilityRegistry {
  return registerSttCapability(emptyGraphCapabilityRegistry(), options);
}
