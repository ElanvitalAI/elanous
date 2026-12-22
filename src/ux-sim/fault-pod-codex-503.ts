// 결함 주입 심 «Pod 자식 공급자 폴백» ── codex 503/401 이 현재 기본 체인에서 어떻게 끝나는지 프로세스 안(S1)에서 재현한다.
//
// 🚨 왜 이것이 있나 (POD-CHILD-PROVIDER-FALLBACK · 2026-10-21)
// 폴백 코드 #29340(e9553897) 은 main 에 착지했지만 E4 증거(10-19 격리 msb1 Pod · fake HTTP 503 → GLM)는
// scratch 장치라 새 초록 규칙의 장치 조건 ①(main 착지 · 자기 시험)을 못 채웠다. 이 심이 그 완료 경계를
// 상주 시험으로 만든다 — GLM 금지 뒤 기본 체인(codex-rotate → grok)은 두 오류 모두 no-fallback 이다.
//
// ⛔ 흉내 내지 않는다 — 진짜 `streamLLMWithTools`(Pod 자식이 도는 도구 경로) ⊕ 진짜 재시도 정책
// (`fetchApiWithRetry` 의 503 streak → `OverloadFailoverError` 전환) ⊕ 정책 기본 체인을 그대로 부른다.
// bun test의 fake 기본값은 이 격리된 HTTP 주입 경로만 명시 real 모드로 우회한다.
// 주입은 HTTP 경계 하나뿐: codex 쪽은 스크립트된 503/401 · 금지된 zai 엔드포인트는 실패 트랩(kubectl·네트워크·Pod 없음).
// Source: `src/oauth/fallback-chain.ts` DEFAULT_FALLBACK_CHAIN; 대표 2026-11-01 GLM fallback prohibition.
// 심이 주는 Pod 사실 하나: codex 자식 Pod 엔 grok 자격이 없다(호스트 grok auth.json 이 섞이지 않게).
// 관측 = 결과 provider · llm.retry 관측 · llm.router 이벤트 · 영수증(명령 ⊕ injectionId ⊕ 결과) · 층 L1.

import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { _resetKeyCacheForTests } from '../config.js';
import { debug } from '../debug/log.js';
import { PROVIDERS, streamLLMWithTools } from '../llm.js';
import { CODEX_OWNER_MIRROR_RELATIVE_PATH } from '../oauth/codex-owner-mirror.js';
import { ZAI_CODING_PLAN_URL } from '../llm/zai-coding-plan.js';
import { DEFAULT_FALLBACK_CHAIN, type FallbackStep } from '../oauth/fallback-chain.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { setUserConfigOverlay } from '../user-config.js';
import { testFakeLlmProvider } from './fake-llm.js';

/** 이 심의 사다리 층 — event-monkey(L0)가 원장·logs.db 에 줄을 싣는 데 대해, 이 심은 진짜 LLM 폴백 경로를 프로세스 안에서 돈다. */
export const POD_CODEX_503_LEVEL = 'L1' as const;

/** 격리 시험 환경에서 지우는 자격 키 — 폴백 사다리의 다른 칸이 우연히 «사용 가능»해지지 않게 한다(zai 칸만 심이 채운다). */
const ISOLATED_LLM_ENV_KEYS = [
  'OPENAI_API_KEY', 'XAI_API_KEY', 'GROK_API_KEY', 'GROK_CODE_XAI_API_KEY', 'ANTHROPIC_API_KEY',
  'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'LOCAL_LLM_URL', 'OPENROUTER_API_KEY', 'OPENGATEWAY_API_KEY', 'ZAI_API_KEY',
] as const;

/** 주입할 codex 결함 — 503 server_is_overloaded(폴백 사다리를 탄다) · 401(폴백 자격 없음 → 폴백 없음). */
export type PodCodex503Fault = 'overload-503' | 'auth-401';

export const POD_CODEX_503_FAULT_RESPONSES: Readonly<Record<PodCodex503Fault, { status: number; body: string }>> = {
  'overload-503': { status: 503, body: '{"error":{"message":"server_is_overloaded"}}' },
  'auth-401': { status: 401, body: '{"error":{"message":"invalid_api_key"}}' },
} as const;

export interface PodCodex503Scenario {
  /** 주입할 결함(기본 'overload-503' — 칸의 결함). */
  readonly fault: PodCodex503Fault;
  /** 금지된 GLM 공급자가 실수로 후보에 들어오면 잡도록 넣는 테스트 전용 ZAI 키. */
  readonly zaiCredentialAvailable?: boolean;
  /** 결과·영수증 귀속 검증용 성공 Grok 반례. */
  readonly grokFallbackResponds?: boolean;
  /** 이벤트 없는 직접 성공의 provider 귀속 검증용 Codex SSE 응답. */
  readonly codexResponds?: boolean;
  /** 주입 식별자 — 영수증에 실린다(기본 `inj-<uuid>`). */
  readonly injectionId?: string;
}

export function podCodex503Scenario(overrides: Partial<PodCodex503Scenario> = {}): Required<PodCodex503Scenario> {
  return { fault: 'overload-503', zaiCredentialAvailable: false, grokFallbackResponds: false, codexResponds: false, injectionId: `inj-${randomUUID()}`, ...overrides };
}

/** 관측 행 — debug.log 를 가로챈 원본(category ⊕ event ⊕ data). */
export interface PodCodex503ObservedRow {
  readonly category: string;
  readonly event: string;
  readonly data: Record<string, unknown>;
}

export interface PodCodex503Observation {
  readonly level: typeof POD_CODEX_503_LEVEL;
  readonly injectionId: string;
  readonly fault: PodCodex503Fault;
  readonly faultStatus: number;
  /** 정책 폴백 사다리 — `DEFAULT_FALLBACK_CHAIN`이며 GLM/ZAI는 포함하지 않는다. */
  readonly chain: readonly FallbackStep[];
  /** 관측 결과는 실행 응답·fallback 이벤트에서 산출한다. */
  readonly result: 'no-fallback' | 'fallback-response' | 'fallback-failed' | 'unexpected-response' | 'prohibited-zai-attempt';
  readonly resultProvider: string | null;
  readonly answer: string | null;
  readonly error: string | null;
  /** 금지된 경로를 호출하려 한 횟수(반드시 0). */
  readonly forbiddenZaiAttempts: number;
  readonly scriptedResponses: number;
  /** llm.retry 관측 — 재시도·전환 판정 원본(retry · switch-provider · abort). */
  readonly retryRows: readonly PodCodex503ObservedRow[];
  /** llm.router 이벤트 — overload-failover · 후보 스캔. */
  readonly events: readonly PodCodex503ObservedRow[];
  /** zai.coding-plan 관측 — 금지된 경로가 요청되지 않았는지 확인한다. */
  readonly zaiRows: readonly PodCodex503ObservedRow[];
}

/** 완료 경계 증거 명령 — 칸 문면이 지정한 이 장치의 재는 명령. */
export const POD_CODEX_503_EVIDENCE_COMMAND = 'bun test src/ux-sim/fault-pod-codex-503.test.ts';

/** 영수증 = 명령 ⊕ injectionId ⊕ 결과 ⊕ 실제 공급자·답(없으면 -). */
export function podCodex503Receipt(observation: Pick<PodCodex503Observation, 'injectionId' | 'result' | 'resultProvider' | 'answer'>): string {
  return `영수증: ${POD_CODEX_503_EVIDENCE_COMMAND} ⊕ ${observation.injectionId} ⊕ ${observation.result} ⊕ provider=${observation.resultProvider ?? '-'} ⊕ answer=${observation.answer ?? '-'}`;
}

/** 한 화면 — 층 · injectionId · 결과 · 사다리 · 관측 · 영수증. */
export function renderPodCodex503(observation: PodCodex503Observation): string[] {
  const outcome = observation.answer !== null
    ? `  결과 provider: ${observation.resultProvider ?? '-'} · 답: ${observation.answer}`
    : `  결과 provider: ${observation.resultProvider ?? '-'} · 오류: ${observation.error ?? '-'}`;
  return [
    `pod-codex-503 · 층 ${observation.level} · 주입 ${observation.injectionId} · 결함 ${observation.fault} · 결과 ${observation.result}`,
    `  사다리(DEFAULT_FALLBACK_CHAIN): ${observation.chain.join(' → ')}`,
    `  주입 응답 ${observation.faultStatus} × ${observation.scriptedResponses}회 · 금지된 zai 호출 ${observation.forbiddenZaiAttempts}회`,
    outcome,
    ...observation.retryRows.map((row) => `  llm.retry ${row.event} ${JSON.stringify(row.data)}`),
    ...observation.events.map((row) => `  llm.router ${row.event} ${JSON.stringify(row.data)}`),
    ...observation.zaiRows.map((row) => `  zai.coding-plan ${row.event} ${JSON.stringify(row.data)}`),
    podCodex503Receipt(observation),
  ];
}

/** 결함 주입 본체 — 생산 `streamLLMWithTools`(도구 경로 · Pod 자식이 도는 그 경로)를 그대로 부른다. */
export async function simPodCodex503(scenario: PodCodex503Scenario = podCodex503Scenario()): Promise<PodCodex503Observation> {
  const injectionId = scenario.injectionId ?? `inj-${randomUUID()}`;
  const fault: PodCodex503Fault = scenario.fault;
  const scripted = POD_CODEX_503_FAULT_RESPONSES[fault];
  const chain: readonly FallbackStep[] = [...DEFAULT_FALLBACK_CHAIN];
  const savedEnv = { ...process.env };
  const savedConfigDirOverride = getElanousConfigDirOverride();
  const savedGrok = PROVIDERS.grok;
  const savedFetch = globalThis.fetch;
  const savedLog = debug.log;
  const home = mkdtempSync(join(tmpdir(), 'fault-pod-codex-503-'));
  const rows: PodCodex503ObservedRow[] = [];
  let forbiddenZaiAttempts = 0;
  let scriptedResponses = 0;
  try {
    process.env.HOME = home;
    process.env.XDG_CONFIG_HOME = join(home, '.config');
    delete process.env.CODEX_HOME;
    // zai 한도 원장·quota 신호(quotaSignalDir)가 운영 ~/.elanous/budget 이 아니라 임시 뿌리로 간다.
    const stateDir = join(home, 'state');
    process.env.ELANOUS_STATE_DIR = stateDir;
    setElanousConfigDir(stateDir);
    // Production Codex now reads a refresh-less owner mirror before HTTP. Supply a synthetic,
    // isolated mirror so this device reaches its injected 503/401 boundary rather than failing
    // early with missing-file. Source: readCodexOwnerAccessMirror rejects expiry within 120s;
    // this synthetic token remains valid for 3,600s so the synchronous simulation cannot expire mid-run.
    const ownerMirrorPath = join(stateDir, CODEX_OWNER_MIRROR_RELATIVE_PATH);
    process.env.ELANOUS_REMOTE_CODEX_ACCESS_ONLY = '1';
    process.env.ELANOUS_REMOTE_CODEX_MIRROR_PATH = ownerMirrorPath;
    mkdirSync(dirname(ownerMirrorPath), { recursive: true });
    const expirySeconds = Math.floor(Date.now() / 1000) + 3600;
    const accessToken = `header.${Buffer.from(JSON.stringify({ exp: expirySeconds })).toString('base64url')}.signature`;
    writeFileSync(ownerMirrorPath, JSON.stringify({
      auth_mode: 'chatgpt',
      tokens: { access_token: accessToken, refresh_token: '', account_id: 'sim-codex-account' },
    }), { mode: 0o600 });
    // Fake LLM은 기본 test universe 안전장치다. 이 sim은 가짜 HTTP 경계에서만 production retry를 검증한다.
    process.env.ELANOUS_LLM_MODE = 'real';
    process.env.ELANOUS_SUBSTRATE = 'pod';
    process.env.ELANOUS_REMOTE_CODEX_ACCESS_ONLY = '1';
    process.env.ELANOUS_REMOTE_CODEX_MIRROR_PATH = ownerMirrorPath;
    for (const key of ISOLATED_LLM_ENV_KEYS) delete process.env[key];
    if (scenario.zaiCredentialAvailable) process.env.ZAI_API_KEY = 'fake-zai-test-only';
    // 키 캐시 파일(os.homedir() 기준 · HOME 을 안 따른다)을 끄고 이미 기억된 값도 비운다 —
    // 그래야 호스트의 진짜 키가 이 심에 섞이지 않는다.
    process.env.ELANOUS_KEEP_ENV_KEYS = '1';
    _resetKeyCacheForTests();
    // codex 자식 Pod 에는 grok 자격이 실리지 않는다(podJobManifest 는 grok 자식에만 grokCredential 을 깐다).
    // grok 자격은 os.homedir() 의 auth.json 이라 HOME 격리로는 못 지운다 — 그 Pod 사실 하나만 심이 준다.
    PROVIDERS.grok = { ...savedGrok!, available: () => false };
    if (scenario.grokFallbackResponds) {
      PROVIDERS.grok = { ...testFakeLlmProvider, name: 'grok', available: () => true };
    }
    setUserConfigOverlay((config) => ({
      ...config,
      llm: { ...config.llm, provider: 'openai-codex', apiKey: 'fake-codex-test-only', fallbackChain: [...chain] },
    }));
    // 주입 = HTTP 경계 하나. Codex는 스크립트된 결함, 금지된 ZAI 요청은 카운트하고 실패시킨다.
    globalThis.fetch = Object.assign(
      async (input: string | URL | Request): Promise<Response> => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url === ZAI_CODING_PLAN_URL) {
          forbiddenZaiAttempts += 1;
          return new Response('zai fallback prohibited by the simulation policy', { status: 403 });
        }
        if (scenario.codexResponds) {
          return new Response('data: {"type":"response.output_text.delta","delta":"fake-codex-answer"}\n\ndata: {"type":"response.completed","response":{"id":"fake-codex-response","status":"completed","end_turn":true}}\n\ndata: [DONE]\n\n', {
            status: 200, headers: { 'content-type': 'text/event-stream' },
          });
        }
        scriptedResponses += 1;
        return new Response(scripted.body, { status: scripted.status });
      },
      { preconnect: (savedFetch as unknown as { preconnect?: unknown }).preconnect },
    ) as typeof fetch;
    debug.log = ((category: string, event: string, data: Record<string, unknown>): void => {
      rows.push({ category, event, data });
    }) as typeof debug.log;
    let answer: string | null = null;
    let error: string | null = null;
    try {
      answer = await streamLLMWithTools(
        [{ role: 'user', content: `pod-codex-503 ${injectionId}: go` }],
        { onText: () => {}, dispatchTool: async () => ({ ok: true }) },
        { tools: [{ name: 'pod_codex_503_probe', description: 'pod-codex-503 probe', parameters: {} }], maxTurns: 1 },
      );
    } catch (caught) {
      error = caught instanceof Error ? caught.message : String(caught);
    }
    const retryRows = rows.filter((row) => row.category === 'llm.retry');
    const events = rows.filter((row) => row.category === 'llm.router');
    const zaiRows = rows.filter((row) => row.category === 'zai.coding-plan');
    const successfulFailover = [...events].reverse().find((row) => row.event === 'overload-failover'
      && typeof (row.data as { fallbackProvider?: unknown }).fallbackProvider === 'string');
    const initialProvider = events.find((row) => row.event === 'streamLLMWithTools'
      && typeof (row.data as { provider?: unknown }).provider === 'string');
    const resultProvider = successfulFailover
      ? (successfulFailover.data as { fallbackProvider: string }).fallbackProvider
      : answer !== null && initialProvider
        ? (initialProvider.data as { provider: string }).provider
        : null;
    const result: PodCodex503Observation['result'] = forbiddenZaiAttempts > 0
      ? 'prohibited-zai-attempt'
      : successfulFailover ? answer !== null ? 'fallback-response' : 'fallback-failed'
      : answer !== null ? 'unexpected-response' : 'no-fallback';
    return {
      level: POD_CODEX_503_LEVEL,
      injectionId,
      fault,
      faultStatus: scripted.status,
      chain,
      result,
      resultProvider,
      answer,
      error,
      forbiddenZaiAttempts,
      scriptedResponses,
      retryRows,
      events,
      zaiRows,
    };
  } finally {
    debug.log = savedLog;
    globalThis.fetch = savedFetch;
    PROVIDERS.grok = savedGrok!;
    setUserConfigOverlay(null);
    if (savedConfigDirOverride !== undefined) setElanousConfigDir(savedConfigDirOverride);
    else resetElanousConfigDir();
    for (const key of Object.keys(process.env)) {
      if (!(key in savedEnv)) delete process.env[key];
    }
    Object.assign(process.env, savedEnv);
    _resetKeyCacheForTests();
    rmSync(home, { recursive: true, force: true });
  }
}
