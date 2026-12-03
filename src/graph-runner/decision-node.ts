import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { evaluateOverlayCondition, parseOverlayCondition } from '../self-implement/graph-overlay-condition.js';

export interface GraphDecisionNodePolicy {
  readonly version: number;
  readonly defaultMinConfidence: number;
  readonly defaultMaxLlmRetries: number;
  readonly hitlOutcome: string;
  readonly failedOutcome: string;
  readonly maxChoices: number;
  readonly maxRationaleChars: number;
}

export interface GraphDecisionRule {
  readonly when: string;
  readonly choice: string;
  readonly rationale?: string;
}

export interface GraphDecisionNodeSpec {
  readonly mode: 'rule' | 'llm';
  readonly choices?: readonly string[];
  readonly rules?: readonly GraphDecisionRule[];
  readonly defaultChoice?: string;
  readonly minConfidence?: number;
  readonly hitlOutcome?: string;
  readonly maxRetries?: number;
  readonly model?: string;
  readonly prompt?: string;
}

export interface DecisionLlmRawOutput {
  readonly choice: unknown;
  readonly rationale: unknown;
  readonly confidence: unknown;
}

export type DecisionLlmInvoker = (request: {
  readonly prompt?: string;
  readonly model?: string;
  readonly choices: readonly string[];
  readonly input: Readonly<Record<string, unknown>>;
  readonly attempt: number;
  readonly previousError?: string;
}) => Promise<string | DecisionLlmRawOutput> | string | DecisionLlmRawOutput;

export interface DecisionNodeAuditRecord {
  readonly mode: 'rule' | 'llm';
  readonly inputHash: string;
  readonly choice?: string;
  readonly outcome: string;
  readonly rationale: string;
  readonly confidence: number;
  readonly routedToHitl: boolean;
  readonly matchedRule?: string;
  readonly model?: string;
  readonly attempts: number;
  readonly failureReason?: string;
}

export interface DecisionNodeEvaluation {
  readonly ok: boolean;
  readonly mode: 'rule' | 'llm';
  readonly choice?: string;
  readonly outcome: string;
  readonly rationale: string;
  readonly confidence: number;
  readonly inputHash: string;
  readonly routedToHitl: boolean;
  readonly matchedRule?: string;
  readonly attempts: number;
  readonly failureReason?: string;
  readonly audit: DecisionNodeAuditRecord;
}

const DEFAULT_POLICY_PATH = resolve(
  import.meta.dir,
  '../../graphs/policies/graph-decision-node.yaml',
);

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asPositiveInt(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw new Error(`graph-decision-node policy invalid ${field}`);
  }
  return value;
}

function asNonNegativeInt(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new Error(`graph-decision-node policy invalid ${field}`);
  }
  return value;
}

function asUnitFloat(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error(`graph-decision-node policy invalid ${field}`);
  }
  return value;
}

function asNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`graph-decision-node policy invalid ${field}`);
  }
  return value.trim();
}

export function parseGraphDecisionNodePolicy(raw: unknown): GraphDecisionNodePolicy {
  const doc = asRecord(raw);
  if (!doc) throw new Error('graph-decision-node policy must be an object');
  return Object.freeze({
    version: asPositiveInt(doc.version, 'version'),
    defaultMinConfidence: asUnitFloat(doc.default_min_confidence, 'default_min_confidence'),
    defaultMaxLlmRetries: asNonNegativeInt(doc.default_max_llm_retries, 'default_max_llm_retries'),
    hitlOutcome: asNonEmptyString(doc.hitl_outcome, 'hitl_outcome'),
    failedOutcome: asNonEmptyString(doc.failed_outcome, 'failed_outcome'),
    maxChoices: asPositiveInt(doc.max_choices, 'max_choices'),
    maxRationaleChars: asPositiveInt(doc.max_rationale_chars, 'max_rationale_chars'),
  });
}

let cachedPolicy: GraphDecisionNodePolicy | undefined;

export function loadGraphDecisionNodePolicy(
  policyPath: string = DEFAULT_POLICY_PATH,
): GraphDecisionNodePolicy {
  if (policyPath === DEFAULT_POLICY_PATH && cachedPolicy) return cachedPolicy;
  const parsed = parseGraphDecisionNodePolicy(parseYaml(readFileSync(policyPath, 'utf8')));
  if (policyPath === DEFAULT_POLICY_PATH) cachedPolicy = parsed;
  return parsed;
}

function canonicalizeJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalizeJson);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = canonicalizeJson((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

/** Deterministic SHA-256 digest of decision input JSON for audit reproducibility. */
export function computeDecisionInputHash(input: unknown): string {
  return createHash('sha256').update(JSON.stringify(canonicalizeJson(input ?? {}))).digest('hex');
}

export function parseGraphDecisionNodeSpec(
  raw: unknown,
  path: string,
  errors: Array<{ path: string; message: string }>,
  policy: GraphDecisionNodePolicy = loadGraphDecisionNodePolicy(),
): GraphDecisionNodeSpec | undefined {
  const obj = asRecord(raw);
  if (!obj) {
    errors.push({ path, message: 'decision 선언은 맵이어야 한다' });
    return undefined;
  }
  const mode = obj.mode;
  if (mode !== 'rule' && mode !== 'llm') {
    errors.push({ path: `${path}/mode`, message: 'decision.mode 는 rule|llm 이어야 한다' });
    return undefined;
  }
  let choices: string[] | undefined;
  if (obj.choices !== undefined) {
    if (
      !Array.isArray(obj.choices)
      || obj.choices.length === 0
      || obj.choices.length > policy.maxChoices
      || !obj.choices.every((c) => typeof c === 'string' && c.trim().length > 0)
      || new Set(obj.choices).size !== obj.choices.length
    ) {
      errors.push({ path: `${path}/choices`, message: 'decision.choices 는 중복 없는 비어 있지 않은 문자열 목록이어야 한다' });
    } else {
      choices = obj.choices as string[];
    }
  }
  let rules: GraphDecisionRule[] | undefined;
  if (obj.rules !== undefined) {
    if (!Array.isArray(obj.rules) || obj.rules.length === 0) {
      errors.push({ path: `${path}/rules`, message: 'decision.rules 는 비어 있지 않은 목록이어야 한다' });
    } else {
      rules = [];
      for (const [idx, item] of obj.rules.entries()) {
        const rec = asRecord(item);
        const rp = `${path}/rules/${idx}`;
        if (!rec || typeof rec.when !== 'string' || !parseOverlayCondition(rec.when).ok) {
          errors.push({ path: `${rp}/when`, message: 'decision.rules[].when 은 유효한 조건식(key op literal)이어야 한다' });
          continue;
        }
        if (typeof rec.choice !== 'string' || !rec.choice.trim()) {
          errors.push({ path: `${rp}/choice`, message: 'decision.rules[].choice 는 비어 있지 않은 문자열이어야 한다' });
          continue;
        }
        if (choices && !choices.includes(rec.choice)) {
          errors.push({ path: `${rp}/choice`, message: `decision.rules[].choice '${rec.choice}' 는 choices 목록에 없다` });
          continue;
        }
        rules.push({
          when: rec.when,
          choice: rec.choice,
          ...(typeof rec.rationale === 'string' && rec.rationale.trim() ? { rationale: rec.rationale.trim() } : {}),
        });
      }
    }
  }
  if (mode === 'rule' && (!rules || rules.length === 0)) {
    errors.push({ path: `${path}/rules`, message: 'rule 결정 노드는 rules 가 필요하다' });
  }
  if (mode === 'llm' && (!choices || choices.length === 0)) {
    errors.push({ path: `${path}/choices`, message: 'llm 결정 노드는 고정된 choices 목록이 필요하다' });
  }
  const minConfRaw = obj.min_confidence ?? obj.minConfidence;
  let minConfidence: number | undefined;
  if (minConfRaw !== undefined) {
    if (typeof minConfRaw !== 'number' || !Number.isFinite(minConfRaw) || minConfRaw < 0 || minConfRaw > 1) {
      errors.push({ path: `${path}/min_confidence`, message: 'min_confidence 는 0..1 유한 숫자여야 한다' });
    } else {
      minConfidence = minConfRaw;
    }
  }
  const retriesRaw = obj.max_retries ?? obj.maxRetries;
  let maxRetries: number | undefined;
  if (retriesRaw !== undefined) {
    if (typeof retriesRaw !== 'number' || !Number.isInteger(retriesRaw) || retriesRaw < 0) {
      errors.push({ path: `${path}/max_retries`, message: 'max_retries 는 0 이상 정수여야 한다' });
    } else {
      maxRetries = retriesRaw;
    }
  }
  const defaultChoiceRaw = obj.default_choice ?? obj.defaultChoice;
  let defaultChoice: string | undefined;
  if (defaultChoiceRaw !== undefined) {
    if (typeof defaultChoiceRaw !== 'string' || !defaultChoiceRaw.trim()) {
      errors.push({ path: `${path}/default_choice`, message: 'default_choice 는 비어 있지 않은 문자열이어야 한다' });
    } else if (choices && !choices.includes(defaultChoiceRaw)) {
      errors.push({ path: `${path}/default_choice`, message: `default_choice '${defaultChoiceRaw}' 는 choices 목록에 없다` });
    } else {
      defaultChoice = defaultChoiceRaw;
    }
  }
  const hitlOutcomeRaw = obj.hitl_outcome ?? obj.hitlOutcome;
  let hitlOutcome: string | undefined;
  if (hitlOutcomeRaw !== undefined) {
    if (typeof hitlOutcomeRaw !== 'string' || !hitlOutcomeRaw.trim()) {
      errors.push({ path: `${path}/hitl_outcome`, message: 'hitl_outcome 는 비어 있지 않은 문자열이어야 한다' });
    } else {
      hitlOutcome = hitlOutcomeRaw.trim();
    }
  }
  return {
    mode,
    ...(choices ? { choices } : {}),
    ...(rules ? { rules } : {}),
    ...(defaultChoice ? { defaultChoice } : {}),
    ...(minConfidence !== undefined ? { minConfidence } : {}),
    ...(hitlOutcome ? { hitlOutcome } : {}),
    ...(maxRetries !== undefined ? { maxRetries } : {}),
    ...(typeof obj.model === 'string' && obj.model.trim() ? { model: obj.model.trim() } : {}),
    ...(typeof obj.prompt === 'string' && obj.prompt.trim() ? { prompt: obj.prompt.trim() } : {}),
  };
}

function flattenScalarState(input: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const out: Record<string, unknown> = Object.create(null);
  const visit = (obj: Readonly<Record<string, unknown>>, prefix: string): void => {
    for (const [k, v] of Object.entries(obj)) {
      const fullKey = prefix ? `${prefix}.${k}` : k;
      if (typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) {
        out[fullKey] = v;
        if (!prefix) out[k] = v;
      } else if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
        visit(v as Record<string, unknown>, fullKey);
      }
    }
  };
  visit(input, '');
  return out;
}

function parseLlmPayload(
  raw: string | DecisionLlmRawOutput,
  choices: readonly string[],
  maxRationaleChars: number,
): { ok: true; choice: string; rationale: string; confidence: number } | { ok: false; reason: string } {
  let obj: Record<string, unknown> | undefined;
  if (typeof raw === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw);
      obj = asRecord(parsed);
    } catch {
      return { ok: false, reason: 'invalid-json' };
    }
  } else {
    obj = asRecord(raw);
  }
  if (!obj) return { ok: false, reason: 'invalid-json' };
  const choice = obj.choice;
  if (typeof choice !== 'string' || !choices.includes(choice)) {
    return { ok: false, reason: 'choice-out-of-bounds' };
  }
  const rationale = typeof obj.rationale === 'string' ? obj.rationale.trim() : '';
  if (!rationale) {
    return { ok: false, reason: 'missing-rationale' };
  }
  const confidence = obj.confidence;
  if (typeof confidence !== 'number' || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
    return { ok: false, reason: 'invalid-confidence' };
  }
  return {
    ok: true,
    choice,
    rationale: rationale.slice(0, maxRationaleChars),
    confidence,
  };
}

/** Evaluate a first-class decision node (rule or LLM) with deterministic input hash, rationale audit, retry-on-invalid-choice, and low-confidence HITL routing. */
export async function evaluateDecisionNode(params: {
  readonly spec: GraphDecisionNodeSpec;
  readonly input: Readonly<Record<string, unknown>>;
  readonly invokeLlm?: DecisionLlmInvoker;
  readonly policy?: GraphDecisionNodePolicy;
}): Promise<DecisionNodeEvaluation> {
  const { spec, input, invokeLlm } = params;
  const policy = params.policy ?? loadGraphDecisionNodePolicy();
  const inputHash = computeDecisionInputHash(input);

  if (spec.mode === 'rule') {
    const state = flattenScalarState(input);
    const rules = spec.rules ?? [];
    for (const rule of rules) {
      const verdict = evaluateOverlayCondition(rule.when, state);
      if (verdict.kind === 'unparseable') {
        const audit: DecisionNodeAuditRecord = {
          mode: 'rule',
          inputHash,
          outcome: policy.failedOutcome,
          rationale: `unparseable rule: ${rule.when}`,
          confidence: 0,
          routedToHitl: false,
          attempts: 1,
          failureReason: 'unparseable-rule',
        };
        return { ok: false, ...audit, audit };
      }
      if (verdict.kind === 'applies') {
        const rationale = (rule.rationale ?? `matched rule: ${rule.when}`).slice(0, policy.maxRationaleChars);
        const audit: DecisionNodeAuditRecord = {
          mode: 'rule',
          inputHash,
          choice: rule.choice,
          outcome: rule.choice,
          rationale,
          confidence: 1,
          routedToHitl: false,
          matchedRule: rule.when,
          attempts: 1,
        };
        return { ok: true, ...audit, audit };
      }
    }
    if (spec.defaultChoice) {
      const audit: DecisionNodeAuditRecord = {
        mode: 'rule',
        inputHash,
        choice: spec.defaultChoice,
        outcome: spec.defaultChoice,
        rationale: 'no rule matched; selected default_choice',
        confidence: 1,
        routedToHitl: false,
        attempts: 1,
      };
      return { ok: true, ...audit, audit };
    }
    const audit: DecisionNodeAuditRecord = {
      mode: 'rule',
      inputHash,
      outcome: policy.failedOutcome,
      rationale: 'no rule matched and no default_choice declared',
      confidence: 0,
      routedToHitl: false,
      attempts: 1,
      failureReason: 'no-matching-rule',
    };
    return { ok: false, ...audit, audit };
  }

  // LLM mode: fixed choices, JSON {choice, rationale, confidence}, retry on out-of-bounds/malformed, HITL on low confidence
  const choices = spec.choices ?? [];
  if (choices.length === 0 || !invokeLlm) {
    const reason = choices.length === 0 ? 'no-choices-declared' : 'missing-llm-invoker';
    const audit: DecisionNodeAuditRecord = {
      mode: 'llm',
      inputHash,
      outcome: policy.failedOutcome,
      rationale: reason,
      confidence: 0,
      routedToHitl: false,
      ...(spec.model ? { model: spec.model } : {}),
      attempts: 0,
      failureReason: reason,
    };
    return { ok: false, ...audit, audit };
  }

  const maxRetries = spec.maxRetries ?? policy.defaultMaxLlmRetries;
  const maxAttempts = 1 + maxRetries;
  const minConfidence = spec.minConfidence ?? policy.defaultMinConfidence;
  const hitlOutcome = spec.hitlOutcome ?? policy.hitlOutcome;
  let lastError = 'invalid-json';

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let raw: string | DecisionLlmRawOutput;
    try {
      raw = await invokeLlm({
        ...(spec.prompt ? { prompt: spec.prompt } : {}),
        ...(spec.model ? { model: spec.model } : {}),
        choices,
        input,
        attempt,
        ...(attempt > 1 ? { previousError: lastError } : {}),
      });
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      continue;
    }

    const parsed = parseLlmPayload(raw, choices, policy.maxRationaleChars);
    if (!parsed.ok) {
      lastError = parsed.reason;
      continue;
    }

    const lowConfidence = parsed.confidence < minConfidence;
    const outcome = lowConfidence ? hitlOutcome : parsed.choice;
    const audit: DecisionNodeAuditRecord = {
      mode: 'llm',
      inputHash,
      choice: parsed.choice,
      outcome,
      rationale: parsed.rationale,
      confidence: parsed.confidence,
      routedToHitl: lowConfidence,
      ...(spec.model ? { model: spec.model } : {}),
      attempts: attempt,
    };
    return { ok: true, ...audit, audit };
  }

  const audit: DecisionNodeAuditRecord = {
    mode: 'llm',
    inputHash,
    outcome: policy.failedOutcome,
    rationale: `LLM decision failed after ${maxAttempts} attempt(s): ${lastError}`,
    confidence: 0,
    routedToHitl: false,
    ...(spec.model ? { model: spec.model } : {}),
    attempts: maxAttempts,
    failureReason: lastError,
  };
  return { ok: false, ...audit, audit };
}

/** Adapt runner context and its string LLM interface to the decision evaluator. */
export async function executeDecisionNodeStep(params: {
  spec: GraphDecisionNodeSpec;
  graphInput: unknown;
  outputs: Readonly<Record<string, unknown>>;
  visits: Readonly<Record<string, number>>;
  callLLM?: (prompt: string) => Promise<string>;
  /** The node that ran just before this decision — its scalar output fields are also offered bare (`exit == incomplete`). */
  previousNodeId?: string;
}): Promise<{ ok: boolean; output: string; error?: string }> {
  const input = decisionRuleInput(params.graphInput, params.outputs, params.visits, params.previousNodeId);
  const invokeLlm: DecisionLlmInvoker | undefined = params.callLLM && (async request => {
    const text = await params.callLLM!([
      request.prompt ?? 'Choose the best outcome.',
      `Choose one of: ${JSON.stringify(request.choices)}. Return JSON {"choice":"...","rationale":"...","confidence":0.0}.`,
      `Input: ${JSON.stringify(request.input)}`,
      ...(request.previousError ? [`Previous error: ${request.previousError}`] : []),
    ].join('\n'));
    const trimmed = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
    try { return JSON.parse(trimmed); } catch {
      const start = trimmed.indexOf('{');
      const end = trimmed.lastIndexOf('}');
      if (start >= 0 && end > start) {
        try { return JSON.parse(trimmed.slice(start, end + 1)); } catch { /* evaluator reports invalid JSON */ }
      }
      return trimmed;
    }
  });
  const result = await evaluateDecisionNode({ spec: params.spec, input, invokeLlm });
  return {
    ok: result.ok,
    output: JSON.stringify({ outcome: result.outcome, choice: result.choice ?? null, rationale: result.rationale,
      confidence: result.confidence, mode: result.mode, inputHash: result.inputHash }),
    ...(!result.ok ? { error: result.failureReason === 'missing-llm-invoker'
      ? 'decision node requires an injected LLM (deps.callLLM)' : result.failureReason ?? result.rationale } : {}),
  };
}

/** Build the same latest-output view used for graph handlers and count all recorded visits. */
export function decisionNodeContext(nodes: readonly { nodeId: string; output?: unknown }[],
  parseOutput: (output: unknown) => unknown, parentOutputs: Readonly<Record<string, unknown>> = {},
  fanOuts: Readonly<Record<string, { branches: Readonly<Record<string, { output?: unknown }>> }>> = {}): {
    outputs: Record<string, unknown>; visits: Record<string, number>;
  } {
  const outputs: Record<string, unknown> = Object.assign(Object.create(null), parentOutputs);
  const visits: Record<string, number> = Object.create(null);
  for (const node of nodes) {
    outputs[node.nodeId] = parseOutput(node.output) ?? node.output ?? null;
    visits[node.nodeId] = (visits[node.nodeId] ?? 0) + 1;
  }
  for (const fanout of Object.values(fanOuts)) for (const [id, branch] of Object.entries(fanout.branches))
    if (branch.output !== undefined) outputs[id] = parseOutput(branch.output) ?? branch.output;
  return { outputs, visits };
}

/** Rule keys are flat words (graph-overlay-condition: `[a-z_][a-z0-9_]*`), so the run is offered as flat keys:
 *  `<node>_<field>` for every node output scalar (and its handler `result` scalars) · `visits_<node>` · `input_<field>` · and the previous node's scalar fields
 *  bare. Node ids map `-` → `_`. A key that is not there is «absent» (the rule does not apply), never 0. */
export function decisionRuleInput(graphInput: unknown, outputs: Readonly<Record<string, unknown>>,
  visits: Readonly<Record<string, number>>, previousNodeId?: string): Record<string, unknown> {
  const flat: Record<string, unknown> = Object.create(null);
  const word = (id: string): string => id.toLowerCase().replace(/[^a-z0-9_]/g, '_');
  const scalars = (value: unknown, prefix: string, into: Record<string, unknown>): void => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return;
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) into[`${prefix}${word(k)}`] = v;
    }
  };
  // An in-process handler's output is {outcome, result, evidence} — its `result` scalars are offered at the same level.
  const node = (value: unknown, prefix: string): void => {
    scalars(value, prefix, flat);
    if (value && typeof value === 'object' && !Array.isArray(value)) scalars((value as Record<string, unknown>).result, prefix, flat);
  };
  if (previousNodeId !== undefined) node(outputs[previousNodeId], '');
  scalars(graphInput, 'input_', flat);
  for (const [id, value] of Object.entries(outputs)) node(value, `${word(id)}_`);
  for (const [id, n] of Object.entries(visits)) flat[`visits_${word(id)}`] = n;
  return flat;
}
