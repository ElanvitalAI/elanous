// CODEX-TOOLS-STRICT-ARG-VALIDATE (0.4.12 P1 · JUD #115897 FU):
// Keeps Codex Responses function tools `strict: true` by making optional properties nullable
// (falling back to `strict: false` per-tool only for free-form objects), enforces fail-closed
// dispatcher-side argument validation against the tool's JSON Schema (blocking injected extra keys,
// type mismatches, missing required fields, and prototype pollution), and audits tool coverage.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

export interface CodexStrictValidatePolicy {
  readonly schema: number;
  readonly policyId: string;
  readonly cellId: string;
  readonly preferStrictTrueWithNullableOptionals: boolean;
  readonly fallbackStrictFalseForFreeformObjects: boolean;
  readonly forbidUnknownProperties: boolean;
  readonly forbidPrototypePollutionKeys: boolean;
  readonly stripNullForOptionalFieldsOnDispatch: boolean;
  readonly maxNestingDepth: number;
}

const DEFAULT_POLICY_PATH = resolve(
  import.meta.dir,
  '../../graphs/policies/codex-tools-strict-arg-validate.yaml',
);

export function loadCodexStrictValidatePolicy(
  policyPath = DEFAULT_POLICY_PATH,
): CodexStrictValidatePolicy {
  const raw = parseYaml(readFileSync(policyPath, 'utf8')) as Partial<CodexStrictValidatePolicy> | null;
  if (!raw || typeof raw !== 'object') {
    throw new Error(`codex-tools-strict-arg-validate policy invalid at ${policyPath}`);
  }
  if (
    typeof raw.maxNestingDepth !== 'number' ||
    !Number.isFinite(raw.maxNestingDepth) ||
    raw.maxNestingDepth < 1
  ) {
    throw new Error(`codex-tools-strict-arg-validate maxNestingDepth invalid at ${policyPath}`);
  }
  return {
    schema: typeof raw.schema === 'number' ? raw.schema : 1,
    policyId:
      typeof raw.policyId === 'string' ? raw.policyId : 'codex-tools-strict-arg-validate',
    cellId: typeof raw.cellId === 'string' ? raw.cellId : 'CODEX-TOOLS-STRICT-ARG-VALIDATE',
    preferStrictTrueWithNullableOptionals: raw.preferStrictTrueWithNullableOptionals !== false,
    fallbackStrictFalseForFreeformObjects: raw.fallbackStrictFalseForFreeformObjects !== false,
    forbidUnknownProperties: raw.forbidUnknownProperties !== false,
    forbidPrototypePollutionKeys: raw.forbidPrototypePollutionKeys !== false,
    stripNullForOptionalFieldsOnDispatch: raw.stripNullForOptionalFieldsOnDispatch !== false,
    maxNestingDepth: Math.floor(raw.maxNestingDepth),
  };
}

export interface ToolSchemaSpec {
  readonly name: string;
  readonly description: string;
  readonly parameters?: Record<string, unknown>;
}

export interface StrictCodexToolDefinition {
  readonly type: 'function';
  readonly name: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
  readonly strict: boolean;
  readonly strictFallbackReason?: string;
}

export type ToolArgErrorCode =
  | 'invalid_root'
  | 'prototype_pollution_key'
  | 'max_depth_exceeded'
  | 'missing_required'
  | 'unknown_property'
  | 'type_mismatch'
  | 'enum_mismatch'
  | 'constraint_violation';

export interface ToolArgValidationError {
  readonly path: string;
  readonly code: ToolArgErrorCode;
  readonly message: string;
}

export interface ToolArgValidationResult {
  readonly ok: boolean;
  readonly normalizedArgs?: Record<string, unknown>;
  readonly errors: readonly ToolArgValidationError[];
}

export interface ToolValidationCoverageReport {
  readonly totalTools: number;
  readonly strictTrueTools: readonly string[];
  readonly strictFalseWithDispatcherGuard: readonly string[];
  readonly missingSchemaTools: readonly string[];
  readonly allToolsGuarded: boolean;
}

const POISON_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function makeSchemaNullable(schema: unknown): unknown {
  if (!isPlainRecord(schema)) return schema;
  const copy: Record<string, unknown> = { ...schema };

  if (Array.isArray(copy.enum)) {
    const vals = copy.enum as unknown[];
    if (!vals.includes(null)) copy.enum = [...vals, null];
  }

  if (typeof copy.type === 'string') {
    if (copy.type !== 'null') {
      copy.type = [copy.type, 'null'];
    }
    return copy;
  }

  if (Array.isArray(copy.type)) {
    const types = copy.type as unknown[];
    if (!types.includes('null')) {
      copy.type = [...types, 'null'];
    }
    return copy;
  }

  if (Array.isArray(copy.anyOf)) {
    const branches = copy.anyOf as unknown[];
    const hasNull = branches.some((b) => isPlainRecord(b) && b.type === 'null');
    if (!hasNull) copy.anyOf = [...branches, { type: 'null' }];
    return copy;
  }

  return { anyOf: [copy, { type: 'null' }] };
}

interface StrictifyOutcome {
  readonly schema: Record<string, unknown>;
  readonly strictCompatible: boolean;
  readonly fallbackReason?: string;
}

function strictifyNode(node: unknown): {
  readonly value: unknown;
  readonly strictCompatible: boolean;
  readonly fallbackReason?: string;
} {
  if (!isPlainRecord(node)) {
    return { value: node, strictCompatible: true };
  }
  const out: Record<string, unknown> = { ...node };
  let strictCompatible = true;
  let fallbackReason: string | undefined;

  const isObjectSchema = out.type === 'object' || isPlainRecord(out.properties);
  if (isObjectSchema) {
    const props = isPlainRecord(out.properties) ? out.properties : undefined;
    const propKeys = props ? Object.keys(props) : [];
    if (!props || propKeys.length === 0 || out.additionalProperties === true) {
      strictCompatible = false;
      fallbackReason = 'freeform_object_schema';
    } else {
      const origReq = new Set(
        Array.isArray(out.required)
          ? (out.required as unknown[]).filter((x): x is string => typeof x === 'string')
          : [],
      );
      const nextProps: Record<string, unknown> = {};
      for (const [k, propVal] of Object.entries(props)) {
        const sub = strictifyNode(propVal);
        if (!sub.strictCompatible) {
          strictCompatible = false;
          fallbackReason ??= sub.fallbackReason;
        }
        nextProps[k] = origReq.has(k) ? sub.value : makeSchemaNullable(sub.value);
      }
      out.properties = nextProps;
      out.required = propKeys;
      out.additionalProperties = false;
    }
  }

  if (out.items !== undefined) {
    const sub = strictifyNode(out.items);
    out.items = sub.value;
    if (!sub.strictCompatible) {
      strictCompatible = false;
      fallbackReason ??= sub.fallbackReason;
    }
  }

  for (const key of ['anyOf', 'oneOf', 'allOf'] as const) {
    if (Array.isArray(out[key])) {
      const mapped: unknown[] = [];
      for (const item of out[key] as unknown[]) {
        const sub = strictifyNode(item);
        mapped.push(sub.value);
        if (!sub.strictCompatible) {
          strictCompatible = false;
          fallbackReason ??= sub.fallbackReason;
        }
      }
      out[key] = mapped;
    }
  }

  return {
    value: out,
    strictCompatible,
    ...(fallbackReason !== undefined ? { fallbackReason } : {}),
  };
}

function strictifyRootParameters(params: Record<string, unknown>): StrictifyOutcome {
  const res = strictifyNode(params);
  return {
    schema: isPlainRecord(res.value) ? res.value : params,
    strictCompatible: res.strictCompatible,
    ...(res.fallbackReason !== undefined ? { fallbackReason: res.fallbackReason } : {}),
  };
}

/**
 * Translate a tool specification to Codex Responses wire format with `strict: true`
 * whenever optional fields can be represented as nullable; falls back to `strict: false`
 * per-tool only for free-form object schemas.
 */
export function toStrictCodexToolSpec(
  tool: ToolSchemaSpec,
  policy: CodexStrictValidatePolicy = loadCodexStrictValidatePolicy(),
): StrictCodexToolDefinition {
  const baseParams: Record<string, unknown> = isPlainRecord(tool.parameters)
    ? tool.parameters
    : { type: 'object', properties: {} };

  if (!policy.preferStrictTrueWithNullableOptionals) {
    return {
      type: 'function',
      name: tool.name,
      description: tool.description,
      parameters: baseParams,
      strict: false,
      strictFallbackReason: 'policy_disabled',
    };
  }

  const res = strictifyRootParameters(baseParams);
  if (res.strictCompatible) {
    return {
      type: 'function',
      name: tool.name,
      description: tool.description,
      parameters: res.schema,
      strict: true,
    };
  }

  if (policy.fallbackStrictFalseForFreeformObjects) {
    return {
      type: 'function',
      name: tool.name,
      description: tool.description,
      parameters: baseParams,
      strict: false,
      ...(res.fallbackReason !== undefined ? { strictFallbackReason: res.fallbackReason } : {}),
    };
  }

  throw new Error(
    `tool '${tool.name}' cannot be represented in strict mode: ${res.fallbackReason ?? 'incompatible_schema'}`,
  );
}

export function toStrictCodexTools(
  tools: readonly ToolSchemaSpec[],
  policy: CodexStrictValidatePolicy = loadCodexStrictValidatePolicy(),
): readonly StrictCodexToolDefinition[] {
  return tools.map((t) => toStrictCodexToolSpec(t, policy));
}

function matchesPrimitiveType(value: unknown, expectedType: string): boolean {
  if (expectedType === 'null') return value === null;
  if (expectedType === 'string') return typeof value === 'string';
  if (expectedType === 'boolean') return typeof value === 'boolean';
  if (expectedType === 'number') return typeof value === 'number' && Number.isFinite(value);
  if (expectedType === 'integer') return typeof value === 'number' && Number.isInteger(value);
  if (expectedType === 'array') return Array.isArray(value);
  if (expectedType === 'object') return isPlainRecord(value);
  return true;
}

function validateValueAgainstSchema(
  value: unknown,
  schema: unknown,
  path: string,
  depth: number,
  policy: CodexStrictValidatePolicy,
  errors: ToolArgValidationError[],
): unknown {
  if (depth > policy.maxNestingDepth) {
    errors.push({
      path,
      code: 'max_depth_exceeded',
      message: `argument nesting depth exceeded policy limit ${policy.maxNestingDepth}`,
    });
    return value;
  }

  if (!isPlainRecord(schema)) return value;

  if (Array.isArray(schema.anyOf)) {
    const branches = schema.anyOf as unknown[];
    for (const branch of branches) {
      const branchErrors: ToolArgValidationError[] = [];
      const normalized = validateValueAgainstSchema(
        value,
        branch,
        path,
        depth + 1,
        policy,
        branchErrors,
      );
      if (branchErrors.length === 0) return normalized;
    }
    errors.push({
      path,
      code: 'type_mismatch',
      message: `value at '${path}' does not match any allowed schema branch`,
    });
    return value;
  }

  if (schema.type !== undefined) {
    const allowedTypes = Array.isArray(schema.type)
      ? (schema.type as string[])
      : typeof schema.type === 'string'
        ? [schema.type]
        : [];
    if (allowedTypes.length > 0 && !allowedTypes.some((t) => matchesPrimitiveType(value, t))) {
      errors.push({
        path,
        code: 'type_mismatch',
        message: `expected ${allowedTypes.join('|')} at '${path}'`,
      });
      return value;
    }
  }

  if (Array.isArray(schema.enum)) {
    if (!(schema.enum as unknown[]).includes(value)) {
      errors.push({
        path,
        code: 'enum_mismatch',
        message: `value at '${path}' is not in allowed enum`,
      });
      return value;
    }
  }

  if (typeof value === 'string') {
    if (typeof schema.minLength === 'number' && value.length < schema.minLength) {
      errors.push({
        path,
        code: 'constraint_violation',
        message: `string length at '${path}' below minLength ${schema.minLength}`,
      });
    }
    if (typeof schema.maxLength === 'number' && value.length > schema.maxLength) {
      errors.push({
        path,
        code: 'constraint_violation',
        message: `string length at '${path}' exceeds maxLength ${schema.maxLength}`,
      });
    }
    return value;
  }

  if (typeof value === 'number') {
    if (typeof schema.minimum === 'number' && value < schema.minimum) {
      errors.push({
        path,
        code: 'constraint_violation',
        message: `number at '${path}' below minimum ${schema.minimum}`,
      });
    }
    if (typeof schema.maximum === 'number' && value > schema.maximum) {
      errors.push({
        path,
        code: 'constraint_violation',
        message: `number at '${path}' exceeds maximum ${schema.maximum}`,
      });
    }
    return value;
  }

  if (Array.isArray(value)) {
    if (schema.items !== undefined) {
      return value.map((item, i) =>
        validateValueAgainstSchema(item, schema.items, `${path}[${i}]`, depth + 1, policy, errors),
      );
    }
    return value;
  }

  if (isPlainRecord(value)) {
    const props = isPlainRecord(schema.properties) ? schema.properties : undefined;
    const reqList = Array.isArray(schema.required)
      ? (schema.required as unknown[]).filter((x): x is string => typeof x === 'string')
      : [];
    const reqSet = new Set(reqList);

    const hasDefinedProps = props !== undefined && Object.keys(props).length > 0;
    const forbidExtras =
      schema.additionalProperties === false ||
      (policy.forbidUnknownProperties && hasDefinedProps && schema.additionalProperties !== true);

    const normalizedObj: Record<string, unknown> = {};
    for (const key of Object.keys(value)) {
      if (policy.forbidPrototypePollutionKeys && POISON_KEYS.has(key)) {
        errors.push({
          path: path ? `${path}.${key}` : key,
          code: 'prototype_pollution_key',
          message: `forbidden key '${key}' rejected`,
        });
        continue;
      }
      const fieldVal = value[key];
      const fieldPath = path ? `${path}.${key}` : key;
      if (props && Object.prototype.hasOwnProperty.call(props, key)) {
        // When Codex strict:true sends `null` for a nullable-optional field, strip to omitted.
        if (fieldVal === null && !reqSet.has(key) && policy.stripNullForOptionalFieldsOnDispatch) {
          continue;
        }
        normalizedObj[key] = validateValueAgainstSchema(
          fieldVal,
          props[key],
          fieldPath,
          depth + 1,
          policy,
          errors,
        );
      } else if (forbidExtras) {
        errors.push({
          path: fieldPath,
          code: 'unknown_property',
          message: `unexpected property '${key}' rejected by strict tool argument validator`,
        });
      } else {
        normalizedObj[key] = fieldVal;
      }
    }

    for (const reqKey of reqList) {
      if (
        !Object.prototype.hasOwnProperty.call(normalizedObj, reqKey) ||
        normalizedObj[reqKey] === undefined
      ) {
        errors.push({
          path: path ? `${path}.${reqKey}` : reqKey,
          code: 'missing_required',
          message: `required property '${reqKey}' is missing`,
        });
      }
    }

    return normalizedObj;
  }

  return value;
}

/**
 * Dispatcher-side fail-closed argument validator & nullable-optional normalizer.
 */
export function validateAndNormalizeToolArgs(
  tool: ToolSchemaSpec,
  rawArgs: unknown,
  policy: CodexStrictValidatePolicy = loadCodexStrictValidatePolicy(),
): ToolArgValidationResult {
  const errors: ToolArgValidationError[] = [];
  if (!isPlainRecord(rawArgs)) {
    return {
      ok: false,
      errors: [
        {
          path: '$',
          code: 'invalid_root',
          message: `tool '${tool.name}' arguments must be a plain JSON object`,
        },
      ],
    };
  }
  const schema: Record<string, unknown> = isPlainRecord(tool.parameters)
    ? tool.parameters
    : { type: 'object', properties: {} };

  const normalized = validateValueAgainstSchema(rawArgs, schema, '$', 0, policy, errors);
  if (errors.length > 0) {
    return { ok: false, errors };
  }
  return {
    ok: true,
    normalizedArgs: isPlainRecord(normalized) ? normalized : {},
    errors: [],
  };
}

/**
 * Audit a collection of tools for strict-mode eligibility and schema coverage.
 */
export function auditToolValidationCoverage(
  tools: readonly ToolSchemaSpec[],
  policy: CodexStrictValidatePolicy = loadCodexStrictValidatePolicy(),
): ToolValidationCoverageReport {
  const strictTrueTools: string[] = [];
  const strictFalseWithDispatcherGuard: string[] = [];
  const missingSchemaTools: string[] = [];

  for (const tool of tools) {
    if (!isPlainRecord(tool.parameters)) {
      missingSchemaTools.push(tool.name);
      continue;
    }
    const compiled = toStrictCodexToolSpec(tool, policy);
    if (compiled.strict) {
      strictTrueTools.push(tool.name);
    } else {
      strictFalseWithDispatcherGuard.push(tool.name);
    }
  }

  return {
    totalTools: tools.length,
    strictTrueTools,
    strictFalseWithDispatcherGuard,
    missingSchemaTools,
    allToolsGuarded: missingSchemaTools.length === 0,
  };
}
