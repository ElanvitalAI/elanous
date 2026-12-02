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
import {
  getDefaultOcrRegistry,
  type OcrInput,
  type OcrRegistry,
  type OcrRequirements,
  type OcrResult,
} from '../../ocr/index.js';

export type OcrOutputFormat = 'text' | 'markdown' | 'html';

export interface OcrCapabilityPolicy {
  readonly version: number;
  readonly contractId: GraphContractId;
  readonly providerId: string;
  readonly tier: 'free' | 'byok' | 'paid';
  readonly maxPayloadBytes: number;
  readonly allowedMimeTypes: readonly string[];
  readonly allowedOutputFormats: readonly OcrOutputFormat[];
  readonly defaultOutputFormat: OcrOutputFormat;
  readonly defaultMimeType: string;
  readonly defaultFilename: string;
}

export interface OcrCapabilityRequest {
  readonly file: Uint8Array;
  readonly filename: string;
  readonly mimeType: string;
  readonly preferredOutput: OcrOutputFormat;
  readonly languageHint?: string;
  readonly requirements?: OcrRequirements;
}

export type OcrCapabilityExecutor = (
  input: OcrInput,
  requirements: OcrRequirements | undefined,
  context: InProcessHandlerContext,
) => Promise<OcrResult>;

export interface OcrCapabilityOptions {
  readonly policy?: OcrCapabilityPolicy;
  readonly policyPath?: string;
  readonly registry?: OcrRegistry;
  readonly execute?: OcrCapabilityExecutor;
  readonly available?: () => boolean | Promise<boolean>;
}

export const OCR_EXTRACT_CONTRACT_ID = 'ocr.extract@1' as const;

export const OCR_EXTRACT_CONTRACT: GraphCapabilityContract = Object.freeze({
  id: OCR_EXTRACT_CONTRACT_ID,
  input: {
    type: 'object',
    properties: {
      bytes: { type: 'object' },
      base64: { type: 'string' },
      filename: { type: 'string' },
      mimeType: { type: 'string' },
      preferredOutput: { type: 'string', enum: ['text', 'markdown', 'html'] },
      languageHint: { type: 'string' },
      requirements: { type: 'object' },
    },
  },
  output: {
    type: 'object',
    required: ['text', 'markdown', 'html', 'provider', 'mimeType', 'bytes', 'sha256'],
    properties: {
      text: { type: 'string' },
      markdown: { type: 'string' },
      html: { type: 'string' },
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
  'OCR_NO_AVAILABLE_PROVIDER',
  'OCR_AUTH_FAILED',
  'OCR_FAILED',
] as const);

const DEFAULT_POLICY_PATH = resolve(
  import.meta.dir,
  '../../../graphs/policies/cap-provider-ocr.yaml',
);

const SAFE_FILENAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function asPositiveInt(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw new Error(`cap-provider-ocr policy invalid ${field}`);
  }
  return value;
}

function asNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`cap-provider-ocr policy invalid ${field}`);
  }
  return value.trim();
}

function asStringList(value: unknown, field: string): readonly string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error(`cap-provider-ocr policy invalid ${field}`);
  }
  const normalized = value.map((item) => {
    if (typeof item !== 'string' || !item.trim()) {
      throw new Error(`cap-provider-ocr policy invalid ${field} entry`);
    }
    return item.trim().toLowerCase();
  });
  return Object.freeze(normalized);
}

export function parseOcrCapabilityPolicy(raw: unknown): OcrCapabilityPolicy {
  if (!isRecord(raw)) {
    throw new Error('cap-provider-ocr policy must be an object');
  }
  const version = asPositiveInt(raw.version, 'version');
  const contractId = asNonEmptyString(raw.contract_id, 'contract_id') as GraphContractId;
  const providerId = asNonEmptyString(raw.provider_id, 'provider_id');
  const tierRaw = asNonEmptyString(raw.tier, 'tier');
  if (tierRaw !== 'free' && tierRaw !== 'byok' && tierRaw !== 'paid') {
    throw new Error(`cap-provider-ocr policy invalid tier: ${tierRaw}`);
  }
  const maxPayloadBytes = asPositiveInt(raw.max_payload_bytes, 'max_payload_bytes');
  const allowedMimeTypes = asStringList(raw.allowed_mime_types, 'allowed_mime_types');
  const allowedOutputFormatsRaw = asStringList(raw.allowed_output_formats, 'allowed_output_formats');
  const allowedOutputFormats = allowedOutputFormatsRaw.map((fmt) => {
    if (fmt !== 'text' && fmt !== 'markdown' && fmt !== 'html') {
      throw new Error(`cap-provider-ocr policy invalid output format: ${fmt}`);
    }
    return fmt;
  });
  const defaultOutputRaw = asNonEmptyString(raw.default_output_format, 'default_output_format').toLowerCase();
  if (!allowedOutputFormats.includes(defaultOutputRaw as OcrOutputFormat)) {
    throw new Error(`cap-provider-ocr policy default_output_format not in allowed_output_formats`);
  }
  const defaultMimeType = asNonEmptyString(raw.default_mime_type, 'default_mime_type').toLowerCase();
  if (!allowedMimeTypes.includes(defaultMimeType)) {
    throw new Error(`cap-provider-ocr policy default_mime_type not in allowed_mime_types`);
  }
  const defaultFilename = asNonEmptyString(raw.default_filename, 'default_filename');
  if (!SAFE_FILENAME_RE.test(defaultFilename)) {
    throw new Error(`cap-provider-ocr policy invalid default_filename`);
  }

  return Object.freeze({
    version,
    contractId,
    providerId,
    tier: tierRaw,
    maxPayloadBytes,
    allowedMimeTypes,
    allowedOutputFormats: Object.freeze(allowedOutputFormats),
    defaultOutputFormat: defaultOutputRaw as OcrOutputFormat,
    defaultMimeType,
    defaultFilename,
  });
}

let cachedDefaultPolicy: OcrCapabilityPolicy | undefined;

export function loadOcrCapabilityPolicy(policyPath: string = DEFAULT_POLICY_PATH): OcrCapabilityPolicy {
  if (policyPath === DEFAULT_POLICY_PATH && cachedDefaultPolicy) {
    return cachedDefaultPolicy;
  }
  const text = readFileSync(policyPath, 'utf8');
  const parsed = parseOcrCapabilityPolicy(parseYaml(text));
  if (policyPath === DEFAULT_POLICY_PATH) {
    cachedDefaultPolicy = parsed;
  }
  return parsed;
}

export function resolveOcrCapabilityPolicyPath(repoRoot: string): string {
  return join(repoRoot, 'graphs/policies/cap-provider-ocr.yaml');
}

function decodeBase64Strict(encoded: string): Uint8Array | undefined {
  const compact = encoded.replace(/\s+/g, '');
  if (!compact || compact.length % 4 !== 0 || !BASE64_RE.test(compact)) {
    return undefined;
  }
  const buf = Buffer.from(compact, 'base64');
  if (buf.byteLength === 0) return undefined;
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

function extractRawBytes(value: Record<string, unknown>): Uint8Array | undefined {
  if (value.bytes instanceof Uint8Array) {
    return value.bytes.byteLength > 0 ? value.bytes : undefined;
  }
  if (typeof value.base64 === 'string') {
    return decodeBase64Strict(value.base64);
  }
  return undefined;
}

export type ParseOcrInputResult =
  | { readonly ok: true; readonly request: OcrCapabilityRequest }
  | { readonly ok: false; readonly error: 'INVALID_INPUT' | 'UNSUPPORTED_MEDIA_TYPE' | 'PAYLOAD_TOO_LARGE' };

export function parseOcrCapabilityInput(
  raw: unknown,
  policy: OcrCapabilityPolicy,
): ParseOcrInputResult {
  if (!isRecord(raw)) return { ok: false, error: 'INVALID_INPUT' };
  const file = extractRawBytes(raw);
  if (!file) return { ok: false, error: 'INVALID_INPUT' };

  const mimeTypeRaw = raw.mimeType === undefined ? policy.defaultMimeType : raw.mimeType;
  if (typeof mimeTypeRaw !== 'string' || !mimeTypeRaw.trim()) {
    return { ok: false, error: 'INVALID_INPUT' };
  }
  const mimeType = mimeTypeRaw.trim().toLowerCase();
  if (!policy.allowedMimeTypes.includes(mimeType)) {
    return { ok: false, error: 'UNSUPPORTED_MEDIA_TYPE' };
  }

  if (file.byteLength > policy.maxPayloadBytes) {
    return { ok: false, error: 'PAYLOAD_TOO_LARGE' };
  }

  const filenameRaw = raw.filename === undefined ? policy.defaultFilename : raw.filename;
  if (typeof filenameRaw !== 'string' || !SAFE_FILENAME_RE.test(filenameRaw.trim())) {
    return { ok: false, error: 'INVALID_INPUT' };
  }
  const filename = filenameRaw.trim();

  const preferredRaw = raw.preferredOutput === undefined ? policy.defaultOutputFormat : raw.preferredOutput;
  if (typeof preferredRaw !== 'string') return { ok: false, error: 'INVALID_INPUT' };
  const preferredOutput = preferredRaw.trim().toLowerCase() as OcrOutputFormat;
  if (!policy.allowedOutputFormats.includes(preferredOutput)) {
    return { ok: false, error: 'INVALID_INPUT' };
  }

  let languageHint: string | undefined;
  if (raw.languageHint !== undefined) {
    if (typeof raw.languageHint !== 'string' || !raw.languageHint.trim()) {
      return { ok: false, error: 'INVALID_INPUT' };
    }
    languageHint = raw.languageHint.trim();
  }

  let requirements: OcrRequirements | undefined;
  if (raw.requirements !== undefined) {
    if (!isRecord(raw.requirements)) return { ok: false, error: 'INVALID_INPUT' };
    requirements = raw.requirements as OcrRequirements;
  }

  return {
    ok: true,
    request: {
      file,
      filename,
      mimeType,
      preferredOutput,
      ...(languageHint ? { languageHint } : {}),
      ...(requirements ? { requirements } : {}),
    },
  };
}

interface ExecutionOutcome {
  readonly result: OcrResult;
  readonly attempts: number;
}

async function runViaRegistry(
  registry: OcrRegistry,
  input: OcrInput,
  requirements: OcrRequirements | undefined,
): Promise<ExecutionOutcome> {
  const defaultReqs: OcrRequirements = {
    ...(input.mimeType ? { inputs: [input.mimeType] } : {}),
    outputs: [input.preferredOutput ?? 'markdown'],
  };
  const picked = await registry.pick(requirements ?? defaultReqs);
  if (!picked || picked.ranking.length === 0) {
    return {
      attempts: 0,
      result: {
        ok: false,
        provider: 'none',
        stage: 'unavailable',
        message: 'no available OCR provider matched the requested requirements',
      },
    };
  }

  let lastFailure: OcrResult | undefined;
  let attempts = 0;
  for (const entry of picked.ranking) {
    attempts += 1;
    try {
      const outcome = await entry.provider.run(input);
      if (outcome.ok) {
        return { result: outcome, attempts };
      }
      lastFailure = outcome;
    } catch (err) {
      lastFailure = {
        ok: false,
        provider: entry.provider.name,
        stage: 'network',
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }

  return {
    attempts,
    result: lastFailure ?? {
      ok: false,
      provider: 'none',
      stage: 'unavailable',
      message: 'all ranked OCR providers failed',
    },
  };
}

function mapFailureCode(result: Extract<OcrResult, { ok: false }>): string {
  if (result.stage === 'unavailable') return 'OCR_NO_AVAILABLE_PROVIDER';
  if (result.stage === 'auth') return 'OCR_AUTH_FAILED';
  if (result.stage === 'unsupported') return 'UNSUPPORTED_MEDIA_TYPE';
  return 'OCR_FAILED';
}

/** Graph capability provider for `ocr.extract@1` (GAP row 6). Fails closed on invalid input, policy violation, or provider exhaustion. */
export function createOcrCapabilityProvider(options: OcrCapabilityOptions = {}): GraphCapabilityProvider {
  const policy = options.policy ?? loadOcrCapabilityPolicy(options.policyPath);

  return async (context) => {
    const rawInput = context.nodeInput !== undefined ? context.nodeInput : context.input;
    const parsed = parseOcrCapabilityInput(rawInput, policy);
    if (!parsed.ok) {
      return { ok: false, outcome: 'failed', error: parsed.error };
    }

    const { request } = parsed;
    const ocrInput: OcrInput = {
      file: request.file,
      filename: request.filename,
      mimeType: request.mimeType,
      preferredOutput: request.preferredOutput,
      ...(request.languageHint ? { languageHint: request.languageHint } : {}),
    };

    try {
      let execution: ExecutionOutcome;
      if (options.execute) {
        const result = await options.execute(ocrInput, request.requirements, context);
        execution = { result, attempts: 1 };
      } else {
        const registry = options.registry ?? getDefaultOcrRegistry();
        execution = await runViaRegistry(registry, ocrInput, request.requirements);
      }

      if (!execution.result.ok) {
        return {
          ok: false,
          outcome: 'failed',
          error: mapFailureCode(execution.result),
          evidence: {
            provider: execution.result.provider,
            stage: execution.result.stage,
            attempts: execution.attempts,
          },
        };
      }

      const sha256 = createHash('sha256').update(request.file).digest('hex');
      const output = {
        text: execution.result.text,
        markdown: execution.result.markdown,
        html: execution.result.html,
        provider: execution.result.provider,
        mimeType: request.mimeType,
        bytes: request.file.byteLength,
        sha256,
      };
      return {
        ok: true,
        outcome: 'done',
        result: output,
        evidence: {
          source: execution.result.provider,
          provider: execution.result.provider,
          mimeType: request.mimeType,
          bytes: request.file.byteLength,
          sha256,
          textLength: execution.result.text.length,
          markdownLength: execution.result.markdown.length,
          attempts: execution.attempts,
        },
      };
    } catch {
      return { ok: false, outcome: 'failed', error: 'OCR_FAILED' };
    }
  };
}

export function createOcrCapabilityProviders(
  options: OcrCapabilityOptions = {},
): LegacyGraphCapabilityProviders {
  return { ocr: createOcrCapabilityProvider(options) };
}

export const ocrCapabilityProviders = createOcrCapabilityProviders();

export function registerOcrCapability(
  registry: GraphCapabilityRegistry,
  options: OcrCapabilityOptions = {},
): GraphCapabilityRegistry {
  const policy = options.policy ?? loadOcrCapabilityPolicy(options.policyPath);
  const withContract = registerGraphCapabilityContract(registry, {
    ...OCR_EXTRACT_CONTRACT,
    id: policy.contractId,
  });
  return registerGraphCapabilityProviderDeclaration(withContract, {
    id: policy.providerId,
    provides: [policy.contractId],
    tier: policy.tier,
    ...(options.available ? { available: options.available } : {}),
    guarantees: { sourceAttribution: true },
    preserveFailureCodes: PRESERVED_FAILURE_CODES,
    invoke: createOcrCapabilityProvider({ ...options, policy }),
  });
}

export function createOcrCapabilityRegistry(
  options: OcrCapabilityOptions = {},
): GraphCapabilityRegistry {
  return registerOcrCapability(emptyGraphCapabilityRegistry(), options);
}
