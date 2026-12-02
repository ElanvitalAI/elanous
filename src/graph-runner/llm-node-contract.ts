import Ajv2020 from 'ajv/dist/2020.js';
import {
  createBoundedLlmToolRuntime,
  validateAllowedToolList,
  type LlmToolCall,
  type LlmToolExecutor,
  type LlmToolTraceEntry,
} from './llm-node-tool.js';

export type LlmNodeKind = 'structured' | 'classify' | 'decide' | 'agent' | 'extract' | 'summarize';
export type LlmMemoryScope = 'instance' | 'template' | 'global';

export interface LlmNodeContractSpec {
  readonly kind: LlmNodeKind;
  readonly prompt: string;
  readonly roleLlm: string;
  readonly domainPacks: readonly string[];
  readonly memoryScopes: readonly LlmMemoryScope[];
  readonly maxRetries: number;
  readonly outputSchema?: Readonly<Record<string, unknown>>;
  readonly choices?: readonly string[];
  readonly allowedTools?: readonly string[];
  readonly maxToolCalls?: number;
  readonly maxSummaryChars?: number;
}

export interface LlmContractInvokeRequest {
  readonly attempt: number;
  readonly kind: LlmNodeKind;
  readonly roleLlm: string;
  readonly prompt: string;
  readonly domainPacks: readonly string[];
  readonly memoryScopes: readonly LlmMemoryScope[];
  readonly previousErrors: readonly string[];
  readonly toolResults?: readonly { readonly tool: string; readonly output: unknown }[];
}

export interface LlmContractInvokeResponse {
  readonly text?: string;
  readonly json?: unknown;
  readonly toolCalls?: readonly LlmToolCall[];
}

export type LlmNodeExecutionResult =
  | {
      readonly ok: true;
      readonly outcome: string;
      readonly data: unknown;
      readonly attempts: number;
      readonly toolTrace?: readonly LlmToolTraceEntry[];
    }
  | {
      readonly ok: false;
      readonly outcome: 'fail';
      readonly reason:
        | 'schema-validation-exhausted'
        | 'invalid-choice-exhausted'
        | 'summary-validation-exhausted'
        | 'tool-not-allowed'
        | 'tool-budget-exceeded'
        | 'tool-execution-failed'
        | 'llm-invocation-error';
      readonly attempts: number;
      readonly errors: readonly string[];
      readonly toolTrace?: readonly LlmToolTraceEntry[];
    };

const VALID_KINDS: readonly LlmNodeKind[] = ['structured', 'classify', 'decide', 'agent', 'extract', 'summarize'];
const VALID_MEMORY_SCOPES: readonly LlmMemoryScope[] = ['instance', 'template', 'global'];
const PACK_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const ROLE_LLM_PATTERN = /^[a-z][a-z0-9._-]{0,63}$/;
const CHOICE_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const PLACEHOLDER_PATTERN = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;

const ajv = new Ajv2020({ allErrors: true, strict: false });

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Validate a declarative graph.yaml LLM node contract before execution. */
export function validateLlmNodeContract(
  raw: unknown,
): { readonly ok: true; readonly spec: LlmNodeContractSpec } | { readonly ok: false; readonly errors: readonly string[] } {
  const errors: string[] = [];
  if (!isPlainObject(raw)) {
    return { ok: false, errors: ['llm node contract must be an object'] };
  }
  const kind = raw.kind as LlmNodeKind;
  if (!VALID_KINDS.includes(kind)) {
    errors.push(`unsupported llm node kind: ${String(raw.kind)}`);
  }
  const prompt = typeof raw.prompt === 'string' ? raw.prompt.trim() : '';
  if (!prompt) errors.push('prompt template must be a non-empty string');

  const roleLlm = typeof raw.roleLlm === 'string' ? raw.roleLlm.trim() : '';
  if (!ROLE_LLM_PATTERN.test(roleLlm)) {
    errors.push(`invalid roleLlm declaration: ${String(raw.roleLlm)}`);
  }

  const domainPacks: string[] = [];
  if (raw.domainPacks !== undefined) {
    if (!Array.isArray(raw.domainPacks)) {
      errors.push('domainPacks must be a list of pack ids');
    } else {
      const seen = new Set<string>();
      for (const item of raw.domainPacks) {
        if (typeof item !== 'string' || !PACK_ID_PATTERN.test(item)) {
          errors.push(`invalid domainPack id: ${String(item)}`);
        } else if (seen.has(item)) {
          errors.push(`duplicate domainPack id: ${item}`);
        } else {
          seen.add(item);
          domainPacks.push(item);
        }
      }
    }
  }

  const memoryScopes: LlmMemoryScope[] = [];
  if (raw.memoryScopes !== undefined) {
    if (!Array.isArray(raw.memoryScopes)) {
      errors.push('memoryScopes must be a list of declared scopes');
    } else {
      const seen = new Set<string>();
      for (const scope of raw.memoryScopes) {
        if (!VALID_MEMORY_SCOPES.includes(scope as LlmMemoryScope)) {
          errors.push(`invalid memoryScope: ${String(scope)}`);
        } else if (seen.has(scope)) {
          errors.push(`duplicate memoryScope: ${scope}`);
        } else {
          seen.add(scope);
          memoryScopes.push(scope as LlmMemoryScope);
        }
      }
    }
  }

  const retryCeiling = 5;
  const defaultRetries = 1;
  const maxRetries = raw.maxRetries === undefined ? defaultRetries : raw.maxRetries;
  if (typeof maxRetries !== 'number' || !Number.isSafeInteger(maxRetries) || maxRetries < 0 || maxRetries > retryCeiling) {
    errors.push('maxRetries must be a safe integer between 0 and 5');
  }

  let outputSchema: Readonly<Record<string, unknown>> | undefined;
  if (kind === 'structured' || kind === 'extract') {
    if (!isPlainObject(raw.outputSchema)) {
      errors.push(`${kind} node requires an outputSchema object`);
    } else {
      try {
        ajv.compile(raw.outputSchema);
        outputSchema = raw.outputSchema;
      } catch (error) {
        errors.push(`invalid outputSchema: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  let choices: string[] | undefined;
  if (kind === 'classify' || kind === 'decide') {
    if (!Array.isArray(raw.choices) || raw.choices.length < 2) {
      errors.push(`${kind} node requires at least two declared choices`);
    } else {
      const seen = new Set<string>();
      choices = [];
      for (const item of raw.choices) {
        if (typeof item !== 'string' || !CHOICE_PATTERN.test(item)) {
          errors.push(`invalid choice value: ${String(item)}`);
        } else if (item === 'fail') {
          errors.push('choice cannot be reserved outcome "fail"');
        } else if (seen.has(item)) {
          errors.push(`duplicate choice value: ${item}`);
        } else {
          seen.add(item);
          choices.push(item);
        }
      }
    }
  }

  let allowedTools: string[] | undefined;
  let maxToolCalls: number | undefined;
  if (kind === 'agent') {
    const toolCheck = validateAllowedToolList(raw.allowedTools);
    if (!toolCheck.ok) errors.push(toolCheck.error);
    else allowedTools = toolCheck.tools;

    const toolCapCeiling = 20;
    const rawCap = raw.maxToolCalls;
    if (typeof rawCap !== 'number' || !Number.isSafeInteger(rawCap) || rawCap < 1 || rawCap > toolCapCeiling) {
      errors.push('agent node requires maxToolCalls between 1 and 20');
    } else {
      maxToolCalls = rawCap;
    }
  }

  let maxSummaryChars: number | undefined;
  if (raw.maxSummaryChars !== undefined) {
    if (typeof raw.maxSummaryChars !== 'number' || !Number.isSafeInteger(raw.maxSummaryChars) || raw.maxSummaryChars < 1) {
      errors.push('maxSummaryChars must be a positive safe integer');
    } else {
      maxSummaryChars = raw.maxSummaryChars;
    }
  }

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    spec: {
      kind,
      prompt,
      roleLlm,
      domainPacks,
      memoryScopes,
      maxRetries: maxRetries as number,
      ...(outputSchema ? { outputSchema } : {}),
      ...(choices ? { choices } : {}),
      ...(allowedTools ? { allowedTools } : {}),
      ...(maxToolCalls !== undefined ? { maxToolCalls } : {}),
      ...(maxSummaryChars !== undefined ? { maxSummaryChars } : {}),
    },
  };
}

/** Deterministically substitute `{{variable}}` placeholders; missing variables fail closed. */
export function renderPromptTemplate(
  template: string,
  variables: Readonly<Record<string, unknown>> = {},
): string {
  return template.replace(PLACEHOLDER_PATTERN, (_match, key: string) => {
    if (!Object.prototype.hasOwnProperty.call(variables, key) || variables[key] === undefined) {
      throw new Error(`missing prompt template variable: ${key}`);
    }
    const value = variables[key];
    return typeof value === 'string' ? value : JSON.stringify(value);
  });
}

function parseResponsePayload(response: LlmContractInvokeResponse): { ok: true; value: unknown } | { ok: false; error: string } {
  if (response.json !== undefined) return { ok: true, value: response.json };
  if (typeof response.text === 'string') {
    try {
      return { ok: true, value: JSON.parse(response.text) };
    } catch {
      return { ok: false, error: 'response is not valid JSON' };
    }
  }
  return { ok: false, error: 'empty LLM response' };
}

/** Execute a validated declarative LLM node contract with strict validation, finite retries, and fail-edge closure. */
export async function executeLlmNodeContract(input: {
  readonly spec: LlmNodeContractSpec;
  readonly variables?: Readonly<Record<string, unknown>>;
  readonly invokeLlm: (request: LlmContractInvokeRequest) => Promise<LlmContractInvokeResponse>;
  readonly toolExecutor?: LlmToolExecutor;
}): Promise<LlmNodeExecutionResult> {
  const { spec } = input;
  let renderedPrompt: string;
  try {
    renderedPrompt = renderPromptTemplate(spec.prompt, input.variables);
  } catch (error) {
    return {
      ok: false,
      outcome: 'fail',
      reason: 'llm-invocation-error',
      attempts: 0,
      errors: [error instanceof Error ? error.message : String(error)],
    };
  }

  if (spec.kind === 'agent') {
    if (!input.toolExecutor || !spec.allowedTools || spec.maxToolCalls === undefined) {
      return {
        ok: false,
        outcome: 'fail',
        reason: 'tool-execution-failed',
        attempts: 0,
        errors: ['agent node requires toolExecutor, allowedTools, and maxToolCalls'],
      };
    }
    const runtime = createBoundedLlmToolRuntime({
      allowedTools: spec.allowedTools,
      maxToolCalls: spec.maxToolCalls,
      execute: input.toolExecutor,
    });
    const toolResults: Array<{ tool: string; output: unknown }> = [];
    const maxTurns = spec.maxToolCalls + 1;
    for (let attempt = 1; attempt <= maxTurns; attempt += 1) {
      let response: LlmContractInvokeResponse;
      try {
        response = await input.invokeLlm({
          attempt,
          kind: spec.kind,
          roleLlm: spec.roleLlm,
          prompt: renderedPrompt,
          domainPacks: spec.domainPacks,
          memoryScopes: spec.memoryScopes,
          previousErrors: [],
          toolResults: [...toolResults],
        });
      } catch (error) {
        return {
          ok: false,
          outcome: 'fail',
          reason: 'llm-invocation-error',
          attempts: attempt,
          errors: [error instanceof Error ? error.message : String(error)],
          toolTrace: runtime.trace(),
        };
      }
      if (!response.toolCalls || response.toolCalls.length === 0) {
        return {
          ok: true,
          outcome: 'ok',
          data: response.json ?? response.text ?? null,
          attempts: attempt,
          toolTrace: runtime.trace(),
        };
      }
      for (const call of response.toolCalls) {
        const result = await runtime.invoke(call);
        if (!result.ok) {
          return {
            ok: false,
            outcome: 'fail',
            reason: result.code,
            attempts: attempt,
            errors: [result.error],
            toolTrace: runtime.trace(),
          };
        }
        toolResults.push({ tool: call.tool, output: result.output });
      }
    }
    return {
      ok: false,
      outcome: 'fail',
      reason: 'tool-budget-exceeded',
      attempts: maxTurns,
      errors: [`agent did not finish within ${spec.maxToolCalls} tool calls`],
      toolTrace: runtime.trace(),
    };
  }

  const validator =
    spec.kind === 'structured' || spec.kind === 'extract'
      ? ajv.compile(spec.outputSchema!)
      : null;

  const totalAttempts = spec.maxRetries + 1;
  let lastErrors: string[] = [];

  for (let attempt = 1; attempt <= totalAttempts; attempt += 1) {
    let response: LlmContractInvokeResponse;
    try {
      response = await input.invokeLlm({
        attempt,
        kind: spec.kind,
        roleLlm: spec.roleLlm,
        prompt: renderedPrompt,
        domainPacks: spec.domainPacks,
        memoryScopes: spec.memoryScopes,
        previousErrors: lastErrors,
      });
    } catch (error) {
      return {
        ok: false,
        outcome: 'fail',
        reason: 'llm-invocation-error',
        attempts: attempt,
        errors: [error instanceof Error ? error.message : String(error)],
      };
    }

    if (spec.kind === 'structured' || spec.kind === 'extract') {
      const parsed = parseResponsePayload(response);
      if (!parsed.ok) {
        lastErrors = [parsed.error];
        continue;
      }
      if (validator!(parsed.value)) {
        return { ok: true, outcome: 'ok', data: parsed.value, attempts: attempt };
      }
      lastErrors = (validator!.errors ?? []).map(
        (err) => `${err.instancePath || '/'} ${err.message ?? 'schema mismatch'}`,
      );
      continue;
    }

    if (spec.kind === 'classify' || spec.kind === 'decide') {
      const choices = spec.choices ?? [];
      let chosen: string | undefined;
      let rationale: string | undefined;
      if (response.json !== undefined && isPlainObject(response.json) && typeof response.json.choice === 'string') {
        chosen = response.json.choice.trim();
        if (typeof response.json.rationale === 'string') rationale = response.json.rationale.trim();
      } else if (typeof response.text === 'string') {
        const trimmed = response.text.trim();
        if (trimmed.startsWith('{')) {
          const parsed = parseResponsePayload(response);
          if (parsed.ok && isPlainObject(parsed.value) && typeof parsed.value.choice === 'string') {
            chosen = parsed.value.choice.trim();
            if (typeof parsed.value.rationale === 'string') rationale = parsed.value.rationale.trim();
          }
        } else {
          chosen = trimmed;
        }
      }
      if (chosen && choices.includes(chosen)) {
        return {
          ok: true,
          outcome: chosen,
          data: { choice: chosen, ...(rationale ? { rationale } : {}) },
          attempts: attempt,
        };
      }
      lastErrors = [`undeclared choice: ${String(chosen ?? '')} (expected one of ${choices.join(', ')})`];
      continue;
    }

    if (spec.kind === 'summarize') {
      let summary = '';
      let keyPoints: string[] | undefined;
      if (response.json !== undefined && isPlainObject(response.json) && typeof response.json.summary === 'string') {
        summary = response.json.summary.trim();
        if (Array.isArray(response.json.keyPoints) && response.json.keyPoints.every((p) => typeof p === 'string')) {
          keyPoints = response.json.keyPoints.map((p) => p.trim()).filter(Boolean);
        }
      } else if (typeof response.text === 'string') {
        summary = response.text.trim();
      }
      if (!summary) {
        lastErrors = ['summary must be a non-empty string'];
        continue;
      }
      if (spec.maxSummaryChars !== undefined && summary.length > spec.maxSummaryChars) {
        lastErrors = [`summary length ${summary.length} exceeds maxSummaryChars ${spec.maxSummaryChars}`];
        continue;
      }
      return {
        ok: true,
        outcome: 'ok',
        data: { summary, ...(keyPoints ? { keyPoints } : {}) },
        attempts: attempt,
      };
    }
  }

  const failureReason =
    spec.kind === 'structured' || spec.kind === 'extract'
      ? 'schema-validation-exhausted'
      : spec.kind === 'classify' || spec.kind === 'decide'
        ? 'invalid-choice-exhausted'
        : 'summary-validation-exhausted';

  return {
    ok: false,
    outcome: 'fail',
    reason: failureReason,
    attempts: totalAttempts,
    errors: lastErrors,
  };
}
