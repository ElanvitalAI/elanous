/**
 * Deterministic, network-free LLM for gate tests without provider credentials.
 * The opt-in is deliberately explicit; production never selects this provider.
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import type { LLMMessage, LLMOpts, LLMProvider, LLMStreamEvent } from '../llm/types.js';
import { compareLlmCassetteRecording } from './device-fidelity.js';
import { llmRun } from './llm-child-run.js';
import { redactSecretText } from '../debug/secret-redaction.js';
import { debug } from '../debug/log.js';
import { AsyncLocalStorage } from 'node:async_hooks';

/** A data-only model script. It cannot replace the simulation's provider fence. */
export interface FakeModelScene {
  ordinaryTool: string;
  /** This scene models a final, tool-free response rather than a tool workflow. */
  toolFree?: boolean;
  provisionalTimeoutMs?: number;
  discoverOrdinaryTool?: boolean;
  steps: readonly LLMStreamEvent[];
  requests: Array<{ tools: string[]; messages: LLMMessage[] }>;
  resultInterpolation?: { step: number; field: string; marker: string };
}
const fakeModelScene = new AsyncLocalStorage<FakeModelScene>();
const fixtureProvider = new AsyncLocalStorage<ReadonlySet<LLMProvider>>();
/** Trust one explicitly supplied test fixture only for the duration of its test operation. */
export function withTestFixtureProvider<T>(provider: LLMProvider, run: () => T): T {
  if (!testFakeLlmUniverse()) throw new Error('test fixture provider requires a test universe');
  return fixtureProvider.run(new Set([...(fixtureProvider.getStore() ?? []), provider]), run);
}
// Trust fake routers and explicitly scoped fixtures by identity, never by provider name.
const fakeRouterProviders = new WeakSet<LLMProvider>();
export function isSimFakeRouterProvider(provider: LLMProvider | undefined): boolean {
  return !!provider && (fakeRouterProviders.has(provider) || fixtureProvider.getStore()?.has(provider) === true) && !fakeModelScene.getStore()
    && !(process.env.ELANOUS_TEST_FAKE_LLM === '1' && process.env.ELANOUS_TEST_FAKE_LLM_AS_PROVIDER === '1');
}
export function withFakeModelScene<T>(scene: FakeModelScene, run: () => T): T {
  return fakeModelScene.run(scene, run);
}

export const TEST_FAKE_LLM_ENV = 'ELANOUS_TEST_FAKE_LLM';
export const TEST_FAKE_LLM_RESPONSE_ENV = 'ELANOUS_TEST_FAKE_LLM_RESPONSE';
/** UX pack self-proactive — `[{"when":"<marker>","text":"<reply>"}, …]`: the newest user message (person's or an internal
 *  turn's prompt) that carries any marker picks the first matching rule's reply, so a tool result in between keeps the
 *  turn's reply; no match falls back to ELANOUS_TEST_FAKE_LLM_RESPONSE. One isolated session, one reply per instruction. */
export const TEST_FAKE_LLM_RESPONSE_RULES_ENV = 'ELANOUS_TEST_FAKE_LLM_RESPONSE_RULES';
/** PTY task-state fixture: fail only a request whose last human prompt contains this marker. */
export const TEST_FAKE_LLM_FAIL_WHEN_ENV = 'ELANOUS_TEST_FAKE_LLM_FAIL_WHEN';
/** Optional maximum Unicode code points per emitted text delta (unset = one delta). */
export const TEST_FAKE_LLM_CHUNK_SIZE_ENV = 'ELANOUS_TEST_FAKE_LLM_CHUNK_SIZE';
/** 시험 seam — 스트리밍 델타 사이 실시간 간격(ms). 미지정/0 = 종래 몰아내기. 칠 절奏 시험이 실사용 도착 간격을 모사한다. 출처: #132091 */
export const TEST_FAKE_LLM_CHUNK_DELAY_MS_ENV = 'ELANOUS_TEST_FAKE_LLM_CHUNK_DELAY_MS';
/** TUI-400-AUTOHEAL-FALLBACK — 호출별 결함 스크립트(쉼표 목록 · `400` | `400codex` | `ok`). 예: `400,ok,ok`.
 *  `400` 칸은 실측 «대화 기록 어긋남» 꼴(`LLM API 400: … No tool call found for function call output …`)을 던진다.
 *  스크립트가 끝나면 `ok`. 칸 소비는 이 프로세스 안 호출 순서다(라이브 TUI 격리 무대용 — 생산은 이 env 를 안 본다). */
export const TEST_FAKE_LLM_SCRIPT_ENV = 'ELANOUS_TEST_FAKE_LLM_SCRIPT';
export const TEST_FAKE_LLM_400_MESSAGE = 'LLM API 400: {"error":{"message":"No tool call found for function call output with call_id call_fake_llm.","type":"invalid_request_error"}}';
/** TUI-ORPHAN-AUTO-RESUME-STOP — `400codex` 칸: 같은 «고아 도구 출력» 400 을 Codex 공급자 머리(`Codex API 400`)로 던진다.
 *  seat-autowake 의 종결 판정은 생산 Codex 문면을 문다 — `400` 칸(`LLM API 400`)으로는 그 길이 안 열린다. */
export const TEST_FAKE_LLM_CODEX_400_MESSAGE = 'Codex API 400: {"error":{"message":"No tool call found for function call output with call_id call_fake_llm.","type":"invalid_request_error"}}';

export function testFakeLlmEnabled(): boolean {
  return process.env[TEST_FAKE_LLM_ENV] === '1';
}

/** SIM-FAKE-LLM-REGISTRY — 시험·시뮬 우주에서만 «아는 공급자»로 등록되는 fake 공급자 이름. */
export const TEST_FAKE_LLM_PROVIDER_NAME = 'test-fake-llm';

/** SIM-FAKE-LLM-REGISTRY — 시험·시뮬 우주인가(gate 시험 env · `bun test` · ux-sim 런 · sim 우주). 생산(아무 표지 없음)은 false.
 *  ⛔ `ELANOUS_LLM_MODE=fake`(`--fake-llm`)는 우주가 아니라 «모드»라 여기 넣지 않는다 — 생산에서 그 이름을 등록하지 않는다. */
export function testFakeLlmUniverse(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[TEST_FAKE_LLM_ENV] === '1' || env.NODE_ENV === 'test'
    || Boolean(env.ELANOUS_UX_SIM_RUN_ID?.trim()) || env.ELANOUS_SIM_UNIVERSE === '1';
}

/** `test-fake-llm` 은 시험·시뮬 우주에서만 «아는 공급자»다(llm.ts 등록 관문이 이것을 먼저 본다). */
export function isTestUniverseFakeProviderName(name: string, env: NodeJS.ProcessEnv = process.env): name is typeof TEST_FAKE_LLM_PROVIDER_NAME {
  return name === TEST_FAKE_LLM_PROVIDER_NAME && testFakeLlmUniverse(env);
}

/** TEST-FAKE-LLM-RESPECT-INJECTED — does a fake switch outrank a provider the caller passed in (`provider`·`initialProvider`)?
 *  Explicit fake mode, ux-sim runs, the sim universe and the isolated live-TUI stage (`ELANOUS_TEST_FAKE_LLM_AS_PROVIDER=1`)
 *  fence every injection. A bare `ELANOUS_TEST_FAKE_LLM=1` — the gate pod baseline (scripts/lib/gate-test-env.ts) — only
 *  replaces the default provider resolution: an injected fixture provider still owns its turn, the same as outside the pod. */
export function testFakeLlmFencesInjectedProvider(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(fakeModelScene.getStore()) || env.ELANOUS_LLM_MODE === 'fake'
    || (env[TEST_FAKE_LLM_ENV] === '1' && env.ELANOUS_TEST_FAKE_LLM_AS_PROVIDER === '1')
    || Boolean(env.ELANOUS_UX_SIM_RUN_ID?.trim())
    || env.ELANOUS_SIM_UNIVERSE === '1';
}

/** Test and simulated code default to the fake provider. The CLI adapter pins
 *  isolated launches to fake. */
export function testFakeLlmDefaultSelected(env: NodeJS.ProcessEnv = process.env): boolean {
  if (fakeModelScene.getStore()) return true;
  if (env.ELANOUS_LLM_MODE === 'real') return false;
  if (env.ELANOUS_LLM_MODE === 'fake') return true;
  if (env.ELANOUS_TEST_FAKE_LLM === '1') return true;
  return env.NODE_ENV === 'test' || Boolean(env.ELANOUS_UX_SIM_RUN_ID?.trim()) || env.ELANOUS_SIM_UNIVERSE === '1';
}

/** `{step}` in the response becomes the number of user messages (tool results excluded) the model received — a different reply per
 *  turn of one conversation (TUI-GOAL-INTERIM-QUIET: «every step ends with 아직 못 했다» without same-reply stops). */
const TEST_FAKE_LLM_STEP_TOKEN = '{step}';
const TEST_FAKE_LLM_REPLY_TOKEN = '{reply}';
let responseSequence = 0;

/** User-message texts, newest first (tool results excluded when they are typed blocks). */
function userTextsNewestFirst(messages: readonly LLMMessage[]): string[] {
  const texts: string[] = [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.role !== 'user') continue;
    if (typeof message.content === 'string') texts.push(message.content);
    else if (!message.content.some((block) => block.type === 'tool_result'))
      texts.push(message.content.map((block) => (block.type === 'text' ? block.text : '')).join(''));
  }
  return texts;
}

/** The newest user message that carries any rule marker decides (a tool result in between is skipped). */
function ruledResponse(messages: readonly LLMMessage[] | undefined): string | undefined {
  const raw = process.env[TEST_FAKE_LLM_RESPONSE_RULES_ENV];
  if (!raw || !messages) return undefined;
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return undefined; }
  if (!Array.isArray(parsed)) return undefined;
  const rules = parsed.map((rule) => (rule ?? {}) as { when?: unknown; text?: unknown })
    .filter((rule): rule is { when: string; text: string } => typeof rule.when === 'string' && rule.when !== '' && typeof rule.text === 'string');
  for (const text of userTextsNewestFirst(messages)) {
    const hit = rules.find((rule) => text.includes(rule.when));
    if (hit) return hit.text;
  }
  return undefined;
}

export function testFakeLlmResponse(messages?: readonly LLMMessage[]): string {
  const text = ruledResponse(messages) ?? process.env[TEST_FAKE_LLM_RESPONSE_ENV] ?? '[test-fake-llm] OK';
  if (text.includes(TEST_FAKE_LLM_REPLY_TOKEN)) return text.split(TEST_FAKE_LLM_REPLY_TOKEN).join(String(++responseSequence));
  if (!text.includes(TEST_FAKE_LLM_STEP_TOKEN)) return text;
  // Person/internal-turn text only — a tool result travels as a user-role message and must not count as a step.
  const step = (messages ?? []).filter((m) => m.role === 'user'
    && !(Array.isArray(m.content) && m.content.some((block) => block.type === 'tool_result'))).length;
  return text.split(TEST_FAKE_LLM_STEP_TOKEN).join(String(step));
}

function responseChunks(text: string): string[] {
  const rawSize = process.env[TEST_FAKE_LLM_CHUNK_SIZE_ENV];
  if (rawSize === undefined || rawSize.trim() === '') return [text];
  const size = Number(rawSize);
  if (!Number.isSafeInteger(size) || size < 1) return [text];
  const points = Array.from(text);
  const chunks: string[] = [];
  for (let index = 0; index < points.length; index += size) chunks.push(points.slice(index, index + size).join(''));
  return chunks;
}

let scriptCursor = 0;
/** 커서가 센 스크립트 문자열 — env 가 바뀌면 처음부터 다시 센다(앞 시험의 진행이 뒤 시험으로 새지 않게). */
let scriptCursorFor: string | undefined;

/** 시험 seam — 스크립트 칸 위치를 처음으로. */
export function resetTestFakeLlmScript(): void {
  scriptCursor = 0;
  scriptCursorFor = undefined;
  responseSequence = 0;
}

/** TUI-ORPHAN-AUTO-RESUME-STOP — 마지막 사람 발화가 이 표지를 담으면 스크립트 칸을 안 쓰고 답한다
 *  («결함이 계속되는 세션에서도 사람 턴은 답을 받는다» 무대 · 칸 수를 호출 수에 맞춰 세지 않게). */
export const TEST_FAKE_LLM_SCRIPT_SKIP_WHEN_ENV = 'ELANOUS_TEST_FAKE_LLM_SCRIPT_SKIP_WHEN';

/** 다음 호출의 스크립트 칸을 소비한다. 400 칸이면 던지고 `stall:<text>` 는 스트림에서 첫 조각 뒤 멈춘다. */
function consumeScriptStep(messages: LLMMessage[]): string | undefined {
  const raw = process.env[TEST_FAKE_LLM_SCRIPT_ENV];
  if (!raw) return undefined;
  const skipWhen = process.env[TEST_FAKE_LLM_SCRIPT_SKIP_WHEN_ENV];
  if (skipWhen && (lastHumanText(messages) ?? '').includes(skipWhen)) return undefined;
  if (raw !== scriptCursorFor) { scriptCursorFor = raw; scriptCursor = 0; }
  const steps = raw.split(',').map((step) => step.trim()).filter(Boolean);
  const step = steps[scriptCursor];
  scriptCursor += 1;
  if (step === '400') throw new Error(TEST_FAKE_LLM_400_MESSAGE);
  if (step === '400codex') throw new Error(TEST_FAKE_LLM_CODEX_400_MESSAGE);
  return step;
}

/** TUI-SEAT-MEMORY-RECALL — 요청 기록(격리 무대 전용). 경로를 주면 호출마다 받은 메시지(role·문자열 content)를
 *  JSONL 한 줄로 덧붙인다 — «모델이 실제로 받은 preamble» 을 무대 밖에서 단언하기 위함. 생산은 이 env 를 안 본다. */
export const TEST_FAKE_LLM_CAPTURE_ENV = 'ELANOUS_TEST_FAKE_LLM_CAPTURE';

function captureRequest(messages: LLMMessage[]): void {
  const path = process.env[TEST_FAKE_LLM_CAPTURE_ENV];
  if (!path) return;
  const rows = messages.map((message) => ({
    role: message.role,
    content: typeof message.content === 'string'
      ? message.content
      : message.content.map((block) => (
        block.type === 'text'
          ? { type: 'text', text: block.text }
          : block.type === 'tool_result'
            ? { type: 'tool_result', content: typeof block.content === 'string' ? block.content : JSON.stringify(block.content) }
            : { type: block.type }
      )),
  }));
  appendFileSync(path, `${JSON.stringify({ messages: rows })}\n`);
}

/** TUI-NEXT-QUEUE-AND-WAKE — `{"when":"<표지>","name":"<도구>","args":{…}}`. 마지막 메시지가 표지를 담은 사람 발화
 *  (도구 결과 아님)면 텍스트 대신 그 도구 호출 하나를 낸다 — 도구가 실제 턴 루프에서 «불리는» 무대(예: ScheduleWakeup).
 *  도구 결과 뒤 호출·표지 없는 발화는 고정 응답. JSON 이 틀리면 없는 것과 같다. */
export const TEST_FAKE_LLM_TOOL_CALL_ENV = 'ELANOUS_TEST_FAKE_LLM_TOOL_CALL';
/** 응답 전 지연(ms) — «도는 턴»을 사람 손으로 잡을 만큼 길게 만든다(busy 중 입력 무대). */
export const TEST_FAKE_LLM_DELAY_MS_ENV = 'ELANOUS_TEST_FAKE_LLM_DELAY_MS';
/** 주면 마지막 사람 발화가 이 표지를 담을 때만 지연한다. */
export const TEST_FAKE_LLM_DELAY_WHEN_ENV = 'ELANOUS_TEST_FAKE_LLM_DELAY_WHEN';

let toolCallSeq = 0;

export const PREPARATION_PROMPT_PREFIX = 'Prepare the result contract and six-level evidence ladder together in this single preparation call.';
export const PREPARATION_USAGE_SITE = 'research-turn-preparation';

/** Index of the newest non-system message — trailing `role === 'system'` notices (routing fallback / deferred tools) sit after the human prompt or tool result. */
function lastNonSystemIndex(messages: readonly LLMMessage[]): number {
  let i = messages.length - 1;
  while (i >= 0 && messages[i]!.role === 'system') i -= 1;
  return i;
}

/** Newest non-system user message text, or null for non-user / tool_result messages. Keeps preparation prompts intact for SCRIPT_SKIP_WHEN and FAIL_WHEN. */
function lastHumanText(messages: readonly LLMMessage[]): string | null {
  const idx = lastNonSystemIndex(messages);
  if (idx < 0) return null;
  const last = messages[idx]!;
  if (last.role !== 'user') return null;
  if (typeof last.content === 'string') return last.content;
  if (last.content.some((block) => block.type === 'tool_result')) return null;
  return last.content.map((block) => (block.type === 'text' ? block.text : '')).join('');
}

function isPreparationPrompt(messages: readonly LLMMessage[], opts?: LLMOpts): boolean {
  if (opts?.usageSite !== PREPARATION_USAGE_SITE) return false;
  const raw = lastHumanText(messages);
  return raw !== null && raw.startsWith(PREPARATION_PROMPT_PREFIX);
}

/** Same as lastHumanText, but excludes internal result-contract preparation prompts so tool/delay scripts target the turn itself. */
function lastTurnHumanText(messages: readonly LLMMessage[], opts?: LLMOpts): string | null {
  return isPreparationPrompt(messages, opts) ? null : lastHumanText(messages);
}

function shouldScriptDelay(messages: readonly LLMMessage[], opts?: LLMOpts): boolean {
  if (isPreparationPrompt(messages, opts)) return false;
  const when = process.env[TEST_FAKE_LLM_DELAY_WHEN_ENV];
  return !when || (lastTurnHumanText(messages, opts) ?? '').includes(when);
}

/** `[{"when":"<marker>","parallel":[{"name":…,"args":…}, …]}]` — several tool calls in ONE assistant message (a real parallel batch),
 *  answered for a person's message that carries the marker. Results come back as the next turn's tool results, then the fixed reply. */
function scriptedParallelCalls(messages: LLMMessage[], opts?: LLMOpts): LLMStreamEvent[] | null {
  const raw = process.env[TEST_FAKE_LLM_TOOL_CALL_ENV];
  if (!raw) return null;
  let rules: Array<{ when?: unknown; parallel?: unknown }>;
  try {
    const parsed = JSON.parse(raw) as typeof rules[number] | typeof rules;
    rules = Array.isArray(parsed) ? parsed : [parsed];
  } catch { return null; }
  const text = lastTurnHumanText(messages, opts);
  if (text === null) return null;
  for (const rule of rules) {
    if (typeof rule?.when !== 'string' || !Array.isArray(rule.parallel) || !text.includes(rule.when)) continue;
    const calls = rule.parallel.filter((call): call is { name: string; args?: unknown } => typeof (call as { name?: unknown })?.name === 'string');
    if (calls.length === 0) continue;
    return calls.map((call) => ({
      type: 'tool_call' as const, id: `call_fake_llm_tool_${++toolCallSeq}_parallel`, name: call.name,
      args: call.args && typeof call.args === 'object' ? call.args as Record<string, unknown> : {},
    }));
  }
  return null;
}

function scriptedToolCall(messages: LLMMessage[], opts?: LLMOpts): LLMStreamEvent | null {
  const raw = process.env[TEST_FAKE_LLM_TOOL_CALL_ENV];
  if (!raw) return null;
  type ToolRule = { when?: unknown; name?: unknown; args?: unknown; after?: { name?: unknown; args?: unknown };
    calls?: Array<{ name?: unknown; args?: unknown }> };
  let rules: ToolRule[];
  try {
    const parsed = JSON.parse(raw) as ToolRule | ToolRule[];
    rules = Array.isArray(parsed) ? parsed : [parsed];
  } catch { return null; }
  for (const spec of rules) {
  if (typeof spec?.when !== 'string') continue;
  if (Array.isArray(spec.calls)) {
    if (spec.calls.length === 0 || spec.calls.some((call) => !call || typeof call.name !== 'string')) continue;
    let promptIndex = -1;
    let promptText: string | null = null;
    for (let index = messages.length - 1; index >= 0; index--) {
      const message = messages[index]!;
      if (message.role !== 'user') continue;
      const text = lastTurnHumanText([message], opts);
      if (text === null) continue;
      promptIndex = index;
      promptText = text;
      break;
    }
    if (promptIndex < 0 || !promptText?.includes(spec.when)) continue;
    let completedCalls = 0;
    let previousSuccessfulResult: string | null = null;
    const sequenceCallStages = new Map<string, number>();
    for (let index = promptIndex + 1; index < messages.length && completedCalls < spec.calls.length; index++) {
      const message = messages[index]!;
      if (message.role === 'assistant' && typeof message.content !== 'string') {
        for (const block of message.content) {
          if (block.type !== 'tool_use') continue;
          const expected = spec.calls[completedCalls];
          const sequenceStep = /^call_fake_llm_tool_\d+_sequence_(\d+)$/.exec(block.id);
          if (!expected || !sequenceStep || Number(sequenceStep[1]) !== completedCalls || block.name !== expected.name) continue;
          sequenceCallStages.set(block.id, completedCalls);
        }
        continue;
      }
      if (message.role !== 'user' || typeof message.content === 'string') continue;
      for (const result of message.content) {
        if (result.type !== 'tool_result' || result.isError === true || sequenceCallStages.get(result.tool_use_id) !== completedCalls) continue;
        const completed = typeof result.content === 'string'
          ? result.content
          : result.content.filter((part) => part.type === 'text').map((part) => part.text).join('\n');
        completedCalls += 1;
        previousSuccessfulResult = completed;
        if (completedCalls >= spec.calls.length) break;
      }
    }
    const next = spec.calls[completedCalls];
    if (!next) continue;
    const args = next.args && typeof next.args === 'object' ? { ...next.args as Record<string, unknown> } : {};
    if (args.taskId === '$previousToolResult.taskId' && previousSuccessfulResult !== null) {
      try {
        const result = JSON.parse(previousSuccessfulResult) as { taskId?: unknown };
        if (typeof result.taskId === 'string') args.taskId = result.taskId;
      } catch { /* The marker remains literal when the prior tool result is not JSON. */ }
    }
    return { type: 'tool_call', id: `call_fake_llm_tool_${++toolCallSeq}_sequence_${completedCalls}`, name: next.name as string, args };
  }
  if (typeof spec.name !== 'string') continue;
  const idx = lastNonSystemIndex(messages);
  const rawHuman = lastHumanText(messages);
  const text = lastTurnHumanText(messages, opts);
  let selectedName: string = spec.name;
  let selectedArgs: unknown = spec.args;
  if (rawHuman === null) {
    const prior = idx >= 1 ? messages[idx - 1] : undefined;
    const result = idx >= 0 ? messages[idx] : undefined;
    const after = spec.after;
    if (!after || typeof after.name !== 'string'
      || prior?.role !== 'assistant' || !Array.isArray(prior.content)
      || !prior.content.some(block => block.type === 'tool_use' && block.name === spec.name)
      || result?.role !== 'user' || !Array.isArray(result.content)
      || !result.content.some(block => block.type === 'tool_result')) continue;
    selectedName = after.name;
    selectedArgs = after.args;
  } else if (text === null || !text.includes(spec.when)) continue;
  const args = selectedArgs && typeof selectedArgs === 'object' ? { ...selectedArgs as Record<string, unknown> } : {};
  if (args.taskId === '$humanTaskId') {
    const match = text?.match(/\btaskId=([A-Za-z0-9_-]+)/);
    if (!match) continue;
    args.taskId = match[1];
  }
  return { type: 'tool_call', id: `call_fake_llm_tool_${++toolCallSeq}`, name: selectedName, args };
  }
  return null;
}

async function scriptedDelay(messages: LLMMessage[], opts?: LLMOpts): Promise<boolean> {
  const signal = opts?.signal;
  const ms = Number(process.env[TEST_FAKE_LLM_DELAY_MS_ENV] ?? 0);
  if (!Number.isFinite(ms) || ms <= 0 || !shouldScriptDelay(messages, opts)) return !signal?.aborted;
  if (signal?.aborted) return false;
  return await new Promise<boolean>((resolve) => {
    const finish = (completed: boolean) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve(completed);
    };
    const timer = setTimeout(() => finish(true), ms);
    const onAbort = () => finish(false);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Shares the real LLMProvider contract; only the external model call is replaced. */
export const testFakeLlmProvider: LLMProvider = {
  name: 'test-fake-llm',
  defaultModel: 'test-fake-llm',
  available: () => testFakeLlmEnabled() || testFakeLlmDefaultSelected(),
  async *chat(messages: LLMMessage[], _opts?: LLMOpts): AsyncGenerator<string, void, unknown> {
    captureRequest(messages);
    consumeScriptStep(messages);
    if (!await scriptedDelay(messages, _opts)) return;
    yield testFakeLlmResponse(messages);
  },
  async *streamChat(messages: LLMMessage[], _opts?: LLMOpts): AsyncGenerator<LLMStreamEvent, void, unknown> {
    const scene = fakeModelScene.getStore();
    if (scene) {
      const tools = (_opts?.tools ?? []).map(tool => tool.name);
      scene.requests.push({ tools, messages: structuredClone(messages) });
      if (!scene.toolFree && !tools.includes(scene.ordinaryTool)) {
        if (scene.discoverOrdinaryTool && tools.includes('ToolSearch') && !messages.some(message => message.role === 'assistant' && Array.isArray(message.content) && message.content.some(block => block.type === 'tool_use' && block.name === 'ToolSearch'))) {
          yield { type: 'tool_call', id: 'discover', name: 'ToolSearch', args: { query: `select:${scene.ordinaryTool}` } };
          return;
        }
        const signal = _opts?.signal;
        if (!signal) throw new Error('fake scene provisional call requires an abort signal');
        if (scene.provisionalTimeoutMs === undefined) throw new Error('fake scene provisional call requires a timeout');
        const timeoutMs = scene.provisionalTimeoutMs;
        if (!signal.aborted) await new Promise<void>((resolve, reject) => {
          const onAbort = () => { clearTimeout(timer); resolve(); };
          const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); reject(new Error('fake scene provisional call timed out')); }, timeoutMs);
          signal.addEventListener('abort', onAbort, { once: true });
        });
        return;
      }
      const count = messages.reduce((total, message) => total + (message.role === 'assistant' && Array.isArray(message.content)
        ? message.content.filter(block => block.type === 'tool_use' && (!scene.discoverOrdinaryTool || block.name !== 'ToolSearch')).length : 0), 0);
      const event = scene.steps[count];
      if (!event) throw new Error(`fake scene missing step ${count}`);
      if (scene.resultInterpolation?.step === count) {
        const block = messages.flatMap(message => Array.isArray(message.content) ? message.content : [])
          .filter(part => part.type === 'tool_result').at(-1);
        if (!block || block.type !== 'tool_result' || typeof block.content !== 'string') throw new Error('fake scene missing tool result');
        const parsed: unknown = JSON.parse(block.content);
        const field = scene.resultInterpolation.field;
        const value = parsed && typeof parsed === 'object' && Object.hasOwn(parsed, field) ? (parsed as Record<string, unknown>)[field] : undefined;
        if (typeof value !== 'string' || event.type !== 'tool_call' || typeof event.args.content !== 'string'
          || !event.args.content.includes(scene.resultInterpolation.marker)) throw new Error('fake scene invalid tool result interpolation');
        yield { ...event, args: { ...event.args, content: event.args.content.replace(scene.resultInterpolation.marker, value) } };
        return;
      }
      yield event;
      return;
    }
    captureRequest(messages);
    const failWhen = process.env[TEST_FAKE_LLM_FAIL_WHEN_ENV];
    if (failWhen && (lastHumanText(messages) ?? '').includes(failWhen)) throw new Error(`fake LLM failure for ${failWhen}`);
    const step = consumeScriptStep(messages);
    // Simulation-only active streaming: model output proves a long worker is
    // alive without triggering the production stream-idle watchdog.
    const tickMs = Number(process.env.ELANOUS_TEST_FAKE_LLM_HEARTBEAT_MS ?? 0);
    const durationMs = Number(process.env[TEST_FAKE_LLM_DELAY_MS_ENV] ?? 0);
    if (Number.isFinite(tickMs) && tickMs > 0 && Number.isFinite(durationMs) && durationMs > 0
      && shouldScriptDelay(messages, _opts)) {
      const deadline = Date.now() + durationMs;
      while (Date.now() < deadline) {
        if (_opts?.signal?.aborted) return;
        yield { type: 'text', delta: '.' };
        if (_opts?.signal?.aborted) return;
        const completed = await new Promise<boolean>(resolve => {
          const finish = (ok: boolean) => {
            clearTimeout(timer);
            _opts?.signal?.removeEventListener('abort', onAbort);
            resolve(ok);
          };
          const onAbort = () => finish(false);
          const timer = setTimeout(() => finish(true), Math.min(tickMs, Math.max(0, deadline - Date.now())));
          _opts?.signal?.addEventListener('abort', onAbort, { once: true });
        });
        if (!completed) return;
      }
    } else if (!await scriptedDelay(messages, _opts)) return;
    if (step?.startsWith('stall:')) {
      yield { type: 'text', delta: step.slice('stall:'.length) };
      const signal = _opts?.signal;
      if (!signal) await new Promise<void>(() => {});
      else if (!signal.aborted) await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
      return;
    }
    const parallelBatch = scriptedParallelCalls(messages, _opts);
    if (parallelBatch) { for (const batchCall of parallelBatch) yield batchCall; return; }
    const call = scriptedToolCall(messages, _opts);
    if (call) { yield call; return; }
    const chunks = responseChunks(testFakeLlmResponse(messages));
    const rawChunkDelay = process.env[TEST_FAKE_LLM_CHUNK_DELAY_MS_ENV];
    // 출처: #132091 — 미지정 0ms = 종래 동작(델타 몰아내기). 양수면 델타 사이에 실시간 간격만큼 쉰다.
    const chunkDelayMs = rawChunkDelay === undefined || rawChunkDelay.trim() === '' ? 0 : Number(rawChunkDelay);
    for (const [index, delta] of chunks.entries()) {
      if (index > 0 && chunkDelayMs > 0) await new Promise<void>((resolve) => setTimeout(resolve, chunkDelayMs));
      yield { type: 'text', delta };
    }
    // Explicit device telemetry, supplied by the test world rather than
    // estimated from the answer. Ordinary fake turns report no usage.
    const measured = process.env.ELANOUS_TEST_FAKE_LLM_MEASURED_USAGE;
    if (measured) {
      try {
        const usage = JSON.parse(measured) as { inputTokens?: unknown; outputTokens?: unknown };
        if (usage && typeof usage === 'object'
          && typeof usage.inputTokens === 'number' && typeof usage.outputTokens === 'number'
          && Number.isSafeInteger(usage.inputTokens) && Number.isSafeInteger(usage.outputTokens)
          && usage.inputTokens >= 0 && usage.outputTokens >= 0) {
          yield { type: 'usage', usage: { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens } };
        }
      } catch { /* a malformed device value cannot become measured usage */ }
    }
  },
};

/** LLM execution policy for a simulation world. Real calls must go through the
 * shared, already-configured provider supplied by the caller (the same
 * credential slot used by ordinary LLM traffic); this module never reads or
 * stores credentials itself. */
export type SimLlmMode = 'fake' | 'replay' | 'real' | 'auto';
export type SimOutboundBoundary = 'llm' | 'github' | 'shell' | 'network' | (string & {});

export interface SimLlmBudget {
  /** Total real LLM calls allowed for the whole simulation run. */
  maxCalls: number;
  /** Wall-clock limit for all real LLM calls in this router, in milliseconds. */
  maxWallMs: number;
}

export interface SimWorldLlmConfig {
  mode: SimLlmMode;
  nodeModes?: Readonly<Record<string, SimLlmMode>>;
  outboundAllowlist?: readonly SimOutboundBoundary[];
  budget?: SimLlmBudget;
}

export interface SimLlmRouterOptions {
  mode: SimLlmMode;
  /** A node's mode takes precedence over the world's mode. */
  nodeModes?: Readonly<Record<string, SimLlmMode>>;
  /** Exact request-key to response-event cassette. This Map is populated by
   * auto/real misses and can be persisted by the world runner. */
  recordings?: Map<string, readonly LLMStreamEvent[]>;
  /** World-owned cassette file. Its parent is the isolated simulation state root. */
  recordingFile?: string;
  /** Shared credential slot selected by the normal application LLM config. */
  sharedCredentialProvider?: LLMProvider;
  /** Explicit simulation egress allowlist. Only the LLM boundary is eligible. */
  outboundAllowlist?: readonly SimOutboundBoundary[];
  /** Required before the router can make any real call. Budgets are shared
   * across every node-specific provider returned by this router. */
  budget?: SimLlmBudget;
  /** Test seam. Defaults to the deterministic, network-free provider above. */
  fakeProvider?: LLMProvider;
  /** Monotonic clock seam for deterministic budget checks. */
  now?: () => number;
  /** Wall clock seam for cassette expiry; defaults to current time. */
  wallNow?: () => Date;
  /** Cassette lifetime. Source: H3 cassette policy (30 days, OP #95544). */
  recordingTtlMs?: number;
}

export interface SimWorldLlmRuntimeOptions {
  sharedCredentialProvider?: LLMProvider;
  fakeProvider?: LLMProvider;
  recordingFile?: string;
  now?: () => number;
}

export interface SimLlmReceipt {
  requestHash: string;
  source: 'live' | 'replayed' | 'fake';
  realRunEvidence: boolean;
}

export interface SimLlmRouter {
  readonly receipts: readonly SimLlmReceipt[];
  forChild(): SimLlmRouter;
  childEnvironment(): Record<string, string>;
  forNode(nodeId: string): LLMProvider;
  readonly recordings: Map<string, readonly LLMStreamEvent[]>;
  readonly recordingIds: Set<string>;
  budgetSnapshot(): { calls: number; elapsedMs: number; maxCalls?: number; maxWallMs?: number };
}

/** A simulation blocks all outbound boundaries by default. The only possible
 * exception is the explicitly allowlisted LLM broker; no generic network
 * request can use this exception. */
export function simOutboundAllowed(boundary: SimOutboundBoundary, allowlist: readonly SimOutboundBoundary[] = []): boolean {
  return boundary === 'llm' && allowlist.includes('llm');
}

export function computeLlmRecordingKey(nodeId: string, messages: readonly LLMMessage[], opts?: LLMOpts): string {
  return recordingKey(nodeId, messages, opts);
}

export function computeLlmCassetteContentId(key: string, events: readonly LLMStreamEvent[]): string {
  return cassetteContentId(key, events);
}

function recordingKey(nodeId: string, messages: readonly LLMMessage[], opts?: LLMOpts): string {
  // Do not put prompts, credentials, or raw user content in the cassette key.
  // Its one-way digest lets the world find an exact replay without storing the
  // request itself in the recording.
  const request = JSON.stringify({
    nodeId,
    messages,
    model: opts?.model,
    temperature: opts?.temperature,
    maxTokens: opts?.maxTokens,
    tools: opts?.tools,
    firstTurnTools: opts?.firstTurnTools,
    toolChoice: opts?.toolChoice,
    serverTools: opts?.serverTools,
  });
  return createHash('sha256').update(request).digest('hex');
}

function cassetteContentId(key: string, events: readonly LLMStreamEvent[]): string {
  return createHash('sha256').update(key).update('\0').update(JSON.stringify(events)).digest('hex');
}

function scrubRecordedValue(value: unknown, key = ''): unknown {
  if (/^(?:token|cookie|passwd|encrypted_content)$|authorization|api[-_]?key|access[-_]?token|refresh[-_]?token|password|secret|credential/i.test(key)) return '[REDACTED]';
  if (typeof value === 'string') {
    return redactSecretText(value
      .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED]')
      .replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{12,}|AIza[A-Za-z0-9_-]{20,})\b/g, '[REDACTED]')
      .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[REDACTED_EMAIL]')
      .replace(/\/(?:Users|home)\/[^\s/:]+/g, '/[REDACTED_HOME]')
      .replace(/\b(password|api[_-]?key|access[_-]?token|refresh[_-]?token|secret)\s*[:=]\s*[^\s,;]+/gi, '$1=[REDACTED]')
      .replace(/("(?:password|secret|token|api[_-]?key)"\s*:\s*)"(?:\\.|[^"\\])*"/gi, '$1"[REDACTED]"'));
  }
  if (Array.isArray(value)) return value.map((item) => scrubRecordedValue(item));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([childKey, child]) => [childKey, scrubRecordedValue(child, childKey)]));
  }
  return value;
}

function scrubRecordedEvents(events: readonly LLMStreamEvent[]): LLMStreamEvent[] {
  // Usage and phase events can arrive between the two halves of a token.
  const joined = events.map(event => event.type === 'text' ? event.delta : '').join('');
  const scrubbed = scrubRecordedValue(joined) as string;
  let emitted = false;
  return events.flatMap((event): LLMStreamEvent[] => {
    if (event.type !== 'text') return [scrubRecordedValue(event) as LLMStreamEvent];
    if (joined === scrubbed) return [{ type: 'text', delta: event.delta, ...(event.phase && { phase: event.phase }) }];
    if (emitted) return [];
    emitted = true;
    return [{ type: 'text', delta: scrubbed }];
  });
}

const DEFAULT_CASSETTE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // Source: H3 cassette policy (30 days, OP #95544).

function readRecordingFile(path: string): { recordings: Map<string, readonly LLMStreamEvent[]>; expires: Map<string, number> } {
  const recordings = new Map<string, readonly LLMStreamEvent[]>();
  const expires = new Map<string, number>();
  const addRecording = (key: string, events: unknown) => {
    if (!/^[a-f0-9]{64}$/.test(key) || !Array.isArray(events)
      || events.some((event) => !event || typeof event !== 'object' || !('type' in event))) {
      throw new Error('simulation LLM cassette file contains an invalid recording');
    }
    recordings.set(key, events as LLMStreamEvent[]);
  };
  const addSnapshot = (parsed: unknown) => {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)
      || !('version' in parsed) || parsed.version !== 1 || !('recordings' in parsed)
      || !parsed.recordings || typeof parsed.recordings !== 'object' || Array.isArray(parsed.recordings)) {
      throw new Error('simulation LLM cassette file has an unsupported format');
    }
    for (const [key, events] of Object.entries(parsed.recordings)) {
      addRecording(key, events);
      expires.set(key, statSync(path).mtimeMs + DEFAULT_CASSETTE_TTL_MS);
    }
  };
  if (existsSync(path)) {
    const source = readFileSync(path, 'utf8');
    if (source.trim()) {
      let parsed: unknown;
      try { parsed = JSON.parse(source); }
      catch { throw new Error('simulation LLM cassette file is not valid JSON'); }
      addSnapshot(parsed);
    }
  }
  const entriesPath = `${path}.records`;
  if (!existsSync(entriesPath)) return { recordings, expires };
  for (const filename of readdirSync(entriesPath).filter((name) => name.endsWith('.json')).sort()) {
    const key = filename.slice(0, -'.json'.length);
    let parsed: unknown;
    try { parsed = JSON.parse(readFileSync(join(entriesPath, filename), 'utf8')); }
    catch { throw new Error(`simulation LLM cassette entry is invalid: ${filename}`); }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !('version' in parsed) || (parsed.version !== 2 && parsed.version !== 3)
      || !('key' in parsed) || parsed.key !== key || !('events' in parsed)) {
      throw new Error(`simulation LLM cassette entry has an unsupported format: ${filename}`);
    }
    if (parsed.version === 3) {
      const entry = parsed as { recordedAt?: unknown; expiresAt?: unknown; provenance?: unknown };
      const recordedAt = typeof entry.recordedAt === 'string' ? Date.parse(entry.recordedAt) : Number.NaN;
      const expiresAt = typeof entry.expiresAt === 'string' ? Date.parse(entry.expiresAt) : Number.NaN;
      if (!Number.isFinite(recordedAt) || !Number.isFinite(expiresAt) || expiresAt <= recordedAt
        || !entry.provenance || typeof entry.provenance !== 'object' || (entry.provenance as { source?: unknown }).source !== 'replay') {
        throw new Error(`simulation LLM cassette entry has invalid expiry or provenance metadata: ${filename}`);
      }
    }
    addRecording(key, parsed.events);
    const metadata = parsed as { expiresAt?: unknown };
    if (metadata.expiresAt !== undefined && typeof metadata.expiresAt === 'string') {
      const expiresAt = Date.parse(metadata.expiresAt);
      if (Number.isFinite(expiresAt)) expires.set(key, expiresAt);
    } else {
      expires.set(key, statSync(join(entriesPath, filename)).mtimeMs + DEFAULT_CASSETTE_TTL_MS);
    }
  }
  return { recordings, expires };
}

function persistRecordingFile(path: string, recordings: ReadonlyMap<string, readonly LLMStreamEvent[]>, recordedAt: string, expiresAt: string, model: string): void {
  const directory = dirname(path);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  // Keep legacy v1 cassette JSON immutable; each new entry gets an atomic, independent sidecar file.
  writeFileSync(path, '', { flag: 'a', mode: 0o600 });
  const entriesPath = `${path}.records`;
  mkdirSync(entriesPath, { recursive: true, mode: 0o700 });
  for (const [key, events] of recordings) {
    const entryPath = join(entriesPath, `${key}.json`);
    const temporary = `${entryPath}.${randomUUID()}.tmp`;
    // Source: H3 cassette provenance and expiry contract; sidecar is atomically replaced.
    const usage = events.filter(event => event.type === 'usage').map(event => event.usage);
    writeFileSync(temporary, JSON.stringify({ version: 3, key, model: scrubRecordedValue(usage.at(-1)?.model ?? model), usage,
      events, recordedAt, expiresAt, recordingId: cassetteContentId(key, events), provenance: { source: 'replay' } }), { mode: 0o600 });
    renameSync(temporary, entryPath);
  }
}

/** Parse the world-facing declaration without accepting arbitrary real-world egress. */
export function parseSimWorldLlmConfig(value: unknown): SimWorldLlmConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('world.llm must be an object');
  const row = value as Record<string, unknown>;
  const unknown = Object.keys(row).find((key) => !['mode', 'nodes', 'nodeModes', 'outboundAllowlist', 'budget'].includes(key));
  if (unknown) throw new Error(`world.llm.${unknown} is not a supported field`);
  if (row.nodes !== undefined && row.nodeModes !== undefined) throw new Error('world.llm may declare nodes or nodeModes, not both');
  const validMode = (mode: unknown, path: string): SimLlmMode => {
    if (mode !== 'fake' && mode !== 'replay' && mode !== 'real' && mode !== 'auto') throw new Error(`${path} must be fake, replay, real, or auto`);
    return mode;
  };
  const mode = validMode(row.mode, 'world.llm.mode');
  let nodeModes: Record<string, SimLlmMode> | undefined;
  const declaredNodes = row.nodes ?? row.nodeModes;
  if (declaredNodes !== undefined) {
    if (!declaredNodes || typeof declaredNodes !== 'object' || Array.isArray(declaredNodes)) throw new Error('world.llm.nodes must be an object');
    nodeModes = Object.fromEntries(Object.entries(declaredNodes).map(([node, nodeMode]) => {
      if (!node.trim()) throw new Error('world.llm.nodes keys must be non-empty node ids');
      return [node, validMode(nodeMode, `world.llm.nodes.${node}`)];
    }));
  }
  let outboundAllowlist: SimOutboundBoundary[] | undefined;
  if (row.outboundAllowlist !== undefined) {
    if (!Array.isArray(row.outboundAllowlist) || row.outboundAllowlist.some((entry) => entry !== 'llm')
      || new Set(row.outboundAllowlist).size !== row.outboundAllowlist.length) {
      throw new Error('world.llm.outboundAllowlist may contain only llm');
    }
    outboundAllowlist = row.outboundAllowlist as 'llm'[];
  }
  let budget: SimLlmBudget | undefined;
  if (row.budget !== undefined) {
    if (!row.budget || typeof row.budget !== 'object' || Array.isArray(row.budget)) throw new Error('world.llm.budget must be an object');
    const budgetRow = row.budget as Record<string, unknown>;
    if (Object.keys(budgetRow).some((key) => key !== 'maxCalls' && key !== 'maxWallMs')
      || !validateBudget({ maxCalls: budgetRow.maxCalls as number, maxWallMs: budgetRow.maxWallMs as number })) {
      throw new Error('world.llm.budget requires positive maxCalls and maxWallMs');
    }
    budget = { maxCalls: budgetRow.maxCalls as number, maxWallMs: budgetRow.maxWallMs as number };
  }
  if ((mode === 'real' || mode === 'auto' || Object.values(nodeModes ?? {}).some((nodeMode) => nodeMode === 'real' || nodeMode === 'auto'))
    && (!budget || !outboundAllowlist?.includes('llm'))) {
    throw new Error('world.llm real/auto modes require an llm outbound allowlist and call/wall budget');
  }
  return { mode, ...(nodeModes ? { nodeModes } : {}), ...(outboundAllowlist ? { outboundAllowlist } : {}), ...(budget ? { budget } : {}) };
}

/** World-device constructor shared by the world runner and its isolated integration tests. */
export function createSimWorldLlm(config: SimWorldLlmConfig, runtime: SimWorldLlmRuntimeOptions = {}): SimLlmRouter {
  return createSimLlmRouter({ ...config, ...runtime });
}

function validateBudget(budget: SimLlmBudget | undefined): budget is SimLlmBudget {
  return !!budget && Number.isSafeInteger(budget.maxCalls) && budget.maxCalls > 0
    && Number.isFinite(budget.maxWallMs) && budget.maxWallMs > 0;
}

/** Build the four-mode LLM adapter used by simulated graph/world nodes.
 *
 * `fake` always uses the local deterministic provider. `replay` fails closed
 * on a cassette miss. `real` always calls the shared provider. `auto` replays
 * an exact cassette hit and otherwise calls the shared provider and records
 * its response. All real calls require the LLM-only egress allowlist and a
 * run-wide call/wall budget. Tests should pass a fake provider as the shared
 * provider; no test needs or should make a real model request.
 */
export function createSimLlmRouter(options: SimLlmRouterOptions): SimLlmRouter {
  return openSimRouter(options, process.env);
}

function openSimRouter(options: SimLlmRouterOptions, env: NodeJS.ProcessEnv): SimLlmRouter {
  if (!['fake', 'replay', 'real', 'auto'].includes(options.mode)) throw new Error(`unknown simulation LLM mode: ${String(options.mode)}`);
  for (const [nodeId, mode] of Object.entries(options.nodeModes ?? {})) {
    if (!nodeId.trim() || !['fake', 'replay', 'real', 'auto'].includes(mode)) throw new Error(`invalid simulation LLM node override: ${nodeId}`);
  }
  const wallNow = options.wallNow ?? (() => new Date());
  const now = options.now ?? (() => performance.now());
  const runBudget = llmRun(options.recordingFile, options.budget, now, env);
  const { budget, calls, elapsed: elapsedMs, childEnvironment } = runBudget;
  const loaded = options.recordingFile ? readRecordingFile(options.recordingFile) : { recordings: new Map<string, readonly LLMStreamEvent[]>(), expires: new Map<string, number>() };
  const recordings = options.recordings ?? loaded.recordings;
  const expires = loaded.expires;
  const recordingIds = new Set<string>();
  const fakeProvider = options.fakeProvider ?? testFakeLlmProvider;
  const receipts: SimLlmReceipt[] = [];
  function receipt(requestHash: string, source: SimLlmReceipt['source']) {
    receipts.push({ requestHash, source, realRunEvidence: source === 'live' });
  }

  const budgetSnapshot = () => ({ calls: calls(), elapsedMs: elapsedMs(),
    ...(budget ? { maxCalls: budget.maxCalls, maxWallMs: budget.maxWallMs } : {}) });
  const canCallReal = () => simOutboundAllowed('llm', options.outboundAllowlist)
    && !!options.sharedCredentialProvider?.available()
    && validateBudget(budget)
    && calls() < budget.maxCalls
    && elapsedMs() < budget.maxWallMs;

  function providerForNode(nodeId: string): LLMProvider {
    if (!nodeId.trim()) throw new Error('simulation LLM node id must be non-empty');
    const mode = options.nodeModes && Object.hasOwn(options.nodeModes, nodeId) ? options.nodeModes[nodeId]! : options.mode;
    const cassetteKey = (messages: LLMMessage[], opts?: LLMOpts) => recordingKey(nodeId, messages, opts);
    const replay = (key: string) => {
      const saved = recordings.get(key);
      const expiresAt = expires.get(key);
      return saved && (expiresAt === undefined || expiresAt > wallNow().getTime()) ? saved : undefined;
    };

    async function* run(messages: LLMMessage[], opts?: LLMOpts): AsyncGenerator<LLMStreamEvent, void, unknown> {
      const key = cassetteKey(messages, opts);
      const saved = replay(key);
      if (mode === 'replay' || (mode === 'auto' && saved)) {
        if (!saved) throw new Error(`simulation LLM cassette miss or expired for node ${nodeId}`);
        recordingIds.add(cassetteContentId(key, saved));
        debug.log('llm.cassette', 'response replayed', { source: 'replay', recordingId: key, nodeId });
        yield* saved;
        receipt(key, 'replayed');
        return;
      }
      const shared = options.sharedCredentialProvider;
      const offline = mode === 'fake' ? fakeProvider
        : shared?.name === TEST_FAKE_LLM_PROVIDER_NAME || shared === fakeProvider ? shared : undefined;
      if (offline) {
        const stream = offline.streamChat?.(messages, opts)
          ?? (async function* () { for await (const delta of offline.chat(messages, opts)) yield { type: 'text', delta } as const; })();
        yield* stream;
        receipt(key, 'fake');
        return;
      }
      const cassetteForComparison = mode === 'real' ? recordings.get(key) : undefined;

      if (!simOutboundAllowed('llm', options.outboundAllowlist)) throw new Error('simulation outbound blocked: llm is not allowlisted');
      debug.log('llm.cassette', cassetteForComparison ? 'real response compared' : 'real response requested', {
        source: 'real', ...(cassetteForComparison ? { comparedRecordingId: cassetteContentId(key, cassetteForComparison) } : {}), nodeId,
      });
      if (shared?.name.startsWith('sim-llm:')) throw new Error('A simulation router cannot supply live evidence');
      if (!options.sharedCredentialProvider?.available()) throw new Error('simulation real LLM requires the shared credential provider');
      if (!validateBudget(budget)) throw new Error('simulation real LLM requires a positive call and wall-time budget');
      if (calls() >= budget.maxCalls) throw new Error('simulation real LLM call budget exceeded');
      if (opts?.signal?.aborted) throw new Error('simulation real LLM call aborted before dispatch');
      const elapsed = elapsedMs();
      const remainingMs = budget.maxWallMs - elapsed;
      if (remainingMs <= 0) throw new Error('simulation real LLM wall-time budget exceeded');
      runBudget.claim();

      const controller = new AbortController();
      const inheritedSignal = opts?.signal;
      const onAbort = () => controller.abort(inheritedSignal?.reason);
      if (inheritedSignal?.aborted) onAbort();
      else inheritedSignal?.addEventListener('abort', onAbort, { once: true });
      let timeoutFailure: ((error: Error) => void) | undefined;
      const timeout = new Promise<never>((_resolve, reject) => { timeoutFailure = reject; });
      // The provider may yield a chunk and then wait while the consumer processes it.
      // Keep the later deadline rejection observed even while no iterator.next() is active.
      void timeout.catch(() => undefined);
      const timer = setTimeout(() => {
        controller.abort(new Error('simulation real LLM wall-time budget exceeded'));
        timeoutFailure?.(new Error('simulation real LLM wall-time budget exceeded'));
      }, remainingMs);
      let abortFailure: ((error: Error) => void) | undefined;
      const aborted = new Promise<never>((_resolve, reject) => { abortFailure = reject; });
      void aborted.catch(() => undefined);
      const onInheritedAbort = () => abortFailure?.(new Error('simulation real LLM call aborted; cassette not recorded'));
      inheritedSignal?.addEventListener('abort', onInheritedAbort, { once: true });
      const provider = options.sharedCredentialProvider;
      const events: LLMStreamEvent[] = [];
      let iterator: AsyncIterator<LLMStreamEvent> | undefined;
      let iteratorDone = false;
      try {
        const realStream = provider.streamChat?.(messages, { ...opts, signal: controller.signal })
          ?? (async function* () { for await (const delta of provider.chat(messages, { ...opts, signal: controller.signal })) yield { type: 'text', delta } as const; })();
        iterator = realStream[Symbol.asyncIterator]();
        while (true) {
          const next = await Promise.race([iterator.next(), timeout, aborted]);
          if (next.done) { iteratorDone = true; break; }
          const event = next.value;
          if (inheritedSignal?.aborted) throw new Error('simulation real LLM call aborted; cassette not recorded');
          if (controller.signal.aborted || elapsedMs() >= budget.maxWallMs) {
            throw new Error('simulation real LLM wall-time budget exceeded');
          }
          events.push(event);
          yield event;
        }
        if (inheritedSignal?.aborted) throw new Error('simulation real LLM call aborted; cassette not recorded');
        if (controller.signal.aborted || elapsedMs() >= budget.maxWallMs) {
          throw new Error('simulation real LLM wall-time budget exceeded');
        }
        const sanitized = scrubRecordedEvents(events);
        if (mode === 'real' && cassetteForComparison) {
          compareLlmCassetteRecording(cassetteContentId(key, cassetteForComparison), [...cassetteForComparison], sanitized, undefined, key);
        }
        const recordedAt = wallNow();
        const expiry = new Date(recordedAt.getTime() + (options.recordingTtlMs ?? DEFAULT_CASSETTE_TTL_MS));
        if (options.recordingFile) persistRecordingFile(options.recordingFile, new Map([[key, sanitized]]), recordedAt.toISOString(), expiry.toISOString(), opts?.model ?? provider.defaultModel);
        recordings.set(key, sanitized);
        expires.set(key, expiry.getTime());
        receipt(key, 'live');
      } finally {
        clearTimeout(timer);
        inheritedSignal?.removeEventListener('abort', onInheritedAbort);
        inheritedSignal?.removeEventListener('abort', onAbort);
        if (!iteratorDone && iterator?.return) void Promise.resolve(iterator.return()).catch(() => undefined);
      }
    }

    const nodeProvider: LLMProvider = {
      name: `sim-llm:${nodeId}:${mode}`,
      defaultModel: mode === 'fake' ? fakeProvider.defaultModel : options.sharedCredentialProvider?.defaultModel ?? fakeProvider.defaultModel,
      available: () => mode === 'fake' || mode === 'replay' || (mode === 'auto' && (recordings.size > 0 || canCallReal()))
        || (mode === 'real' && canCallReal()),
      async *chat(messages, opts) {
        for await (const event of run(messages, opts)) if (event.type === 'text') yield event.delta;
      },
      streamChat: run,
    };
    if (mode === 'fake') fakeRouterProviders.add(nodeProvider);
    return nodeProvider;
  }

  function forChild() {
    // Same provider port and universe as a separately launched child.
    return openSimRouter(options, childEnvironment() as NodeJS.ProcessEnv);
  }
  return { forNode: providerForNode, forChild, recordings, recordingIds, budgetSnapshot, receipts, childEnvironment };
}
