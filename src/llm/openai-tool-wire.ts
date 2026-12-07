import { sanitizeToolSchemaForGrok } from '../llm-tool-schema.js';
import type { LLMToolSpec } from './tool-spec.js';
import type { LLMOpts, ToolChoice } from './types.js';

export function canonicalCodexValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalCodexValue);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>)
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([key, child]) => [key, canonicalCodexValue(child)]));
}

/** GPT/codex tool-schema strictness (opencode parity · 2026-07-09). OpenAI models
 *  parse tool args more reliably when object schemas set additionalProperties:false.
 *  ⚠️ Only applied to object schemas that DEFINE `properties` — free-form objects
 *  ({type:'object'} with no properties, e.g. digEvidence) are left untouched so the
 *  model can still pass arbitrary keys. strict mode is NOT enabled (would require
 *  every property in `required`). Recursive · pure · returns a new schema. */
export function strictifyToolSchema(schema: unknown): unknown {
  if (!schema || typeof schema !== 'object') return schema;
  if (Array.isArray(schema)) return schema.map(strictifyToolSchema);
  const s = schema as Record<string, unknown>;
  const out: Record<string, unknown> = { ...s };
  const props = s.properties as Record<string, unknown> | undefined;
  const hasDefinedProps = props && typeof props === 'object' && Object.keys(props).length > 0;
  if (props && typeof props === 'object') {
    const nextProps: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(props)) nextProps[k] = strictifyToolSchema(v);
    out.properties = nextProps;
  }
  // object with NON-EMPTY defined properties → forbid extras (unless caller set it).
  // Empty `properties:{}` and free-form `{type:'object'}` are left open (digEvidence etc.).
  if (hasDefinedProps && (s.type === 'object' || s.type === undefined) && !('additionalProperties' in s)) {
    out.additionalProperties = false;
  }
  if (s.items) out.items = strictifyToolSchema(s.items);
  for (const key of ['anyOf', 'oneOf', 'allOf'] as const) {
    if (Array.isArray(s[key])) out[key] = (s[key] as unknown[]).map(strictifyToolSchema);
  }
  return out;
}

/** LLMOpts.toolChoice → OpenAI Chat Completions `tool_choice`. */
export function toChatToolChoice(tc: ToolChoice | undefined): unknown {
  if (!tc) return undefined;
  if (tc === 'auto' || tc === 'required' || tc === 'none') return tc;
  return { type: 'function', function: { name: tc.name } };
}

/** LLMOpts.toolChoice → OpenAI Responses API (Codex) `tool_choice`. ⚠️ model-family
 *  차이: 현 Codex Responses 백엔드(chatgpt.com)는 'none'|'auto'|'required' 문자열만
 *  받고 특정-도구 객체({type:'function',name})는 400(invalid_type)으로 거부한다(라이브
 *  검증 2026-07-09). 그래서 {name} 특정 강제는 'required'로 다운그레이드한다 — 도구 호출
 *  자체는 보장되고, 어느 도구인지는 프롬프트가 유도한다. Chat API 는 진짜 특정-도구 유지. */
export function toResponsesToolChoice(tc: ToolChoice | undefined): unknown {
  if (!tc) return undefined;
  if (tc === 'auto' || tc === 'required' || tc === 'none') return tc;
  return 'required';
}

/** Translate plugin LLMToolSpec → Codex Responses tools shape. Flat
 *  {type, name, description, parameters} — not wrapped in a
 *  `function` object like chat/completions.
 *
 *  Y2·1 (2026-05-17) — `serverTools.imageGeneration` opt-in appends
 *  the Responses API built-in `image_generation` tool entry alongside
 *  the caller's function tools. When the opt-in value is an object,
 *  its keys (size/quality/background) pass through as native options
 *  on the tool spec. Other server-tool axes (e.g. web_search) follow
 *  the same shape. Mirrors the Gemini `serverTools` pattern from
 *  toGeminiTools (Wave C2). */
export function toCodexResponsesTools(
  tools: LLMToolSpec[] | undefined,
  serverTools?: LLMOpts['serverTools'],
): any[] | undefined {
  const out: any[] = [];
  if (tools && tools.length > 0) {
    for (const t of tools) {
      out.push({
        type: 'function',
        name: t.name,
        description: t.description,
        parameters: strictifyToolSchema(t.parameters),
        // Responses API 의 function `strict` 기본값은 true — 생략하면 백엔드가 optional 필드를 전부 required 로
        // 다룬다(UX #115497 · ScheduleWakeup at·delaySeconds). 우리는 옵션 필드를 그대로 두려 명시한다.
        strict: false,
      });
    }
  }
  if (serverTools?.imageGeneration) {
    const opts = typeof serverTools.imageGeneration === 'object'
      ? serverTools.imageGeneration
      : {};
    out.push({
      type: 'image_generation',
      ...(opts.size ? { size: opts.size } : {}),
      ...(opts.quality ? { quality: opts.quality } : {}),
      ...(opts.background ? { background: opts.background } : {}),
    });
  }
  if (out.length === 0) return undefined;
  // Tool declaration order is semantically irrelevant to Responses, but it
  // changes serialized prompt bytes. Canonicalize nested schema keys and sort
  // declarations so callers with the same tool set produce identical bytes.
  return out.map(canonicalCodexValue).sort((a, b) => {
    const left = a as Record<string, unknown>;
    const right = b as Record<string, unknown>;
    const leftKey = `${left.type ?? ''}:${left.name ?? ''}`;
    const rightKey = `${right.type ?? ''}:${right.name ?? ''}`;
    return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
  });
}

/** ⭐ Tool name UNIQUE 보장 (2026-07-19·비-codex parity). anthropic·grok/xAI 는 중복 tool
 *  name 을 400 거부(anthropic "Tool names must be unique."·grok "Duplicate function definition"),
 *  openai/codex 는 관대. 하니스가 codex-first 로 개발되며 흘러든 중복 tool spec 이 strict provider
 *  에서만 turn 을 죽였다. 모든 provider 변환 직전 name 기준 dedup(첫 항목 유지). */
export function dedupeToolsByName(tools: LLMToolSpec[] | undefined): LLMToolSpec[] | undefined {
  if (!tools || tools.length === 0) return tools;
  const seen = new Set<string>();
  const out = tools.filter((t) => (seen.has(t.name) ? false : (seen.add(t.name), true)));
  return out.length === tools.length ? tools : out;
}

/** OpenRouter's Moonshot/Kimi tool schema accepts a bare $ref and single-schema items. */
export function sanitizeToolSchemaForKimi(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(sanitizeToolSchemaForKimi);
  if (!schema || typeof schema !== 'object') return schema;
  const record = schema as Record<string, unknown>;
  if ('$ref' in record) return { $ref: record.$ref };
  return Object.fromEntries(Object.entries(record).map(([key, value]) => [
    key,
    sanitizeToolSchemaForKimi(key === 'items' && Array.isArray(value) ? value[0] : value),
  ]));
}

/** Translate plugin LLMToolSpec → OpenAI wire format. */
export function toOpenAITools(tools: LLMToolSpec[] | undefined, kimi = false, grokTupleItems = false): any[] | undefined {
  const unique = dedupeToolsByName(tools);
  if (!unique || unique.length === 0) return undefined;
  return unique.map(t => ({
    type: 'function',
    function: {
      name: t.name, description: t.description,
      parameters: kimi
        ? sanitizeToolSchemaForKimi(strictifyToolSchema(t.parameters))
        : grokTupleItems
          ? sanitizeToolSchemaForGrok(strictifyToolSchema(t.parameters))
          : strictifyToolSchema(t.parameters),
    },
  }));
}
