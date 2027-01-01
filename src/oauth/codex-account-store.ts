// codex 계정을 elanous «정본 스토어»에 들이고 조회한다.
//
// ⛔⭐ 왜 필요한가: 공식 CLI 로 로그인하면 토큰은 «그 홈»에만 있다. elanous 는 정본을
//   `~/.elanous/auth.json` 에서 읽으므로, 들여오지 않으면 그 계정으로 «실행»할 수 없다
//   (조회는 되는데 실행은 안 되던 그 자리 · MANUAL-llm-provider-operations §3a).
// ⛔ 토큰 «값»은 어디에도 출력하지 않는다 — accountId 앞 8자만(R-LLM2).

import { testLiveActive } from '../cli/test-live-llm.js';
import { decidedAccountOrder, decidedCodexQuotaPolicy, decidedFallbackModel, decidedRotationThresholds } from '../kit/resource-facts/llm-decide.js';
import { CodexAccountRefusedError, assertCodexAccountAllowed, codexFleetHost, orderWithoutDefault, ownerMayUseDefault, unnamedDefaultRefusalOf } from '../kit/resource-facts/codex-account-refusal.js';
import { currentCodexAccountOverride, effectiveCodexAccountName } from './codex-account-override.js';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir, hostname } from 'node:os';
import { appendFileSync, mkdirSync, openSync, closeSync, unlinkSync, readFileSync, readdirSync, rmSync, realpathSync, writeFileSync, statSync, renameSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { codexAuthFileAccountId, consumeCodexResetCredits, listCodexResetCredits, type CodexResetCredit } from '../budget/codex-reset-credits.js';
import { codexCredentialRoot, readAvailabilityState, writeAvailabilityState } from '../budget/codex-reset-credit-state.js';
import {
  DEFAULT_CODEX_ACCOUNT, codexStoreKey, accountNameFromStoreKey, isValidAccountName, isCodexStoreKey,
  resolveCodexAccount, effectiveCodexHome, type CodexHomeSource, type CodexAccountResolution,
} from './codex-account.js';
import { authStorePath, defaultCodexHome, isUnderTestRunner, listProviders, loadTokens, saveTokens } from './store.js';
import { codexHealthCredential, isCodexUnauthorized } from './codex-account-health.js';
import { readFreshAvailabilityState, quotaSignalDir, readQuotaSignalUsedPercent, readQuotaSignalSnapshot, createQuotaSignalDecisionReader, type QuotaSignalReader, type QuotaSignalSnapshot } from '../budget/codex-reset-credit-state.js';
import { creditPaceStatus } from '../budget/codex-credit-pace.js';
import { noteCodexBillingDecision, type CodexCreditSpendReason } from './codex-billing-route.js';
import { loadLlmPolicy } from '../policy/llm-policy.js';
import { loadLlmAccountPack, type ProviderPolicy } from '../kit/resource-facts/llm-accounts.js';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { getUserConfig } from '../user-config/reader.js';
import {
  decideCodexRotation, observeRotation, applyRotation, readCodexAccountRotationConfig, rotatedChildEnv, creditCandidatesByBalance, CODEX_CREDIT_RESERVE_DEFAULT,
  codexAccountThresholdPercent,
  type RotationCandidate,
} from './codex-account-rotation.js';
import { codexCreditAccountAllowed, readCodexCreditAccounts, type CodexCreditAccounts } from './codex-credit-accounts.js';
import { codexPolicyAllowsCredits, codexPolicyAllowsFallback, resolveCodexQuotaPolicy, type CodexQuotaPolicy, type CodexQuotaPolicyFileValue, type ResolvedCodexQuotaPolicy } from './codex-quota-policy.js';
import { emitDecision } from '../live/detail-switch.js';
import { debug } from '../debug/log.js';
import {
  decideFallback, fallbackChainForProvider, effectiveFallbackChain, grokQuotaFromUsageSnapshot,
  type FallbackDecision, type FallbackInput, type FallbackStep, type RotationOutcome,
} from './fallback-chain.js';
import type { ClaudePtyMaturity } from './claude-pty-maturity.js';
import type { UsageOutcomesDeps } from '../budget/usage-outcomes.js';
import { resolveGrokCredential } from '../grok/credential.js';
import { codexAccountReadStorePath, codexOwnerMirrorAuthPath, isCodexTokenOwnerHost, readCodexOwnerAccessMirror } from './codex-owner-mirror.js';
import { getOpenRouterApiKey } from '../config.js';
import { zaiStandsBy } from '../llm/zai-coding-plan.js';
import { lookupOpenRouterModelSpec } from '../model-tier/llm-tier-map.js';
import { extractChatGPTClaims } from './jwt.js';
import { GLM_OPENROUTER_MODEL } from '../kit/resource-facts/glm-model.js';
import { sendOutbound } from '../domains/outbound-alert.js';

type CodexAccountOutboundSender = (text: string, kind?: string) => boolean;

const requireFromHere = createRequire(import.meta.url);

function defaultCodexAccountOutboundSender(text: string, kind?: string): boolean {
  return sendOutbound(text, kind);
}

let codexAccountOutboundSender: CodexAccountOutboundSender = defaultCodexAccountOutboundSender;

/** 테스트에서 기존 기본 outbound 경로를 가로챈다. */
export function _setCodexAccountOutboundSenderForTesting(sender: CodexAccountOutboundSender | null): void {
  codexAccountOutboundSender = sender ?? defaultCodexAccountOutboundSender;
}

/** ⛔⭐ 정적 import 로 읽는다 — 종전 `require()` 는 ESM 에서 «정의되지 않을 수 있고», 그러면
 *  fail-soft 가 삼켜 ***config false 가 영영 무시된다***(리뷰 should-fix: 노브가 no-op 이 된다).
 *  ⚠️ 순환 없음을 확인했다 — user-config 는 oauth 를 안 끌어온다. */
type RotationConfig = { llm?: { provider?: string; model?: string; codexCreditReserve?: unknown; codexCreditAccounts?: unknown; codexAccountRotation?: boolean; codexAccountAlerts?: boolean; codexAccountRotationThresholdPercent?: unknown; codexAccountRotationThresholdPercentByAccount?: Readonly<Record<string, unknown>>; codexAccountHostWeights?: Readonly<Record<string, Readonly<Record<string, number>>>>; codexCreditsAllowed?: boolean; codexResetAutoConsumePerDay?: number; codexQuotaPolicy?: unknown; fallbackChain?: unknown; openrouter?: { fallbackModel?: unknown } } };

function readUserConfig(): RotationConfig {
  return getUserConfig();
}

/** ⛔ 테스트 심 — 「표면이 설정을 실제로 읽는가」를 무는 유일한 방법이다.
 *  ESM 네임스페이스는 얼려 있어 모듈 함수를 밖에서 못 바꾼다(레포의 `_setXForTesting` 관용구와 동형). */
let configReader: () => RotationConfig = readUserConfig;
export function _setRotationConfigReaderForTesting(
  fn: (() => RotationConfig) | null,
): void {
  configReader = fn ?? readUserConfig;
}

export type ImportResult =
  | { ok: true; storeKey: string; accountIdPrefix: string }
  | { ok: false; kind: 'bad-name' | 'unreadable' | 'no-tokens'; message: string };

export async function importCodexAccountFromHome(
  name: string,
  home: string,
  /** ⛔ 테스트 격리 심 — 안 주면 정본 스토어. 실제 ~/.elanous 를 테스트가 만지지 않게 한다. */
  storePath?: string,
): Promise<ImportResult> {
  if (!isValidAccountName(name)) {
    return { ok: false, kind: 'bad-name', message: `계정 이름이 부적격이다: ${name} (영숫자로 시작 · 구분자·공백 금지)` };
  }
  // ⛔ `default` 는 «예약»이다 — 그 이름으로 들이면 기존 `openai-codex` 항목을 덮어써
  //   운영 인증을 갈아치운다(1R should-fix). 그건 「들여오기」가 아니라 「교체」다.
  if (name === DEFAULT_CODEX_ACCOUNT) {
    return { ok: false, kind: 'bad-name', message: `'${DEFAULT_CODEX_ACCOUNT}' 는 예약된 이름이다 — 기존 계정을 덮어쓰게 되므로 거부한다` };
  }
  // ⛔⭐⭐⭐ 홈은 «절대 경로»로 못 박아 저장한다(5R must-fix).
  //   상대 경로를 그대로 영속하면, 나중에 «다른 cwd»에서 토큰이 갱신될 때 미러가
  //   `<그때의 cwd>/<상대경로>/auth.json` 으로 간다 — 즉 ***토큰이 엉뚱한 곳에 적힌다.***
  //   ⇒ 읽을 때의 cwd 와 쓸 때의 cwd 가 같다는 보장이 «없다»(데몬·하니스 자식은 특히).
  const expanded = resolve(home.startsWith('~') ? join(process.env.HOME ?? '', home.slice(1)) : home);
  let parsed: { tokens?: { access_token?: string; refresh_token?: string; account_id?: string }; auth_mode?: string };
  try {
    parsed = JSON.parse(await readFile(join(expanded, 'auth.json'), 'utf8'));
  } catch (error) {
    return { ok: false, kind: 'unreadable', message: `${join(expanded, 'auth.json')} 를 못 읽었다 (${(error as Error).message})` };
  }
  const access = parsed?.tokens?.access_token;
  const refresh = parsed?.tokens?.refresh_token;
  if (!access || !refresh) {
    return { ok: false, kind: 'no-tokens', message: '그 홈에 access/refresh 토큰이 없다 — 먼저 그 홈으로 codex login 하라' };
  }
  const storeKey = codexStoreKey(name);
  // ⛔ 미러를 «끈다» — 들여오는 시점에 그 홈을 다시 쓰면 원본을 건드리게 된다. 읽기만 한다.
  // ⛔ `expiresAt: null` — 그 홈의 auth.json 은 만료 시각을 «안 적는다». 모르는 것을 지어내지 않는다.
  //   ⇒ 첫 사용 때 갱신 판정이 「모른다」로 떨어지고, 필요하면 그때 refresh 가 돈다.
  // ⭐⭐ 홈을 «토큰과 함께» 저장한다 — 이후 갱신 때 미러가 «그 홈으로만» 간다(주변 env 무관).
  saveTokens(storeKey, { accessToken: access, refreshToken: refresh, expiresAt: null },
    { authMode: parsed?.auth_mode ?? 'chatgpt', mirrorCodex: false, codexHome: expanded },
    storePath ?? authStorePath());
  // ⛔ 외부 파일의 값이다 — 문자열이라고 «가정»하지 않는다(4R should-fix).
  //   손상된 auth.json 이 런타임 예외가 아니라 「모른다」로 떨어지게 한다.
  const rawId = parsed?.tokens?.account_id;
  const accountIdPrefix = typeof rawId === 'string' && rawId.length > 0 ? rawId.slice(0, 8) : '(없음)';
  return { ok: true, storeKey, accountIdPrefix };
}

export interface ActiveCodexAccountView {
  readonly name: string;
  readonly storeKey: string;
  /** 계정 «이름»이 어디서 왔나. ⭐ `rotated` = 리밋 때문에 시스템이 넘긴 것(사람이 고른 게 아니다). */
  readonly source: CodexAccountResolution['source'];
  /** ⭐ 실제로 미러·영속이 가는 홈. `undefined` = 어디에도 안 간다. */
  readonly home: string | undefined;
  /** 그 홈이 어디서 왔나. */
  readonly homeSource: CodexHomeSource;
  /** env 가 «다른» 홈을 선언했으면 그 값 — 표면이 감추면 안 된다. */
  readonly declaredHome?: string;
}

/**
 * ⛔⭐⭐⭐ **표면이 말할 「활성 계정」 — 런타임과 «같은 자»로 잰다**(4R must-fix).
 *
 * 종전 CLI 는 `resolveCodexAccount().home`(= env 해석)을 그대로 찍었다. 그런데 실제 미러·영속은
 * 정본 기록의 `codexHome` 이 이긴다 ⇒ 둘이 갈리면 ***CLI 가 거짓 상태를 보고했다.***
 * ⛔ 판정층(표면)이 피판정층과 다른 자를 쓰면 안 된다 — 그래서 이 뷰가 `effectiveCodexHome()` 을 쓴다.
 */
/**
 * ⛔⭐⭐ **그 홈의 신호가 «이 계정의 것»이라는 근거가 있나** (2026-08-20 · 대표 지시 · `OBS-T188`).
 *
 * 왜 필요한가 — `effectiveCodexHome` 은 정본이 홈을 모르는 기본 계정을 `~/.codex` 로 «떨어뜨리고»
 * `source: 'default'` 를 낸다. 그 홈의 할당량 신호는 ***누가 썼는지 보증되지 않는다*** —
 * 다른 계정이 같은 홈을 거쳐 갔을 수 있다.
 *
 * 📏 실측(2026-08-20 · [F] 발견 · [T] 재현):
 * ```
 * status      지금 계정 default (source=default) · 사용=0% · 찼나=모름   ⇒ 판정 "not-reached · 정상이다"
 * 실제 호출    third (weekly 100% 소진) 로 나가서 429
 *             429 의 resets_at 1787572020 = third 의 리셋 시각과 «분 단위» 일치
 * 대조        provider codex usage --account default
 *             → "계정 'default' 의 홈을 정본이 모른다 — 먼저 account import 하라"
 * ```
 * 🔑 ⇒ ***CLI 는 「못 잰다」고 «거부»하는데 회전 판정기는 같은 홈에서 「0%」를 «측정값»으로 썼다.***
 * 그래서 「못 쟀다」가 「비어 있다」로 읽히고 ***소진된 자격 위에 그대로 머물렀다.***
 *
 * ⭐ `decideCodexRotation` 은 「모른다」를 «이미» 다룬다(`currentUsageUnknown` → 후보 탐색으로 간다).
 * 막고 있던 것은 판정 로직이 아니라 ***그 입력을 만들 때 「모른다」가 「0%」로 접힌 것***이다.
 *
 * ⛔ `store`(정본이 안다)·`env`(사람이 명시)는 귀속된다. `default`(근거 없이 떨어짐)와
 * `none`(홈 없음)은 귀속되지 않는다.
 * ⚠️ 계정이 하나뿐인 환경은 후보가 없어 `no-candidate` 로 끝나므로 동작이 안 바뀐다.
 */
export function signalAttributableToAccount(home: { readonly source: CodexHomeSource }): boolean {
  return home.source === 'store' || home.source === 'env' || home.source === 'default';
}

export function activeCodexAccountView(
  env: NodeJS.ProcessEnv = process.env,
  storePath?: string,
): ActiveCodexAccountView {
  // ⛔⭐⭐⭐ 표면은 런타임과 «같은 자»를 쓴다(리뷰 must-fix) — 회전까지 반영한 계정이다.
  //   종전엔 회전 «전» 값을 찍어, 리밋으로 넘어간 뒤에도 표면이 옛 계정을 말했다.
  //   ⛔ 그리고 여기에 「주입 가능한 resolver」를 두지 «않는다» — 아무도 안 쓰는 확장은
  //     계약만 넓히고 두 자가 갈릴 자리를 새로 만든다(리뷰 must-fix).
  const account = decideCodexAccountForRun(env, storePath ? { storePath } : {});
  const stored = loadTokens(account.storeKey, storePath ?? codexAccountReadStorePath(authStorePath()));
  const eff = effectiveCodexHome(account, stored, env);
  return {
    name: account.name,
    storeKey: account.storeKey,
    source: account.source,
    home: eff.home,
    homeSource: eff.source,
    ...(eff.declaredHome ? { declaredHome: eff.declaredHome } : {}),
  };
}

/**
 * ⛔⭐⭐⭐ **이 런이 실제로 쓸 계정** — 리밋이면 넘긴다(`S4`).
 *
 * 판정 «자체»는 순수 함수(`decideCodexRotation`)가 하고, 여기서는 그 함수가 볼 것을 «모아» 준다:
 * 지금 계정 · 명시 여부 · config · 계정별 쿼터 신호. ⇒ 「무엇을 보고 정했나」가 인자로 남는다.
 *
 * ⛔ 결정 넷(대표 2026-08-05): ①전환만 자동(크레딧 소비 안 함) ②기본 ON, config 로 끔
 *   ③사람이 명시한 계정은 «안» 넘긴다 ④「모른다」로는 «안» 넘긴다.
 */
/** ⛔⭐⭐⭐ **한 런은 한 계정이다** (리뷰 must-fix).
 *  호출마다 다시 판정하면, 같은 런 안에서 신호가 바뀌는 순간 ***두 계정의 토큰이 섞인다***
 *  (`loadFreshCodexAuthState` 는 요청마다 불린다). ⇒ 런 신원으로 «못 박는다».
 *  ⭐ 부수 효과로 계정 수에 비례하던 동기 디스크 I/O 도 런당 «한 번»으로 준다(리뷰 should-fix).
 *  ⛔ 런 신원이 «없으면» 고정하지 않는다 — 아래 본문 주석 참조(데몬이 영원히 고정되는 것을 막는다). */
interface RunPin {
  readonly resolution: CodexAccountResolution;
  /** ⛔ 핀이 «갇혔는지»를 싸게 재려면 그 계정의 홈이 필요하다. 모르면 재지 못하므로 그대로 둔다. */
  readonly home: string | undefined;
  /** 핀을 박은 판정이 크레딧 소진이었나 — 핀으로 돌려줄 때도 과금 경로를 같이 남긴다. */
  readonly creditReason?: CodexCreditSpendReason;
}
const pinnedByRun = new Map<string, RunPin>();
export function _codexRotationPinsForTesting(): string { return JSON.stringify([...pinnedByRun]); }
/** ⛔ 상한 — 장수 프로세스에서 runId 수만큼 «영구히» 자라면 안 된다(리뷰 should-fix).
 *  넘치면 가장 오래된 것부터 버린다(삽입 순서 = Map 의 순회 순서). 버려도 «재판정»할 뿐이라 안전하다. */
const PIN_MAX = 256;

/** ⛔ 테스트 심 — 고정을 푼다. 프로덕션에서는 부르지 않는다. */
export function _resetCodexRotationPinForTesting(): void {
  pinnedByRun.clear();
  // 판정이 남긴 과금 경로도 같이 푼다 — 안 풀면 다음 시험 파일의 codex usage 가 credit 으로 읽힌다.
  noteCodexBillingDecision(undefined);
}

/** ⛔⭐⭐ 후보 조립은 «한 자»여야 한다 — 실행 경로와 조회(dry-run)가 다른 자를 쓰면
 *  ***CLI 가 「이렇게 돈다」고 말한 것과 실제로 도는 것이 갈린다.*** 이 트랙이 오늘 그 형태를
 *  네 번 만났다(`activeCodexAccountView` 의 4R must-fix 가 같은 자리다). ⇒ 둘이 이것을 «같이» 쓴다. */
/**
 * ⛔ 핀이 «갇혔나» — 그 계정 «하나»의 할당량 신호만 본다(후보 전수 조립보다 훨씬 싸다).
 * ⛔ 「모른다」는 «넘었다»가 아니다 — 모르면 false 를 돌려 종전 동작을 유지한다.
 *   (모름을 소진으로 읽으면 신호가 없는 기계에서 매 호출 재판정이 돌아 핀이 «무의미»해진다.)
 */
function pinnedAccountExhausted(home: string, accountName: string): boolean {
  const now = Date.now();
  const quota = readQuotaSignalSnapshot(now, home);
  if (quota.reached === true) return true;
  const used = quota.usedPercent;
  if (typeof used !== 'number' || !Number.isFinite(used)) return false;
  // ⛔ 판정이 쓰는 «같은 자»를 쓴다 — 여기서 임계를 다시 지으면 핀과 판정이 갈린다.
  const threshold = codexAccountThresholdPercent(accountName, {
    thresholdPercent: rotationThresholdFromConfig(),
    thresholdPercentByAccount: rotationThresholdsByAccountFromConfig(),
  });
  return used >= threshold;
}

/** codex 한도 정책(`llm.codexQuotaPolicy` · 옛 `codexCreditsAllowed`) — 못 읽으면 `fallback`(크레딧은 돈이라 fail-closed). */
export function codexQuotaPolicyFromConfig(): CodexQuotaPolicy {
  try { return resolveCodexQuotaPolicy(configReader().llm, codexQuotaPolicyFileValue(), decidedCodexQuotaPolicy()).policy; } catch { return 'fallback'; }
}

/** `policy/llm.yaml` 의 `credits.codex` — 파일 출처일 때만 값을 낸다(없거나 다른 출처면 undefined). 파일이 깨졌거나 못 읽으면 `unreadable`. */
function codexQuotaPolicyFileValue(): CodexQuotaPolicyFileValue | undefined {
  try {
    const loaded = loadLlmPolicy({ legacyConfig: {} });
    if (!loaded.filePresent) return undefined;
    if (!loaded.valid) return 'unreadable';
    return loaded.sources['credits.codex'] === 'file' ? loaded.policy.credits.codex : undefined;
  } catch { return 'unreadable'; }
}

function inspectedQuotaPolicy(): ResolvedCodexQuotaPolicy {
  try { return resolveCodexQuotaPolicy(configReader().llm, codexQuotaPolicyFileValue(), decidedCodexQuotaPolicy()); } catch { return { policy: 'fallback', source: 'default' }; }
}

/** 지금 계정의 크레딧 신호 — 판정 입력 두 칸. 신호를 이 계정에 귀속할 수 없으면 비운다(모른다). */
function currentCreditsInput(quota: QuotaSignalSnapshot | undefined): { currentCreditBalance?: number; currentHasCredits?: boolean } {
  if (!quota) return {};
  return {
    ...(quota.creditBalance === undefined ? {} : { currentCreditBalance: quota.creditBalance }),
    ...(quota.hasCredits === undefined ? {} : { currentHasCredits: quota.hasCredits }),
  };
}

function codexCreditsAllowedFromConfig(): boolean {
  return codexPolicyAllowsCredits(codexQuotaPolicyFromConfig());
}

/** SUBSCRIPTION-EXHAUST-REROUTE — 크레딧 예비분 기본. 10-11 운영 실측: 잔액 29,401 · 하루 소모 25,132 → 2,000 ≈ 하루 소모의 8%
 *  (폴백이 서는 동안 계정을 0 으로 만들지 않는 몫). `llm.codexCreditReserve` 로 바꾼다(0 = 잔액 0 일 때만 넘김). */
export const DEFAULT_CODEX_CREDIT_RESERVE = CODEX_CREDIT_RESERVE_DEFAULT;
/** 예비분 넘김의 OpenRouter 모델(설정 `llm.openrouter.fallbackModel` 이 없을 때) — 대표 라우팅 «중» 시작 모델. */
export const CREDIT_RESERVE_OPENROUTER_MODEL = GLM_OPENROUTER_MODEL;

/** `llm.codexCreditReserve` — 유효하지 않거나 못 읽으면 기본(크레딧은 돈이라 예비분을 지킨다). */
export function codexCreditReserveFromConfig(): number {
  try {
    const raw = configReader().llm?.codexCreditReserve;
    return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? raw : DEFAULT_CODEX_CREDIT_RESERVE;
  } catch { return DEFAULT_CODEX_CREDIT_RESERVE; }
}

/** CODEX-CREDIT-ACCOUNTS — 유료 크레딧을 쓸 수 있는 계정 목록(resource facts → `llm.codexCreditAccounts` → 없음=종전).
 *  facts 와 config 를 «따로» 읽는다 — config 판독이 깨져도 facts 목록은 지킨다. 아무것도 못 읽었고 판독이 실패했으면 `[]`(돈 · fail-closed). */
export function codexCreditAccountsFromConfig(): CodexCreditAccounts {
  return readCodexCreditAccounts(() => configReader().llm);
}

/** grok 자격 «존재» 판독 — 테스트 격리 심(실 자격을 안 읽게). */
let grokCredentialPresent: () => boolean = () => resolveGrokCredential() !== null;
export function _setGrokCredentialPresentForTesting(fn: (() => boolean) | null): void {
  grokCredentialPresent = fn ?? (() => resolveGrokCredential() !== null);
}

/** 회전 판정이 쓸 크레딧 허가와 그 출처.
 *  - `policy`     정책이 credits(옛 codexCreditsAllowed=true) — 종전 그대로.
 *  - `chain-step` CODEX-CREDITS-STEP: 정책은 fallback 이지만 체인이 `codex-credits` 칸에 «닿는다»
 *                 (앞 칸 grok 등을 지금 못 쓰고 · 잔액 확인된 계정이 있다) ⇒ 이번 판정만 크레딧 계정을 고른다.
 *  - `none`       크레딧 ✗(`why` = 칸을 못 쓴 이유 · 칸이 없으면 생략).
 *  ⛔ 칸 판정은 `decideFallback` 를 그대로 부른다 — 체인 의미를 여기서 다시 짓지 않는다. 이 판독은 네트워크를 안 친다. */
type RotationCreditsGrant =
  | { readonly allowed: true; readonly via: 'policy' }
  | { readonly allowed: true; readonly via: 'chain-step'; readonly skipped: readonly { readonly step: FallbackStep; readonly why: string }[]; readonly creditAccountCount: number }
  | { readonly allowed: false; readonly via: 'none'; readonly why?: string };

function rotationCreditsGrant(candidates: readonly RotationCandidate[]): RotationCreditsGrant {
  const policy = codexQuotaPolicyFromConfig();
  if (codexPolicyAllowsCredits(policy)) return { allowed: true, via: 'policy' };
  if (!codexPolicyAllowsFallback(policy)) return { allowed: false, via: 'none' };
  try {
    const llm = configReader().llm;
    const { chain } = effectiveFallbackChain(llm?.fallbackChain, llm?.provider);
    if (!chain.includes('codex-credits')) return { allowed: false, via: 'none' };
    const creditAccountCount = codexCreditAccountNames(candidates, codexCreditReserveFromConfig(), codexCreditAccountsFromConfig().names).length;
    const fallbackModel = decidedFallbackModel() ?? configReader().llm?.openrouter?.fallbackModel;
    const decision = decideFallback({
      rotation: { reason: 'no-candidate' },
      chain,
      grokAvailable: grokCredentialPresent(),
      grokQuota: readCachedGrokQuota(),
      ...(chain.includes('openrouter') ? {
        openrouterFallbackModel: typeof fallbackModel === 'string' ? fallbackModel : undefined,
        openrouterAvailable: Boolean(getOpenRouterApiKey()?.trim()),
      } : {}),
      codexCreditsAvailable: creditAccountCount > 0,
    });
    if (decision.action === 'codex-credits') return { allowed: true, via: 'chain-step', skipped: decision.skipped, creditAccountCount };
    return { allowed: false, via: 'none', why: decision.action === 'stay' ? decision.why : `earlier-step:${decision.action === 'switch-backend' ? decision.backend : decision.action}` };
  } catch {
    return { allowed: false, via: 'none', why: 'chain-unreadable' };
  }
}

/** CODEX-OWNER-SELF-REFRESH — a named account row that carries no credential (no `tokens`, not an access mirror) cannot
 * run a turn. 12-03 gcp1: a `{ codexHome }`-only row was rotated to and pinned, and every turn crashed reading
 * `state.tokens.expiresAt`. The default account is exempt: its credential is adopted from its home (~/.codex). */
export function namedEntryWithoutCredential(storeKey: string, stored: { tokens?: unknown; source?: unknown } | null | undefined): boolean {
  if (storeKey === 'openai-codex' || !stored || stored.source === 'mirror') return false;
  const tokens = stored.tokens as { accessToken?: unknown; refreshToken?: unknown } | undefined;
  return !tokens || (typeof tokens.accessToken !== 'string' && typeof tokens.refreshToken !== 'string');
}

/** MIRROR-REAL-ACCOUNT-NAME: a mirror's bare entry that only repeats a named account: listing it would count that account as `default`. */
const repeatsNamed = (key: string, path: string): boolean => key === 'openai-codex' && loadTokens(key, path)?.aliasOf !== undefined;

/** Only the account's own hold: a hold of the whole provider is no reason to prefer another account. */
function isCodexAccountHeld(account: string): boolean {
  try {
    return Boolean((require('../kit/brain-door/llm-hook.js') as typeof import('../kit/brain-door/llm-hook.js')).brainAccountHeldHere('openai-codex', account));
  } catch { return false; }
}

function buildRotationCandidates(path: string, now: number, env: NodeJS.ProcessEnv = process.env,
  quotaRead: QuotaSignalReader = createQuotaSignalDecisionReader(now)): RotationCandidate[] {
  // ⛔⭐ 회전 후보의 단위는 «스토어»가 아니라 «쓸 수 있는 계정»이다 (2026-11-22 · #126554).
  //   소유자 미러(allowlist)가 들여온 계정은 정본 스토어 우주에 항목이 없어도 후보여야 한다 —
  //   스토어 한 경로만 보면 그 계정들은 «후보가 아니게» 되고, 암묵 실행은 회전 없이
  //   default 에 머문다(허용되지 않은 계정으로 도는 누출과 같은 형태다).
  //   ⛔ 중복은 storeKey 로 잡는다 — 정본 스토어의 같은 계정이 이긴다(정본 우선).
  const mirrorPath = path === codexOwnerMirrorAuthPath() ? undefined : codexOwnerMirrorAuthPath();
  const rows: { row: StoredCodexAccount; storePath: string }[] =
    listCodexAccountsInStore(path, now).map((row) => ({ row, storePath: path }));
  if (mirrorPath) {
    // CODEX-OWNER-MIRROR-EXPIRED-REMOTE: ⛔ `listCodexAccountsInStore` is not used here on purpose —
    // it drops dead mirror rows (readCodexOwnerAccessMirror throws → null) BEFORE rotation ever sees
    // them, so an expired third mirror quietly vanishes and the resolver never records it as
    // unhealthy (the quiet 40s pod-died of 12-08 S1). Read the mirror store keys directly so dead
    // rows stay candidates; the mirrorRejected check below marks them unhealthy.
    for (const key of listProviders(mirrorPath).filter((k) => isCodexStoreKey(k) && !repeatsNamed(k, mirrorPath)
      && (k === 'openai-codex' || isValidAccountName(accountNameFromStoreKey(k))))) {
      if (rows.some((r) => r.row.storeKey === key)) continue;
      rows.push({ row: { name: accountNameFromStoreKey(key), storeKey: key }, storePath: mirrorPath });
    }
  }
  return rows.map(({ row, storePath }) => {
      const stored = loadTokens(row.storeKey, storePath);
      // ⛔ 홈을 모르는 «이름» 계정은 후보가 «아니다» — 모르는 곳으로 넘기지 않는다.
      // ⭐ 기본 계정(`openai-codex`)은 정본에 홈을 안 적는다 — 그 홈은 «기본 위치»(`CODEX_HOME` 또는 `~/.codex`)로
      //    이미 정해져 있다(`resolveCodexAccount` · `effectiveCodexHome` 과 같은 해석). 종전엔 이 계정이 후보에서
      //    통째로 빠져, Pod 배분이 default 를 1% 로 두고 «codex 모두 95% 이상 → grok» 으로 갔다(🅢 2026-09-27).
      const home = stored?.codexHome
        ?? (row.storeKey === 'openai-codex' ? resolveCodexAccount({ CODEX_HOME: env.CODEX_HOME } as unknown as NodeJS.ProcessEnv).home : undefined); // CODEX_HOME 한 칸만(이름 계정 설정을 안 끼운다 · 🅢 #21079 의도) — unknown 단언: Next 타입은 ProcessEnv 에 NODE_ENV 를 필수로 더해 PWA 빌드가 깨졌다
      if (!home) return null;
      // CODEX-OWNER-MIRROR-EXPIRED-REMOTE: a mirror-imported row is only a candidate while the
      // owner mirror lease is actually usable. `readCodexOwnerAccessMirror` throws (reason=expiry/
      // missing-file/...) exactly when the third-account copy is dead — that row must be unhealthy,
      // not a quiet candidate that later fails loadFreshCodexAccount and kills the pod (12-08 S1).
      let mirrorRejected: string | undefined;
      if (storePath === mirrorPath) {
        try { readCodexOwnerAccessMirror(row.storeKey, { path: storePath, now }); }
        catch (error) { mirrorRejected = String((error as Error).message).match(/reason=([a-z-]+)/)?.[1] ?? 'mirror'; }
      }
      const quota = quotaRead(home);
      const usedPercent = quota.usedPercent;
      const credits = { balance: quota.creditBalance, hasCredits: quota.hasCredits };
      return {
        name: row.name,
        storeKey: row.storeKey,
        home,
        reached: quota.reached,
        resetCreditAvailability: resetCreditAvailability(home, now),
        unhealthy: namedEntryWithoutCredential(row.storeKey, stored)
          || isCodexUnauthorized(storePath, row.storeKey, codexHealthCredential(stored?.tokens ?? {}))
          || mirrorRejected !== undefined,
        ...(isCodexAccountHeld(row.name) ? { held: true } : {}),
        ...(mirrorRejected === undefined ? {} : { mirrorRejected }),
        ...(usedPercent === undefined ? {} : { usedPercent }),
        ...(credits.balance === undefined ? {} : { creditBalance: credits.balance }),
        ...(credits.hasCredits === undefined ? {} : { hasCredits: credits.hasCredits }),
      } satisfies RotationCandidate;
    })
    .filter((c): c is NonNullable<typeof c> => c !== null);
}

/** An account's own hold makes it the later choice, never no choice: holds count only while another account could take the run on its
 *  subscription. A hold comes from passing things too (a slow answer), and on a busy host every account can be held at once. */
function settleHolds(candidates: readonly RotationCandidate[], order: readonly string[] | undefined, observeOnly = false): readonly RotationCandidate[] {
  const held = candidates.filter(c => c.held && !c.unhealthy);
  if (!held.length) return candidates;
  const lines = { thresholdPercent: rotationThresholdFromConfig(), thresholdPercentByAccount: rotationThresholdsByAccountFromConfig() };
  const free = candidates.some(c => {
    const line = codexAccountThresholdPercent(c.name, lines);
    return !c.held && !c.unhealthy && c.home.length > 0 && (!order?.length || order.includes(c.name))
      && line > 0 && c.reached !== true && !(c.usedPercent !== undefined && c.usedPercent >= line);
  });
  if (free) return candidates.map(c => c.held ? { ...c, unhealthy: true } : c);
  if (!observeOnly) debug.log('oauth.codex-account', 'holds-ignored', { held: held.map(c => c.name), why: 'no other account is free' }, { level: 'warn' });
  return candidates;
}

function rotationCreditPace(candidates: readonly RotationCandidate[], now: number) {
  const policy = loadLlmPolicy({ now: new Date(now) }).policy;
  const balances = Object.fromEntries(candidates.filter((c) => c.creditBalance !== undefined)
    .map((c) => [c.name, c.creditBalance!]));
  return creditPaceStatus({ policy, balances, now: new Date(now) });
}

function formatUsedPercent(value: number | undefined): string {
  return value === undefined ? 'unknown' : `${value}%`;
}

interface CodexAccountUsageSnapshot {
  readonly knownAccountCount: number;
  /**
   * ⛔⭐⭐⭐ **「어느 신호 디렉터리를 읽고 이 수를 냈나」**(2026-08-19 · `OBS-T113`).
   *
   * 🚨 왜 있나 — 실패 산출물이 `usage: default=unknown team=unknown third=unknown` 이라고만 말했다.
   *   그 한 줄로는 ***「신호가 낡았나 · 아예 없나 · 내가 다른 우주를 봤나 · 옛 코드인가」***를
   *   ***원리상 못 가른다***. 실제로 두 세션이 그 줄 하나로 «세 번» 서로 다른 진단을 냈다.
   * ⇒ 🔑 그래서 ***수 옆에 「어디서 읽었나」를 «값으로» 붙인다***(`F45` — 기준점을 값에).
   */
  readonly signalDir?: string;
  readonly accounts: readonly {
    readonly name: string;
    readonly usedPercent: number | null;
    readonly resetCreditAvailability: 'available' | 'unavailable' | 'unknown';
  }[];
}

function usageSnapshotForStore(path: string, now: number): CodexAccountUsageSnapshot {
  const accounts = listCodexAccountsInStore(path).map((account) => {
    // ⛔⭐ 홈 해석은 쿼터 새로고침과 «같은 정본»이다 — `loadTokens(...).codexHome` 만 보면
    //   기본 계정(기록된 홈이 없음)이 영영 미지가 되어 reset-credit-unknown 으로 도망친다.
    const stored = loadTokens(account.storeKey, path) ?? null;
    const home = effectiveCodexHome(
      { name: account.name, storeKey: account.storeKey, home: defaultCodexHome(), source: 'default' },
      stored,
      process.env,
    ).home?.trim();
    return {
      name: account.name,
      usedPercent: home ? readQuotaSignalUsedPercent(now, home) ?? null : null,
      resetCreditAvailability: resetCreditAvailability(home, now),
    };
  });
  return { knownAccountCount: accounts.length, accounts, signalDir: quotaSignalDir() };
}

let usageSnapshotReader: typeof usageSnapshotForStore = usageSnapshotForStore;

/** 테스트에서 스토어·쿼터 스냅샷 준비 실패를 재현한다. */
export function _setCodexAccountUsageSnapshotReaderForTesting(
  reader: typeof usageSnapshotForStore | null,
): void {
  usageSnapshotReader = reader ?? usageSnapshotForStore;
}

function formatUsageSnapshot(snapshot: CodexAccountUsageSnapshot): string {
  const accounts = snapshot.accounts.map((account) =>
    `${account.name}=${formatUsedPercent(account.usedPercent ?? undefined)} resetCredit=${account.resetCreditAvailability}`,
  ).join(', ') || '(no stored accounts)';
  // ⛔⭐ 「어디서 읽었나」를 «항상» 붙인다 — 이 줄이 사람에게 도달하는 «유일한» 진단인 경우가 많다.
  //   ⚠️ 값이 없으면 «안 붙인다** — 「모른다」를 빈 경로로 적지 않는다.
  return snapshot.signalDir ? `${accounts} @ ${snapshot.signalDir}` : accounts;
}

/** ⛔⭐ 알림 축은 «회전 축과 별개»다 — 2026-08-17 대표 지시("회전을 끄라는 게 아니라 텔레그램 알림만").
 *  종전엔 노브가 `codexAccountRotation` 하나뿐이라, 알림을 끄려면 ***회전(= 구독 과금 경로)까지 죽였다.***
 *  실물: 그날 30분에 133건이 나갔고(13.5초당 1건) 끄는 유일한 길이 회전 정지였는데,
 *  그러자 한도 100% 인 기본 계정에 «고정»돼 구현이 막히는 반대편 사고로 갔다.
 *  ⇒ 기본은 ON 이고 «명시적 false 일 때만» 조용해진다. */
function codexAccountAlertsEnabled(): boolean {
  try {
    return configReader().llm?.codexAccountAlerts !== false;
  } catch {
    return true; // fail-open — 설정을 못 읽는다고 알림을 죽이지 않는다
  }
}

/** SIM-RUN-NO-ACCOUNT-ROTATION: sim / fake-LLM universes must never touch real Codex account rotation,
 *  host credential mirrors, reset-credit consumption, or outbound rotation alerts. */
export function isSimUniverseAccountRotationBlocked(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.ELANOUS_LLM_MODE === 'real') return false;
  return env.ELANOUS_SIM_UNIVERSE === '1'
    || Boolean(env.ELANOUS_UX_SIM_RUN_ID?.trim())
    || env.ELANOUS_LLM_MODE === 'fake'
    || (env.ELANOUS_TEST_FAKE_LLM === '1' && env.ELANOUS_TEST_FAKE_LLM_AS_PROVIDER === '1');
}

function notifyCodexAccountEvent(event: 'rotation' | 'reset-credit-consumed' | 'credit-spend-start', details: Record<string, unknown>, text: string): boolean {
  // CLI help is not a Codex run. Startup may inspect account state, but must not emit spend alerts.
  if (event === 'credit-spend-start' && process.argv.includes('--help') && process.argv.includes('self-update')) return false;
  if (isSimUniverseAccountRotationBlocked(process.env)) {
    debug.log('oauth.codex-account', 'outbound-suppressed', {
      event,
      reason: 'sim-universe-guard',
      ...details,
    });
    return false;
  }
  // ⛔ 끄더라도 «조용히» 사라지지 않는다 — 「왜 알림이 안 오나」를 나중에 로그로 답할 수 있어야 한다.
  if (!codexAccountAlertsEnabled()) {
    debug.log('oauth.codex-account', 'outbound-suppressed', {
      event,
      reason: 'alerts-disabled',
      knob: 'llm.codexAccountAlerts',
      ...details,
    });
    return false;
  }
  try {
    const delivered = codexAccountOutboundSender(text, 'alert');
    debug.log('oauth.codex-account', 'outbound', { event, delivered, ...details });
    return delivered;
  } catch (error) {
    debug.log('oauth.codex-account', 'outbound-failed', {
      event,
      message: error instanceof Error ? error.message : String(error),
      ...details,
    }, { level: 'warn' });
    return false;
  }
}

/** 크레딧 알림 잠금 — 이식 가능한 `wx` 잠금 파일(⛔ `flock(1)` 은 macOS 운영 호스트에 «없다» — mbp·msb1 실측 10-11).
 *  기다림 상한을 넘기거나 오래된(죽은 소유자) 잠금이면 «알림을 잃지 않는 쪽»으로 간다:
 *  오래된 잠금은 걷고, 상한을 넘기면 잠금 없이 보낸다(최악은 같은 날 중복 1통 — 누락보다 낫다). */
const CREDIT_SPEND_ALERT_LOCK_STALE_MS = 60_000;
let creditSpendAlertLockWaitMs = 5_000;
/** 시험 전용 — 기다림 상한을 줄인다(null = 기본 5초). */
export function _setCreditSpendAlertLockWaitMsForTesting(ms: number | null): void {
  creditSpendAlertLockWaitMs = ms ?? 5_000;
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** 잠갔으면 true(호출자가 풀어야 한다) · 상한을 넘겨 잠금 없이 가면 false. */
function acquireCreditSpendAlertLock(path: string, account: string): boolean {
  const deadline = Date.now() + creditSpendAlertLockWaitMs;
  for (;;) {
    try {
      const fd = openSync(path, 'wx');
      try { writeFileSync(fd, String(process.pid)); } finally { closeSync(fd); }
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    try {
      if (Date.now() - statSync(path).mtimeMs > CREDIT_SPEND_ALERT_LOCK_STALE_MS) {
        debug.log('oauth.codex-account', 'credit-spend-alert-lock-stale', { account });
        try { unlinkSync(path); } catch { /* 다른 소유자가 먼저 걷었다 */ }
        continue;
      }
    } catch { continue; /* 그 사이 풀렸다 */ }
    if (Date.now() >= deadline) {
      debug.log('oauth.codex-account', 'credit-spend-alert-lock-timeout', { account, waitMs: creditSpendAlertLockWaitMs }, { level: 'warn' });
      return false;
    }
    sleepSync(50);
  }
}

/** UTC 일자별 성공한 계정 알림만 기록한다. 잠근 채 발송하여 동시 런도 중복 발송하지 않는다. */
function notifyCreditSpendStart(
  account: string,
  reason: 'credits-allowed' | 'credit-pace' | 'credits-rotated',
  usage: readonly RotationCandidate[],
  now: number,
  counterPath: string,
): void {
  const day = new Date(now).toISOString().slice(0, 10);
  const lockPath = `${counterPath}.lock`;
  let locked = false;
  try {
    mkdirSync(dirname(counterPath), { recursive: true });
    locked = acquireCreditSpendAlertLock(lockPath, account);
    let accounts: string[] = [];
    try {
      const parsed = JSON.parse(readFileSync(counterPath, 'utf8')) as { day?: unknown; accounts?: unknown };
      if (parsed.day === day && Array.isArray(parsed.accounts)) {
        accounts = parsed.accounts.filter((value): value is string => typeof value === 'string');
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    if (accounts.includes(account)) {
      debug.log('oauth.codex-account', 'credit-spend-alert-skipped', { account, reason: 'already-alerted-today' });
      return;
    }
    const usageSummary = usage.map((candidate) => `${candidate.name}=${formatUsedPercent(candidate.usedPercent)}`).join(', ') || 'unknown';
    if (!notifyCodexAccountEvent('credit-spend-start', { account, reason, day },
      `💳 Codex credits in use\naccount: ${account}\nreason: ${reason}\nusage: ${usageSummary}`)) return;
    const tempPath = `${counterPath}.${process.pid}.${Date.now()}.tmp`;
    try {
      writeFileSync(tempPath, `${JSON.stringify({ day, accounts: [...accounts, account] })}\n`, 'utf8');
      renameSync(tempPath, counterPath);
    } finally {
      try { unlinkSync(tempPath); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    }
    debug.log('oauth.codex-account', 'credit-spend-start', { account, reason, day }, { level: 'warn' });
  } catch (error) {
    debug.log('oauth.codex-account', 'credit-spend-alert-failed', {
      account, message: error instanceof Error ? error.message : String(error),
    }, { level: 'warn' });
  } finally {
    if (locked) { try { unlinkSync(lockPath); } catch { /* 이미 없다 */ } }
  }
}

function notifyCodexAccountEventWithUsage(
  event: 'rotation' | 'reset-credit-consumed',
  path: string,
  now: number,
  details: (usageSnapshot: CodexAccountUsageSnapshot) => Record<string, unknown>,
  text: (usageSnapshot: CodexAccountUsageSnapshot) => string,
): void {
  try {
    const usageSnapshot = usageSnapshotReader(path, now);
    notifyCodexAccountEvent(event, details(usageSnapshot), text(usageSnapshot));
  } catch (error) {
    debug.log('oauth.codex-account', 'outbound-failed', {
      event,
      message: error instanceof Error ? error.message : String(error),
    }, { level: 'warn' });
  }
}

const ROTATION_TOLD_MS = 86_400_000; // not-policy: a change that still holds is told again after a day
const rotationToldHere = new Map<string, number>(); // only for a folder that cannot be written

/** One small file per change «from → to» beside the account list, so every process of this computer knows what was told.
 *  Runs are spread over several accounts, therefore each pair is remembered, not only the last account. */
function rotationToldPlace(path: string, from: string, home: string | undefined): { readonly dir: string; readonly prefix: string } {
  return { dir: join(dirname(path), 'codex-rotation-told'), prefix: `${createHash('sha256').update(`${from}\u0000${home ?? ''}`).digest('hex').slice(0, 16)}.` };
}
/** True for the one caller that has to tell this change. */
function claimRotationNotice(path: string, from: string, home: string | undefined, to: string, now: number): boolean {
  const { dir, prefix } = rotationToldPlace(path, from, home), file = join(dir, `${prefix}${encodeURIComponent(to)}`);
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    try { if (now - statSync(file).mtimeMs >= ROTATION_TOLD_MS) rmSync(file, { force: true }); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    try { closeSync(openSync(file, 'wx', 0o600)); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false; throw error; }
    return true;
  } catch {
    const told = rotationToldHere.get(file);
    if (told !== undefined && now - told < ROTATION_TOLD_MS) return false;
    rotationToldHere.set(file, now);
    return true;
  }
}
/** The first account is in use again: leaving it the next time is a new change. */
function forgetRotationNotices(path: string, from: string, home: string | undefined): void {
  const { dir, prefix } = rotationToldPlace(path, from, home);
  for (const file of rotationToldHere.keys()) if (file.startsWith(join(dir, prefix))) rotationToldHere.delete(file);
  try { for (const name of readdirSync(dir)) if (name.startsWith(prefix)) rmSync(join(dir, name), { force: true }); } catch { /* nothing was told yet */ }
}

export function notifyCodexResetCreditConsumed(
  account: Pick<CodexAccountResolution, 'name'>,
  remainingCount: number | undefined,
  deps: { readonly storePath?: string; readonly now?: number } = {},
): void {
  const path = deps.storePath ?? codexAccountReadStorePath(authStorePath());
  notifyCodexAccountEventWithUsage('reset-credit-consumed', path, deps.now ?? Date.now(),
    (usageSnapshot) => ({
      account: account.name,
      remainingCount: remainingCount ?? null,
      knownAccountCount: usageSnapshot.knownAccountCount,
      usage: usageSnapshot.accounts,
    }),
    (usageSnapshot) => `🔄 Codex reset credit consumed\naccount: ${account.name}\nremaining: ${remainingCount ?? 'unknown'}\naccountCount: ${usageSnapshot.knownAccountCount}\nusage: ${formatUsageSnapshot(usageSnapshot)}`);
}

/** ⛔ 설정 읽기가 실패해도 조회를 막지 않는다 — 못 읽으면 판정기가 기본 임계를 쓴다. */
function rotationThresholdFromConfig(): unknown {
  try { return configReader().llm?.codexAccountRotationThresholdPercent; } catch { return undefined; }
}

function rotationThresholdsByAccountFromConfig(): Readonly<Record<string, unknown>> | undefined {
  // LLM-ACCOUNT-POLICY-YAML: the pack decision (cap · skip-without-credits = 0) first; the config key is the fallback.
  const decided = decidedRotationThresholds();
  if (decided) return decided;
  try { return configReader().llm?.codexAccountRotationThresholdPercentByAccount; } catch { return undefined; }
}

/** «먼저 쓸» 계정 순서. ⛔ 문자열 배열이 아니면 「없음」으로 접는다(조용히 부분 적용하지 않는다). */
function accountOrderFromConfig(): readonly string[] | undefined {
  // LLM-ACCOUNT-POLICY-YAML: the decided route order (pack order · level demotions · unroutable dropped) first.
  const decided = decidedAccountOrder('openai-codex');
  if (decided) return decided;
  try {
    const raw = (configReader().llm as { codexAccountOrder?: unknown } | undefined)?.codexAccountOrder;
    if (!Array.isArray(raw)) return undefined;
    if (!raw.every((v) => typeof v === 'string' && v.length > 0)) return undefined;
    return raw as readonly string[];
  } catch { return undefined; }
}

function accountWeightsForHost(): Readonly<Record<string, number>> | undefined {
  try { return configReader().llm?.codexAccountHostWeights?.[hostname()]; }
  catch { return undefined; }
}

/** 현재 저장된 가용 수를 판정의 삼상 계약으로 바꾼다. ⛔ 읽기 실패·손상·만료·음수·비정수는 「없음」이 아니다. */
function resetCreditAvailability(home: string | undefined, now: number): 'available' | 'unavailable' | 'unknown' {
  if (!home?.trim()) return 'unknown';
  const availableCount = readFreshAvailabilityState(now, home);
  if (typeof availableCount !== 'number' || !Number.isFinite(availableCount) || availableCount < 0 || !Number.isInteger(availableCount)) {
    return 'unknown';
  }
  return availableCount > 0 ? 'available' : 'unavailable';
}

/**
 * ⛔⭐⭐⭐⭐ **조회 전용 회전 판정**(dry-run) — 표면이 「지금 부르면 무엇이 나오나」를 묻는 자리.
 *
 * ⛔⭐⭐ **관측을 «안» 남기고 고정도 «안» 한다.** 그것이 이 함수가 따로 있는 이유다 —
 *   `resolveCodexAccountForRun` 은 부를 때마다 `rotation` 관측을 쓰므로, 조회 명령이 그것을 부르면
 *   ***사람이 상태를 «볼 때마다» 회전 통계가 늘어난다.*** 즉 ***판정층이 피판정층을 오염시킨다.***
 *   (운영자는 그 수로 「회전이 도나」를 읽는다 — `rotated 145 : not-reached 18` 같은 것.)
 * ⛔ 네트워크를 안 친다 — 디스크 신호만 읽는다(판정 경로와 같은 규율).
 * ⭐ 후보·임계·현재 상태는 실행 경로와 «같은 자»를 쓴다(`buildRotationCandidates`).
 */
/**
 * ⛔ «캐시만» 읽는다 — 네트워크를 치지 않고 갱신도 유도하지 않는다.
 *   budget 스토어가 이 프로세스에서 안 채워졌으면 스냅샷이 «없고» 그것은 「모른다」다.
 * ⛔ 어떤 실패도 「소진」으로 접지 않는다 — 못 읽으면 unknown 이고, unknown 은 «통과»다.
 */
export function readCachedGrokQuota(): 'usable' | 'exhausted' | 'unknown' {
  try {
    const mod = require('../budget/usage-store.js') as {
      getUsageStore?: () => { getSnapshot?: (p: string) => unknown };
    };
    return grokQuotaFromUsageSnapshot(mod.getUsageStore?.().getSnapshot?.('grok') as never);
  } catch {
    return 'unknown';
  }
}

export function inspectCodexRotation(
  env: NodeJS.ProcessEnv = process.env,
  deps: { readonly storePath?: string; readonly now?: number; readonly quotaRead?: typeof readQuotaSignalSnapshot } = {},
): {
  readonly current: CodexAccountResolution;
  readonly currentHome: string | undefined;
  readonly currentReached: boolean | undefined;
  readonly currentUsedPercent: number | undefined;
  readonly currentCreditBalance: number | undefined;
  readonly currentHasCredits: boolean | undefined;
  readonly policy: ResolvedCodexQuotaPolicy;
  readonly explicit: boolean;
  readonly enabled: boolean;
  /** ⛔ «판정기가 실제로 쓴» 임계다 — raw config 가 아니다(리뷰 must-fix). */
  readonly thresholdPercent: number;
  /** ⭐ 신호 «관측 시각»(ms) — ⛔ «만료돼도» 낸다(나이를 보여야 하므로). */
  readonly currentObservedAt: number | undefined;
  /** ⭐ 그 신호가 «판정에 아직 유효한가». false = 있지만 늙었다(⇒ 판정은 「모른다」). */
  readonly currentSignalFresh: boolean;
  readonly candidates: readonly RotationCandidate[];
  /** ⛔⭐ 정본 스토어가 «아는» 계정 수 — `candidates` 는 «홈을 아는 것»만 남은 목록이라
   *  그것으로 계정 수를 세면 «거짓»이다(리뷰 must-fix: 홈 없는 계정이 안 세어진다). */
  readonly knownAccountCount: number;
  /** ⭐ 후보별 신호 관측 시각(홈으로 찾는다) — ⛔ «만료돼도» 들어 있다. */
  readonly observedAtByHome: Readonly<Record<string, number>>;
  /** ⭐ 후보별 «판정 유효성» — false = 있지만 늙었다. */
  readonly freshByHome: Readonly<Record<string, boolean>>;
  /** 후보별 신선한 브랜드 창 리셋 시각. 모르는 계정은 키가 없다. */
  readonly resetsAtByHome: Readonly<Record<string, number>>;
  /** Pure rotation authority's account-availability evidence. */
  readonly reason: string;
  readonly candidateCount: number | undefined;
  readonly accountThresholds: ReturnType<typeof decideCodexRotation>['accountThresholds'];
  readonly to: string | undefined;
  /** SUBSCRIPTION-EXHAUST-REROUTE — 크레딧 예비분에 닿아 `no-candidate` 가 됐을 때만 있다. */
  readonly creditReserveHit?: { readonly balance: number; readonly reserve: number };
  /** CODEX-CREDIT-ACCOUNTS — 크레딧을 쓸 수 있는 계정 목록과 출처(없으면 종전: 잔액 확인된 모든 계정). */
  readonly creditAccounts?: CodexCreditAccounts;
} {
  const path = deps.storePath ?? codexAccountReadStorePath(authStorePath());
  const now = deps.now ?? Date.now();
  env = callerCodexLogin(env, path).env;
  // ⛔ 여기도 «같은 심»을 쓴다 — 한 자리만 고치면 표면과 런타임이 «다른 계정»을 말한다
  //   (2026-08-11 72차: 실제로 그랬다 — 런타임은 고쳤는데 status 가 계속 default 를 말했다).
  const current = resolveCodexAccount(env, { storedHome: (key) => loadTokens(key, path)?.codexHome });
  const explicit = Boolean(env.ELANOUS_CODEX_ACCOUNT?.trim());
  const rotationConfig = readCodexAccountRotationConfig(configReader);
  const enabled = rotationConfig.enabled;
  const currentHomeInfo = effectiveCodexHome(current, loadTokens(current.storeKey, path), env);
  const currentHome = currentHomeInfo.home;
  const quotaRead = createQuotaSignalDecisionReader(now, deps.quotaRead);
  const fleetNamed = effectiveCodexAccountName(env) ? [] : insteadOfDefault(path);
  const accountOrder = fleetNamed.length ? orderWithoutDefault(accountOrderFromConfig(), fleetNamed) : accountOrderFromConfig();
  const candidates = settleHolds(buildRotationCandidates(path, now, env, quotaRead), accountOrder, true);
  const currentSignalAttributable = signalAttributableToAccount(currentHomeInfo);
  const currentQuota = currentSignalAttributable && currentHome
    ? quotaRead(currentHome) : undefined;
  const currentReached = currentQuota?.reached;
  const currentUsedPercent = currentQuota?.usedPercent;
  const currentCredits = currentCreditsInput(currentQuota);
  const policy = inspectedQuotaPolicy();
  const rawThreshold = rotationThresholdFromConfig();
  const thresholdPercentByAccount = rotationThresholdsByAccountFromConfig();
  const creditAccounts = codexCreditAccountsFromConfig();
  const decision = decideCodexRotation({
    current, explicit, enabled, disabledProvenance: rotationConfig.state, currentReached, currentUsedPercent, accountOrder, balanceKey: env.ELANOUS_SUBSTRATE === 'pod' && accountOrder?.length ? undefined : env.ELANOUS_RUN_ID?.trim(), accountWeights: accountWeightsForHost(), resetCreditAvailability: resetCreditAvailability(currentHome, now), thresholdPercent: rawThreshold, thresholdPercentByAccount, creditsAllowed: rotationCreditsGrant(candidates).allowed, creditReserve: codexCreditReserveFromConfig(), creditAccounts: creditAccounts.names, ...currentCredits, candidates, creditPace: rotationCreditPace(candidates, now),
  });
  // ⛔⭐ 나이는 «만료돼도» 낸다 — 「65분 전」과 「3일 전」은 다른 진단이다(리뷰 must-fix).
  const observedAtByHome: Record<string, number> = {};
  const freshByHome: Record<string, boolean> = {};
  const resetsAtByHome: Record<string, number> = {};
  for (const c of candidates) {
    const quota = quotaRead(c.home);
    const raw = quota?.observedAtMs;
    if (raw !== undefined) observedAtByHome[c.home] = raw;
    freshByHome[c.home] = quota?.fresh === true;
    const resetsAt = quota?.resetsAtMs;
    if (resetsAt !== undefined) resetsAtByHome[c.home] = resetsAt;
  }
  return {
    current, currentHome, currentReached, currentUsedPercent, policy, creditAccounts,
    currentCreditBalance: currentSignalAttributable ? currentCredits.currentCreditBalance : candidates.find((c) => c.storeKey === current.storeKey)?.creditBalance,
    currentHasCredits: currentSignalAttributable ? currentCredits.currentHasCredits : candidates.find((c) => c.storeKey === current.storeKey)?.hasCredits,
    currentObservedAt: currentQuota?.observedAtMs,
    currentSignalFresh: currentQuota?.fresh === true,
    explicit, enabled,
    // ⛔ 계정에 적용한 «실효» 임계 — 판정기가 실제로 쓴 값이다
    thresholdPercent: codexAccountThresholdPercent(current.name, { thresholdPercent: rawThreshold, thresholdPercentByAccount }),
    candidates, observedAtByHome, freshByHome, resetsAtByHome,
    knownAccountCount: listCodexAccountsInStore(path).length,
    reason: decision.reason, candidateCount: decision.candidateCount, accountThresholds: decision.accountThresholds, to: decision.to?.name,
    ...(decision.creditReserveHit ? { creditReserveHit: decision.creditReserveHit } : {}),
  };
}

/** Codex accounts other than `default` that this fleet host knows, usable or not ([] on an install with no fleet). The owner host
 *  knows the rows of its own store, dead ones included. A borrower's snapshot can be short, so the policy's accounts count there too. */
export function fleetNamedCodexAccounts(storePath: string = codexAccountReadStorePath(authStorePath())): string[] {
  if (!codexFleetHost()) return [];
  const stored = [storePath, codexOwnerMirrorAuthPath()].flatMap(path => listProviders(path))
    .filter(key => key !== 'openai-codex' && isCodexStoreKey(key)).map(accountNameFromStoreKey);
  const declared = isCodexTokenOwnerHost() ? [] : Object.keys(loadLlmAccountPack().pack?.providers['openai-codex']?.accounts ?? {});
  return [...new Set([...declared, ...stored])].filter(name => name !== 'default' && isValidAccountName(name));
}

/** The accounts a run that named none must use instead of `default` ([] = `default` is open to it here). Past its own line it is closed
 *  even when the others are past theirs: a run that goes on there reaches 100 % and is billed to paid credits. */
function insteadOfDefault(storePath: string, observeOnly = false): string[] {
  const others = fleetNamedCodexAccounts(storePath);
  if (!others.length || !ownerMayUseDefault(observeOnly)) return others;
  const home = buildRotationCandidates(storePath, Date.now(), { NODE_ENV: process.env.NODE_ENV }).find(c => c.name === 'default')?.home;
  return home && !pinnedAccountExhausted(home, 'default') ? [] : others;
}

/** The codex accounts the policy names and this store holds no login for (`openai-codex:<name>`). An empty or unreadable store proves nothing: none. */
export function codexAccountsWithoutLogin(storePath: string = codexAccountReadStorePath(authStorePath()),
  names: readonly string[] = Object.keys(loadLlmAccountPack().pack?.providers['openai-codex']?.accounts ?? {})): ReadonlySet<string> {
  let here: string[] = [];
  try { here = listProviders(storePath).filter(isCodexStoreKey).map(accountNameFromStoreKey); } catch { /* unreadable */ }
  if (!here.length) return new Set();
  return new Set(names.filter(n => !here.includes(n)).map(n => `openai-codex:${n}`));
}

/** Every codex account this host may run on, as measured now, with the line each one stops at (no network, nothing recorded). An account
 *  the decided order leaves out stops at 0: no new conversation, and one that runs there ends as its window allows. `default` only where
 *  its login may be used. */
export function codexAccountsNow(storePath: string = codexAccountReadStorePath(authStorePath()), now = Date.now()) {
  const order = accountOrderFromConfig() ?? [], pays = codexCreditAccountsFromConfig().names, declared = loadLlmAccountPack().pack?.providers['openai-codex']?.accounts;
  const lines = { thresholdPercent: rotationThresholdFromConfig(), thresholdPercentByAccount: rotationThresholdsByAccountFromConfig() };
  return buildRotationCandidates(storePath, now, { NODE_ENV: process.env.NODE_ENV })
    .filter(c => c.name !== 'default' || !fleetNamedCodexAccounts(storePath).length || ownerMayUseDefault())
    .map(c => ({ name: c.name, usedPercent: c.usedPercent, reached: c.reached, unhealthy: c.unhealthy,
      capPercent: order.length && !order.includes(c.name) ? 0 : codexAccountThresholdPercent(c.name, lines), mayPay: !!declared?.[c.name]?.credits || codexCreditAccountAllowed(c.name, pays) }));
}

/** Whose login a CODEX_HOME holds: a known home, or a folder whose auth.json links into one (a hand's own home) · null = nobody's. */
function codexHomeOwner(codexHome: string, accounts: readonly string[], storePath: string): string | null {
  const wanted = [resolve(codexHome)];
  try { wanted.push(dirname(realpathSync(join(codexHome, 'auth.json')))); } catch { /* no readable login: judged by its path */ }
  const same = (home: string | undefined): boolean => {
    if (!home) return false;
    const known = [resolve(home)];
    try { known.push(realpathSync(home)); } catch { /* absent */ }
    return known.some(path => wanted.includes(path));
  };
  const stores = [storePath, codexOwnerMirrorAuthPath()];
  const storedHomes = (key: string) => stores.map(path => loadTokens(key, path)?.codexHome);
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { codexAccountOfHome } = require('../agent-mission/codex-cli-home.js') as typeof import('../agent-mission/codex-cli-home.js');
  const named = accounts.find(name => [...storedHomes(codexStoreKey(name)), join(getElanousConfigDir(), 'codex-seat-homes', name)].some(same))
    ?? wanted.map(home => codexAccountOfHome(home)).find(Boolean);
  if (named) return named;
  // the login snapshot's own folder holds every account, so it names none: judged like no CODEX_HOME at all
  const shared = [join(homedir(), '.codex'), ...storedHomes('openai-codex'), ...stores.map(dirname)].some(same)
    || wanted.some(home => basename(home) === 'codex-default');
  return shared ? 'default' : null;
}

interface CallerCodexLogin {
  /** the caller's env, with the account its CODEX_HOME belongs to filled in while that account can run */
  readonly env: NodeJS.ProcessEnv;
  /** the account the caller named, or the usable one that owns its folder */
  readonly name?: string;
}
/** Who does the caller run as? A named account binds. A CODEX_HOME only suggests its owner: with a dead or used-up login, or with
 *  nobody known as its owner, the call named no account and rotates like any other (never to `default`). */
function callerCodexLogin(env: NodeJS.ProcessEnv, storePath: string): CallerCodexLogin {
  const name = effectiveCodexAccountName(env);
  if (name) return { env, name };
  const home = env.CODEX_HOME?.trim();
  const accounts = home ? fleetNamedCodexAccounts(storePath) : [];
  if (!home || !accounts.length) return { env };
  const owner = codexHomeOwner(home, accounts, storePath);
  if (!owner || owner === 'default') return { env };
  const login = settleHolds(buildRotationCandidates(storePath, Date.now(), env), orderWithoutDefault(accountOrderFromConfig(), accounts), true).find(c => c.name === owner);
  return !login || login.unhealthy || pinnedAccountExhausted(login.home, owner) ? { env } : { env: { ...env, ELANOUS_CODEX_ACCOUNT: owner, ELANOUS_CODEX_ACCOUNT_HOME: home }, name: owner };
}

/** Throw when a run would land on `default` though the caller did not name it (CODEX-UNNAMED-NEVER-DEFAULT). */
function assertDefaultWasNamed(account: string, name: string | undefined, storePath: string, resetting = false, observeOnly = false): void {
  if (account !== 'default' || name === 'default') return;
  const others = insteadOfDefault(storePath, observeOnly);
  const why = unnamedDefaultRefusalOf({ account, ...(name ? { name } : {}), fleet: others.length > 0, others, resetting });
  if (!why) return;
  if (!observeOnly) debug.log('llm-policy', 'codex-unnamed-default-refused', { account, name: name ?? null, others, resetting }, { level: 'warn' });
  throw new CodexAccountRefusedError(account, why);
}

/**
 * The account this run uses. CODEX-PAID-REFUSE-UNREAD: a ban outranks a named account, a pin and the «stay on default» exits —
 * a refused account throws here, so no road runs on it (views read decideCodexAccountForRun and never throw).
 */
export function resolveCodexAccountForRun(
  env: NodeJS.ProcessEnv = process.env,
  deps: { readonly storePath?: string; readonly counterPath?: string; readonly observeOnly?: boolean } = {},
): CodexAccountResolution {
  const blocked = isSimUniverseAccountRotationBlocked(env);
  const storePath = deps.storePath ?? codexAccountReadStorePath(authStorePath());
  const login = blocked ? { env } : callerCodexLogin(env, storePath);
  let reason: string | undefined;
  const account = decideCodexAccountForRun(login.env, { ...deps, onDecision: (r) => { reason = r; } });
  if (deps.observeOnly && reason === 'reset-credit-available') throw new CodexAccountRefusedError(account.name, 'reset credit required');
  if (!blocked) {
    // A run pinned to `default` started when it was the only login here; it ends on the account it began with.
    if (reason !== 'pinned') assertDefaultWasNamed(account.name, login.name, storePath, reason === 'reset-credit-available', deps.observeOnly);
    assertCodexAccountAllowed(account.name, undefined, deps.observeOnly);
  } else if (testLiveActive()) {
    // A test universe does not rotate, but `--test-live-llm` asks a real subscription: a ban of this host holds there too.
    assertCodexAccountAllowed(account.name, undefined, deps.observeOnly);
  }
  return account;
}

function decideCodexAccountForRun(
  env: NodeJS.ProcessEnv = process.env,
  /** ⛔ 「설정을 우회하는 노브」를 두지 않는다(리뷰 must-fix) — 종전 `rotationEnabled` 는
   *  아무도 안 주면서 «config 를 덮을 수 있는» 인자였다. 그런 인자는 수용 기준을 스스로 깬다.
   *  ⊕ `now` 도 아무도 안 주는 죽은 계약이라 지웠다. 남는 것은 «테스트 격리»뿐이다. */
  deps: { readonly storePath?: string; readonly counterPath?: string; readonly observeOnly?: boolean; readonly onDecision?: (reason: string) => void } = {},
): CodexAccountResolution {
  // ⛔ 「이름만 주고 홈을 안 준」 경우를 정본 기록으로 메운다 — 안 그러면 조용히 default 로 떨어지고
  //   관측은 `explicit` 이라 말한다(2026-08-11 72차 실측).
  const storePathForHome = deps.storePath ?? codexAccountReadStorePath(authStorePath());
  // 관문이 고른 행(호출 범위 override)은 «명시 env 가 없을 때만» 명시와 같이 취급한다(우선순위 근거: codex-account-override.ts).
  const gateAccount = currentCodexAccountOverride();
  if (gateAccount !== undefined && !env.ELANOUS_CODEX_ACCOUNT?.trim()) env = { ...env, ELANOUS_CODEX_ACCOUNT: gateAccount };
  const current = resolveCodexAccount(env, { storedHome: (key) => loadTokens(key, storePathForHome)?.codexHome });
  const explicit = Boolean(env.ELANOUS_CODEX_ACCOUNT?.trim());
  // SIM-RUN-NO-ACCOUNT-ROTATION: sim / fake-LLM runs must never enter real Codex account rotation,
  // touch operational stores/mirrors, consume reset credits, or emit outbound rotation alerts.
  if (isSimUniverseAccountRotationBlocked(env)) {
    if (!deps.observeOnly) debug.log('oauth.codex-account', 'rotation-blocked-sim-universe', {
      account: current.name,
      simUniverse: env.ELANOUS_SIM_UNIVERSE === '1',
      uxSimRunId: Boolean(env.ELANOUS_UX_SIM_RUN_ID?.trim()),
      llmMode: env.ELANOUS_LLM_MODE ?? null,
    });
    if (!deps.observeOnly) { observeRotation({ reason: 'disabled' }, current.name); noteCodexBillingDecision(undefined); }
    return current;
  }
  // ⛔⭐ 사람이 «명시»했으면 고정보다 «먼저» 이긴다(결정 ③) — 고정을 읽지도 쓰지도 않는다.
  //   고정이 앞서면, 앞선 호출이 만든 회전 결과가 「명시한 계정」을 덮는다.
  if (explicit) { if (!deps.observeOnly) { observeRotation({ reason: 'explicit' }, current.name); noteCodexBillingDecision(undefined); } return current; }
  // ⛔⭐⭐⭐ 설정 판정이 «핀보다 먼저»다(리뷰 must-fix).
  //   핀을 먼저 보면, 같은 런에서 이미 회전·핀된 뒤 설정이 false 로 바뀌어도
  //   ***계속 회전 계정을 돌려준다*** — 「config false 로만 꺼진다」가 핀 경유로 깨진다.
  const rotationConfig = readCodexAccountRotationConfig(configReader);
  const enabled = rotationConfig.enabled;
  if (!enabled) {
    if (!deps.observeOnly) { observeRotation({ reason: 'disabled', disabledProvenance: rotationConfig.state }, current.name); noteCodexBillingDecision(undefined); }
    return current;
  }
  // ⛔⭐⭐⭐ 고정은 «런 신원이 있을 때만» 한다.
  //   첫 판은 신원이 없으면 `pid:<pid>` 로 고정했는데, 그러면 ***장수 프로세스(데몬)가 영원히
  //   고정된다*** — 리밋이 풀려도 안 돌아오고, 한 번의 회전이 프로세스 수명 내내 남는다.
  //   ⇒ 신원이 없으면 매번 판정한다(그 편이 「지금 상태」에 정직하다).
  //   ⚠️ 그래서 디스크 I/O 절감은 «런 신원이 있는 경로»에만 적용된다.
  const path = storePathForHome;
  // SELF-UPDATE-HELP-ALERT-NOISE-2 — 계정이 스토어·미러에 전혀 없는 설치는 «회전할 것»이 없다.
  //   구성 안 된 판정은 조용히 default 해석을 돌려주는 게 아니라, 사유 한 줄(no-accounts)로
  //   관측 가능해야 한다(도움말·신규 설치 진단). 실지출 일일 1회 알림은 이 경로를 아예 안 지난다 —
  //   `credit-spend-start` 는 계정이 있는 판정에서만 나오므로 보존된다.
  if (listCodexAccountsInStore(path).length === 0 && listCodexAccountsInStore(codexOwnerMirrorAuthPath()).length === 0) {
    if (!deps.observeOnly) debug.log('oauth.codex-account', 'no-accounts', { storePath: path, account: current.name, explicit, enabled });
    if (!deps.observeOnly) { observeRotation({ reason: 'no-accounts' }, current.name); noteCodexBillingDecision(undefined); }
    return current;
  }
  // ⛔ 핀 키에 «스토어 경계»를 넣는다 — 같은 런에서 다른 스토어를 조회하면 다른 답이어야 한다
  //   (리뷰 should-fix: 테스트용 storePath 로 만든 핀이 운영 조회에 재사용될 수 있었다).
  const runId = env.ELANOUS_RUN_ID?.trim();
  const runKey = runId ? `${runId}\u0000${path}` : undefined;
  const openAccounts = () => {
    const fleetNamed = explicit ? [] : insteadOfDefault(path, deps.observeOnly);
    return { fleetNamed, accountOrder: fleetNamed.length ? orderWithoutDefault(accountOrderFromConfig(), fleetNamed) : accountOrderFromConfig() };
  };
  if (runKey) {
    const pinned = pinnedByRun.get(runKey);
    if (pinned) {
      // ⛔⭐⭐⭐ 2026-09-23 인시던트 — ***핀이 만료되지 않아 소진된 계정에 갇혔다.***
      //   📏 실측: 런 셋이 default·team(둘 다 100% 소진)으로 수천 콜을 냈고, 같은 시각
      //     `third` 는 100% 남은 채 «0건»이었다. `inspectCodexRotation()` 은 그때도
      //     `reason:"rotated" · to:"third"` 라 답했다 — ***판정은 옳았고 핀이 그것을 안 읽었다.***
      //   ⚠️ 위 주석이 *"pid 로 고정하면 장수 «프로세스»가 영원히 고정된다"* 를 이미 적었는데,
      //     ***장수 «런»도 같은 병***이었다. 신원을 바꿔 고쳤지만 «수명» 축은 남아 있었다.
      //
      // ⛔ 그렇다고 핀을 «지우면» 안 된다 — 본래 목적은 「한 런 안에서 토큰이 섞이는 것」을 막는 것이다.
      //   ⇒ ***탈출구를 「그 계정이 임계를 넘었을 때」로만 연다.*** 안 넘었으면 종전 그대로(추가 I/O 는 신호 한 번).
      //   🔑 전환은 «소진당 한 번»으로 갇히고, 그 뒤 다시 핀이 박힌다.
      const pinnedHome = pinned.home;
      const exhausted = pinnedHome !== undefined && pinnedAccountExhausted(pinnedHome, pinned.resolution.name);
      let mirrorExpired = false;
      if (loadTokens(pinned.resolution.storeKey, path)?.source === 'mirror') {
        try { readCodexOwnerAccessMirror(pinned.resolution.storeKey, { path }); }
        catch { mirrorExpired = true; }
      }
      // Release a pin for removed credentials, unauthorized credentials, an expiring mirror, or exhaustion.
      const pinnedRow = loadTokens(pinned.resolution.storeKey, path);
      const credentialGone = pinned.resolution.storeKey !== 'openai-codex'
        && (pinnedRow ? namedEntryWithoutCredential(pinned.resolution.storeKey, pinnedRow)
          : !loadTokens(pinned.resolution.storeKey, codexOwnerMirrorAuthPath()));
      const unauthorized = isCodexUnauthorized(path, pinned.resolution.storeKey, codexHealthCredential(pinnedRow?.tokens ?? {}));
      // A held pin is let go only for an account that is free: with every one held, the run keeps the account it began with.
      const held = isCodexAccountHeld(pinned.resolution.name)
        && settleHolds(buildRotationCandidates(path, Date.now(), env), openAccounts().accountOrder, true).some(c => c.name === pinned.resolution.name && c.unhealthy);
      if (!exhausted && !mirrorExpired && !credentialGone && !unauthorized && !held) { deps.onDecision?.('pinned'); if (!deps.observeOnly) noteCodexBillingDecision(pinned.creditReason); return pinned.resolution; }
      if (!deps.observeOnly) pinnedByRun.delete(runKey);
      if (!deps.observeOnly) debug.log('oauth.codex-account', 'pin-released',
        { account: pinned.resolution.name, why: credentialGone ? 'credential-missing' : unauthorized ? 'unauthorized' : mirrorExpired ? 'mirror-expiring' : held ? 'brain-held' : 'threshold-reached' }, { level: 'warn' });
    }
  }
  const now = Date.now();
  const currentHomeInfo = effectiveCodexHome(current, loadTokens(current.storeKey, path), env);
  const currentHome = currentHomeInfo.home;
  const quotaRead = createQuotaSignalDecisionReader(now);
  const { fleetNamed, accountOrder } = openAccounts();
  const candidates = settleHolds(buildRotationCandidates(path, now, env, quotaRead), accountOrder, deps.observeOnly);
  const currentSignalAttributable = signalAttributableToAccount(currentHomeInfo);
  const currentQuota = currentSignalAttributable && currentHome ? quotaRead(currentHome) : undefined;

  const creditPace = rotationCreditPace(candidates, now);
  const creditsGrant = rotationCreditsGrant(candidates);
  const decision = decideCodexRotation({
    current,
    explicit,
    // ⭐ 기본 ON — «명시적 false 일 때만» 꺼진다.
    enabled,
    disabledProvenance: rotationConfig.state,
    currentReached: currentQuota?.reached,
    currentUsedPercent: currentQuota?.usedPercent,
    resetCreditAvailability: resetCreditAvailability(currentHome, now),
    thresholdPercent: rotationThresholdFromConfig(),
    thresholdPercentByAccount: rotationThresholdsByAccountFromConfig(),
    accountOrder,
    creditsAllowed: creditsGrant.allowed,
    creditReserve: codexCreditReserveFromConfig(),
    creditAccounts: codexCreditAccountsFromConfig().names,
    ...currentCreditsInput(currentQuota),
    candidates,
    // The Pod's order is the host's decided route, including demotions; balancing must not reorder it.
    balanceKey: env.ELANOUS_SUBSTRATE === 'pod' && accountOrder?.length ? undefined : runId,
    accountWeights: accountWeightsForHost(),
    creditPace,
  });
  deps.onDecision?.(decision.reason);
  if (deps.observeOnly) return applyRotation(current, decision);
  observeCodexCreditsStep(creditsGrant, decision, current.name);
  debug.log('codex.rotation', 'credit-pace', {
    active: creditPace.active,
    todaySpent: creditPace.todaySpent,
    target: creditPace.target,
    to: decision.reason === 'credit-pace' ? decision.to?.name ?? current.name : decision.to?.name,
  });
  observeRotation(decision, current.name);
  // 발송 의무는 이 실행 경로에서 잠금 해제까지 기다린 뒤 하루 카운터에 기록한다.
  // CREDIT-SPEND-ORDER(10-12) — «다른 계정의 선불 크레딧으로 옮김»(`rotated` ⊕ creditEntry)도 크레딧 진입이다.
  const creditSpendReason = decision.reason === 'credits-allowed' || decision.reason === 'credit-pace' ? decision.reason
    : decision.reason === 'rotated' && decision.creditEntry ? 'credits-rotated' as const : undefined;
  // CREDIT-BILLING-LABEL(10-14) — 이 판정으로 나가는 호출의 `llm.usage` 가 `billing='credit'` 이 되게 남긴다.
  noteCodexBillingDecision(creditSpendReason);
  if (creditSpendReason && !deps.counterPath && isUnderTestRunner(process.env)) {
    // 시험 러너 가드(autoConsume 의 test-runtime-guard 와 같은 관용구) — 카운터를 주입 안 한 시험이 실제 카운터·송신기에 닿지 않는다.
    debug.log('oauth.codex-account', 'credit-spend-alert-skipped', { account: decision.to?.name ?? current.name, reason: 'test-runtime-guard' });
  } else if (creditSpendReason) {
    notifyCreditSpendStart(decision.to?.name ?? current.name, creditSpendReason, candidates, now,
      deps.counterPath ?? join(codexCredentialRoot(), 'budget', 'codex-credit-spend-alert.json'));
  }
  // 순서 ② — 구독 남은 계정이 없고 리셋권이 있으면 «스스로 1개» 쓴다(일일 상한 · 비동기 · 이번 호출은 종전대로 머문다).
  //   ⛔ 판정이 `reset-credit-available` 일 때만 닿는다 — 구독 남은 계정이 있으면(rotated) 여기 안 온다.
  if (decision.reason === 'reset-credit-available') void autoConsumeCodexResetCredit({ storePath: path });
  const resolved = applyRotation(current, decision);
  if (resolved.source !== 'rotated') forgetRotationNotices(path, current.name, currentHome);
  else if (claimRotationNotice(path, current.name, currentHome, resolved.name, now)) {
    notifyCodexAccountEventWithUsage('rotation', path, now,
      (usageSnapshot) => ({
        from: current.name,
        to: resolved.name,
        reason: decision.reason,
        knownAccountCount: usageSnapshot.knownAccountCount,
        usage: usageSnapshot.accounts,
      }),
      (usageSnapshot) => `🔄 Codex account rotated\nfrom: ${current.name}\nto: ${resolved.name}\nreason: ${decision.reason}\naccountCount: ${usageSnapshot.knownAccountCount}\nusage: ${formatUsageSnapshot(usageSnapshot)}`);
  }
  // `default` nobody named is refused by the caller: pinning it would refuse the run after another account recovers.
  if (runKey && !(fleetNamed.length && resolved.name === 'default')) {
    if (pinnedByRun.size >= PIN_MAX) {
      const oldest = pinnedByRun.keys().next().value;
      if (oldest !== undefined) pinnedByRun.delete(oldest);
    }
    pinnedByRun.set(runKey, {
      resolution: resolved,
      home: effectiveCodexHome(resolved, loadTokens(resolved.storeKey, path), env).home,
      ...(creditSpendReason ? { creditReason: creditSpendReason } : {}),
    });
  }
  return resolved;
}

/** 리셋권 자동 소비 결과 — 소비했거나, 왜 안 했는지(관측 `reset-consume-skipped` 와 같은 이유). */
export type CodexResetAutoConsumeOutcome =
  | { readonly consumed: true; readonly account: string; readonly why: string; readonly usedAfter?: number; readonly ticketsLeft?: number; readonly expiresAt: string | null; readonly todayCount: number; readonly redecision?: string }
  | { readonly consumed: false; readonly reason: 'disabled' | 'daily-cap-reached' | 'test-runtime-guard' | 'mirror-read-only' | 'in-flight' | 'lock-held' | 'no-available-credit' | 'not-due' | 'consume-failed' | 'error'; readonly detail?: string };

export interface CodexResetAutoConsumeDeps {
  readonly storePath?: string;
  readonly now?: number;
  /** ⛔ 테스트는 «반드시» 가짜를 준다 — 안 주면 실물이고, 테스트 러너 안에서는 실물을 «부르지 않는다». */
  readonly consume?: typeof consumeCodexResetCredits;
  readonly list?: typeof listCodexResetCredits;
  /** When a ticket is due. Default = accounts.yaml `reset_ticket` (no such rule = never by itself). */
  readonly rule?: ProviderPolicy['resetTicket'];
  /** Weekly use of the login in this home. Default = a fresh read (its quota signal in a test). */
  readonly used?: (home: string) => Promise<number | undefined>;
  /** 일일 카운터 파일(테스트 격리). 기본 = 자격 뿌리 `budget/codex-reset-auto-consume.json`. */
  readonly counterPath?: string;
  readonly env?: NodeJS.ProcessEnv;
}

/** `llm.codexResetAutoConsumePerDay` — 기본 1 · 0 이면 끔 · 못 읽으면 기본. */
function resetAutoConsumePerDayFromConfig(): number {
  try {
    const v = (configReader().llm as { codexResetAutoConsumePerDay?: unknown } | undefined)?.codexResetAutoConsumePerDay;
    return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : 1;
  } catch { return 1; }
}

const resetTicketRule = (): ProviderPolicy['resetTicket'] => loadLlmAccountPack().pack?.providers['openai-codex']?.resetTicket;

type AutoConsumeState = { day?: string; accounts?: Record<string, number>; count?: number; lastAccount?: string };
function readAutoConsumeState(path: string): AutoConsumeState {
  try { const v: unknown = JSON.parse(readFileSync(path, 'utf8')); return v && typeof v === 'object' ? v as AutoConsumeState : {}; } catch { return {}; }
}
/** Tickets this account used today. A file of the older build has one count for all: it counts for the account it names, or for every one. */
function usedToday(s: AutoConsumeState, day: string, account: string): number {
  if (s.day !== day) return 0;
  if (s.accounts) return s.accounts[account] ?? 0;
  return !s.lastAccount || s.lastAccount === account ? s.count ?? 0 : 0;
}

/** The home of `account` and its login file — null when that file holds another account's login (`eln usage reset`, the ticket counts and
 *  the automatic use all go through a file: one that is not this account's would show, or spend, somebody else's ticket). */
export function codexAccountLoginFile(account: string, home: string, storePath: string = authStorePath()): string | null {
  const file = join(home, 'auth.json');
  const token = loadTokens(codexStoreKey(account), storePath)?.tokens?.accessToken;
  const own = typeof token === 'string' ? extractChatGPTClaims(token)?.accountId : undefined;
  const held = codexAuthFileAccountId(file);
  return own && held && own !== held ? null : file;
}

const weeklyUseNow = async (home: string): Promise<number | undefined> => {
  if (isUnderTestRunner(process.env)) return readQuotaSignalUsedPercent(Date.now(), home);
  const { createCodexFetcher } = await import('../budget/fetchers/codex.js');
  const windows = (await createCodexFetcher({ codexHome: home }).fetch()).windows;
  return (windows.find(w => w.model === undefined) ?? windows[0])?.used;
};

const openTickets = (credits: readonly CodexResetCredit[]): CodexResetCredit[] => credits.filter(c => c.status === 'available' && !c.redeemed_at);

let autoConsumeInFlight = false;

/**
 * 순서 ② «리셋권» — 만료가 가장 이른 계정의 리셋권을 «하나» 쓴다. ⛔ 되돌릴 수 없다.
 * Only a DUE ticket (accounts.yaml `reset_ticket`): that account's week is full enough, or the ticket expires soon.
 * ⛔ 소비는 기존 `consumeCodexResetCredits` 한 연산뿐이다(새 API 경로 없음).
 * ⛔ 계정마다 하루 상한(UTC 일) — 소비 «전»에 칸을 잡는다(실패해도 그날 칸은 쓴 것으로 센다: 되돌릴 수 없는 일은 덜 하는 쪽).
 * 성공 → `codex.rotation reset-consumed` ⊕ 소비 알림 ⊕ 판정을 한 번 다시 돈다(조회 전용).
 * 실패·상한 → `codex.rotation reset-consume-skipped { reason }` — 호출부는 종전대로 크레딧 단계로 간다.
 */
export async function autoConsumeCodexResetCredit(deps: CodexResetAutoConsumeDeps = {}): Promise<CodexResetAutoConsumeOutcome> {
  const skip = (reason: Extract<CodexResetAutoConsumeOutcome, { consumed: false }>['reason'], extra: Record<string, unknown> = {}): CodexResetAutoConsumeOutcome => {
    debug.log('codex.rotation', 'reset-consume-skipped', { reason, ...extra });
    return { consumed: false, reason, ...(typeof extra.detail === 'string' ? { detail: extra.detail } : {}) };
  };
  if (isSimUniverseAccountRotationBlocked(deps.env ?? process.env)) return skip('test-runtime-guard', { simUniverse: true });
  const readPath = deps.storePath ?? codexAccountReadStorePath(authStorePath());
  if (readPath === codexOwnerMirrorAuthPath() || listProviders(readPath).some((key) => isCodexStoreKey(key) && loadTokens(key, readPath)?.source === 'mirror')) return skip('mirror-read-only');
  const cap = resetAutoConsumePerDayFromConfig();
  if (cap <= 0) return skip('disabled', { cap });
  const now = deps.now ?? Date.now();
  const day = new Date(now).toISOString().slice(0, 10);
  const counterPath = deps.counterPath ?? join(codexCredentialRoot(), 'budget', 'codex-reset-auto-consume.json');
  // ⛔⭐ 되돌릴 수 없는 실물 소비를 테스트가 «절대» 못 부르게 — 가짜를 안 줬고 테스트 러너면 멈춘다.
  if ((!deps.consume || !deps.list) && isUnderTestRunner(deps.env ?? process.env)) return skip('test-runtime-guard');
  const due = deps.rule ?? resetTicketRule();
  if (!due) return skip('disabled', { rule: false });
  const consume = deps.consume ?? consumeCodexResetCredits;
  const list = deps.list ?? listCodexResetCredits;
  if (autoConsumeInFlight) return skip('in-flight');
  const lockPath = `${counterPath}.lock`;
  let lockFd: number | undefined;
  autoConsumeInFlight = true;
  try {
    mkdirSync(dirname(counterPath), { recursive: true });
    try { lockFd = openSync(lockPath, 'wx'); } catch {
      // 죽은 프로세스가 남긴 잠금(10분 넘음)은 걷고 한 번만 다시 잡는다 — 안 그러면 자동 소비가 영영 꺼진다.
      try { if (now - statSync(lockPath).mtimeMs > 10 * 60_000) { unlinkSync(lockPath); lockFd = openSync(lockPath, 'wx'); } } catch { /* */ }
      if (lockFd === undefined) return skip('lock-held');
    }
    // 다른 프로세스가 방금 썼을 수 있다 — 잠근 «뒤»에 다시 센다.
    const state = readAutoConsumeState(counterPath);
    const path = deps.storePath ?? codexAccountReadStorePath(authStorePath());
    let earliest: { name: string; home: string; file: string; expiresAt: string | null; expiresMs: number; why: string; used?: number; tickets: number } | undefined;
    const rows = buildRotationCandidates(path, now, deps.env ?? process.env).filter(c => !!c.home);
    const files = rows.map(c => codexAccountLoginFile(c.name, c.home!, path));
    const holds = files.map(f => (f ? codexAuthFileAccountId(f) : null));
    let capped = 0, waiting = 0;
    for (const [i, candidate] of rows.entries()) {
      // Two names on one login: nobody can say whose ticket it would be.
      if (!files[i] || (holds[i] && holds.indexOf(holds[i]!) !== holds.lastIndexOf(holds[i]!))) {
        debug.log('codex.rotation', 'reset-ticket-other-login', { account: candidate.name }, { level: 'warn' });
        continue;
      }
      if (usedToday(state, day, candidate.name) >= cap) { capped++; continue; }
      const listed = await list({ authFilePath: files[i]!, env: { CODEX_HOME: candidate.home } as unknown as NodeJS.ProcessEnv });
      if (!listed.ok) continue;
      const open = openTickets(listed.value.credits);
      const used = open.length ? await (deps.used ?? weeklyUseNow)(candidate.home!).catch(() => undefined) : undefined;
      for (const credit of open) {
        const ms = credit.expires_at ? Date.parse(credit.expires_at) : Number.POSITIVE_INFINITY;
        const expiresMs = Number.isFinite(ms) || ms === Number.POSITIVE_INFINITY ? ms : Number.POSITIVE_INFINITY;
        const soon = expiresMs > now && expiresMs - now < due.useBeforeExpiryHours * 3_600_000;
        if (!soon && !(used !== undefined && used >= due.useAtPercent)) { waiting++; continue; }
        if (!earliest || expiresMs < earliest.expiresMs) earliest = { name: candidate.name, home: candidate.home!, file: files[i]!, expiresAt: credit.expires_at, expiresMs,
          why: soon ? 'expires-soon' : 'week-full', tickets: open.length, ...(used === undefined ? {} : { used }) };
      }
    }
    if (!earliest) return waiting ? skip('not-due', { useAtPercent: due.useAtPercent }) : capped ? skip('daily-cap-reached', { cap }) : skip('no-available-credit');
    const todayCount = usedToday(state, day, earliest.name) + 1;
    const counted = Object.fromEntries(rows.map(c => [c.name, usedToday(state, day, c.name)] as const).filter(([, n]) => n > 0));
    writeFileSync(counterPath, `${JSON.stringify({ day, accounts: { ...counted, [earliest.name]: todayCount }, lastAccount: earliest.name, at: new Date(now).toISOString() })}\n`, 'utf8');
    const result = await consume({ authFilePath: earliest.file, env: { CODEX_HOME: earliest.home } as unknown as NodeJS.ProcessEnv });
    // What the account says afterwards, in the ledger beside the counter: the ticket is gone and the week began again — or not.
    const relisted = await list({ authFilePath: earliest.file, env: { CODEX_HOME: earliest.home } as unknown as NodeJS.ProcessEnv }).catch(() => null);
    const ticketsLeft = relisted?.ok ? openTickets(relisted.value.credits).length : undefined;
    const usedAfter = await (deps.used ?? weeklyUseNow)(earliest.home).catch(() => undefined);
    appendFileSync(join(dirname(counterPath), 'codex-reset-tickets.jsonl'), `${JSON.stringify({ at: new Date(now).toISOString(), account: earliest.name, why: earliest.why, ok: result.ok,
      expiresAt: earliest.expiresAt, usedBefore: earliest.used ?? null, usedAfter: usedAfter ?? null, ticketsBefore: earliest.tickets, ticketsAfter: ticketsLeft ?? null })}\n`);
    if (!result.ok) return skip('consume-failed', { account: earliest.name, kind: result.kind, detail: result.message.slice(0, 200), todayCount });
    const previous = readAvailabilityState(earliest.home);
    const remaining = ticketsLeft ?? (typeof previous === 'number' ? Math.max(0, previous - 1) : undefined);
    if (remaining !== undefined) { try { writeAvailabilityState(remaining, earliest.home); } catch { /* 관측 갱신 실패는 소비를 되돌리지 않는다 */ } }
    debug.log('codex.rotation', 'reset-consumed', { account: earliest.name, why: earliest.why, expiresAt: earliest.expiresAt, todayCount, usedAfter, ticketsLeft });
    notifyCodexResetCreditConsumed({ name: earliest.name }, remaining, { storePath: path, now });
    // 판정을 한 번 다시 돈다 — 조회 전용(관측·고정 없음). 다음 런 판정이 그 계정을 구독으로 고른다.
    let redecision: string | undefined;
    try { redecision = inspectCodexRotation(deps.env ?? process.env, { storePath: path }).reason; } catch { /* 재판정 실패는 소비 결과를 바꾸지 않는다 */ }
    return { consumed: true, account: earliest.name, why: earliest.why, ...(usedAfter === undefined ? {} : { usedAfter }), ...(ticketsLeft === undefined ? {} : { ticketsLeft }), expiresAt: earliest.expiresAt, todayCount, ...(redecision ? { redecision } : {}) };
  } catch (error) {
    return skip('error', { detail: error instanceof Error ? error.message.slice(0, 200) : String(error).slice(0, 200) });
  } finally {
    if (lockFd !== undefined) { try { closeSync(lockFd); } catch { /* */ } try { unlinkSync(lockPath); } catch { /* */ } }
    autoConsumeInFlight = false;
  }
}

/** The owner host's look at the tickets, once per `reset_ticket.check_every_min` (hooked on `eln usage status-cache`). Every account that is
 *  due uses one; the login that `CODEX_HOME` points at names nobody here. Null = not this host's turn. */
export async function checkCodexResetTickets(deps: CodexResetAutoConsumeDeps & { readonly owner?: boolean } = {}): Promise<readonly CodexResetAutoConsumeOutcome[] | null> {
  const every = (deps.rule ?? resetTicketRule())?.checkEveryMin;
  if (every === undefined || !(deps.owner ?? isCodexTokenOwnerHost())) return null;
  const world = deps.env ?? process.env;
  if (isSimUniverseAccountRotationBlocked(world) || ((!deps.consume || !deps.list) && isUnderTestRunner(world))) return null;
  const now = deps.now ?? Date.now();
  // Its own file: the counter of used tickets is written under a lock by the automatic use, and a second writer could wipe today's count.
  const checkedPath = join(deps.counterPath ? dirname(deps.counterPath) : join(codexCredentialRoot(), 'budget'), 'codex-reset-checked.json');
  let checked: unknown;
  try { checked = (JSON.parse(readFileSync(checkedPath, 'utf8')) as { atMs?: unknown }).atMs; } catch { /* never looked */ }
  if (typeof checked === 'number' && now >= checked && now - checked < every * 60_000) return null;
  mkdirSync(dirname(checkedPath), { recursive: true });
  writeFileSync(checkedPath, `${JSON.stringify({ atMs: now })}\n`, 'utf8');
  const { CODEX_HOME: _home, ...env } = world;
  const out: CodexResetAutoConsumeOutcome[] = [];
  for (let last: CodexResetAutoConsumeOutcome | undefined; !last || last.consumed;) { last = await autoConsumeCodexResetCredit({ ...deps, env: env as NodeJS.ProcessEnv }); out.push(last); }
  return out;
}

/**
 * ⛔⭐⭐⭐⭐⭐ **회전한 계정을 «자식 env»로만 내려보낸다** (2026-08-07 · 크레딧 유출 차단).
 *
 * 왜 이것이 있나 — 경로가 «둘»인데 회전이 «하나»에만 닿고 있었다(RFC §8 ⑴ 이 그 둘을 이미 갈라 놨다):
 * ```
 * 경로 A · API provider   loadTokens('openai-codex…') → Bearer   ⇒ 회전이 «닿는다»
 * 경로 B · codex 바이너리  $CODEX_HOME/auth.json 을 읽는다        ⇒ 회전이 «안 닿았다»
 * ```
 * ⇒ 🚨 그래서 리밋에 걸린 계정으로 ACP 자식이 «계속» 쐈고, 그 계정에 크레딧이 남아 있으면
 *   플랜이 아니라 ***유료 크레딧이 소모된다***(2026-08-07 실측: default 는 주간 100% ⊕ 잔액 4974).
 *
 * ⛔⭐⭐ **`process.env` 를 «안» 바꾼다**(RFC §8 ⑵ 불변식) — 바꾸면 같은 프로세스의 미러 쓰기와
 *   계정별 쿼터 측정이 «조용히» 끌려간다. 여기서 내는 것은 자식에게 얹을 «덧칠»뿐이다.
 * ⭐ 「회전했을 때만 낸다」는 «판정»은 순수 함수 `rotatedChildEnv` 가 한다 — 이 함수는
 *   그 함수가 볼 것을(출처 ⊕ 실효 홈) «모아» 줄 뿐이다. 이 파일이 이미 쓰는 갈래와 같다.
 * ⛔ 실패는 삼킨다 — 이 덧칠이 실패해서 ACP 가 «안 뜨는» 일은 없어야 한다.
 *   ⚠️ 다만 «조용히» 삼키지 않는다: 왜 못 냈는지를 관측에 남긴다(안 그러면 빈 덧칠과
 *   「회전 안 함」이 사후에 «안 갈린다» — 오늘 이 트랙이 두 번 만난 형태다).
 */
export function rotatedCodexChild(
  env: NodeJS.ProcessEnv = process.env,
  /** ⛔ 테스트 격리 심 — `resolveCodexAccountForRun` 과 «같은 형태»로 받는다(재발명 0). */
  deps: { readonly storePath?: string } = {},
): { readonly env: Record<string, string>; /** the account the child runs on · null = unknown */ readonly account: string | null } {
  try {
    const storePath = deps.storePath ?? codexAccountReadStorePath(authStorePath());
    const account = resolveCodexAccountForRun(env, deps);
    // a named account's own folder stays: a hand's home links to that login and carries its own daemon
    const callerHome = !isSimUniverseAccountRotationBlocked(env) && account.name !== 'default' && !effectiveCodexAccountName(env)
      && callerCodexLogin(env, storePath).name === account.name ? env.CODEX_HOME?.trim() : undefined;
    const home = callerHome ?? effectiveCodexHome(account, loadTokens(account.storeKey, storePath), env).home;
    const patch = rotatedChildEnv(account.source, home);
    // No home here = the child runs on the CLI's own ~/.codex, whichever account was chosen.
    if (!patch.CODEX_HOME && !env.CODEX_HOME?.trim() && account.name !== 'default') { assertDefaultWasNamed('default', undefined, storePath); assertCodexAccountAllowed('default'); }
    return { env: patch, account: account.name };
  } catch (error) {
    if (error instanceof CodexAccountRefusedError) throw error;
    debug.log('oauth.codex-account', 'child-env-failed', {
      reason: error instanceof Error ? error.message.slice(0, 120) : String(error).slice(0, 120),
    }, { level: 'warn' });
    if (!isSimUniverseAccountRotationBlocked(env)) {
      const storePath = deps.storePath ?? codexAccountReadStorePath(authStorePath());
      let name: string | undefined;
      try { name = callerCodexLogin(env, storePath).name; } catch { name = effectiveCodexAccountName(env); }
      if (!env.CODEX_HOME?.trim() || !name) assertDefaultWasNamed('default', name, storePath);
      if (!env.CODEX_HOME?.trim()) assertCodexAccountAllowed('default');
    }
    return { env: {}, account: null };
  }
}

export function rotatedCodexChildEnv(env: NodeJS.ProcessEnv = process.env, deps: { readonly storePath?: string } = {}): Record<string, string> {
  return rotatedCodexChild(env, deps).env;
}

export interface StoredCodexAccount { name: string; storeKey: string; authMode?: string; source?: 'mirror' }

/**
 * 정본 스토어가 «아는» codex 계정 전부.
 * ⛔⭐⭐ 3R must-fix: 종전엔 `['openai-codex']` 하나만 훑어 «이름 계정을 전부 누락»했다
 *   ⇒ `import` 로 들인 계정이 스토어에는 있는데 `account list` 에는 «없다»고 나왔다.
 *   실측(2026-08-05 18:0x): 스토어 키 `openai-codex | openai-codex:team` · 목록 산출은 `default` 하나.
 *   ***조회는 계정별로 안 되고 실행만 되던 것 — 이 PR 이 고치려던 것의 정확한 반대 방향이다.***
 * ⛔ 토큰은 «안» 돌려준다 — 이름과 모드만. ⛔ 비-codex provider 는 안 섞는다.
 * ⛔ 접미가 «부적격»인 키(`openai-codex:` · 구분자 섞인 이름)는 계정으로 «안» 센다(5R should-fix) —
 *   import 가 만들 수 없는 형태이므로, 손으로 편집된 스토어를 계정처럼 보여 주지 않는다.
 */
export function listCodexAccountsInStore(storePath?: string, now = Date.now()): StoredCodexAccount[] {
  const path = storePath ?? codexAccountReadStorePath(authStorePath());
  return listProviders(path)
    .filter((key) => isCodexStoreKey(key) && !repeatsNamed(key, path)
      && (key === 'openai-codex' || isValidAccountName(accountNameFromStoreKey(key))))
    .map((key) => {
      const s = loadTokens(key, path);
      if (s && (s.source === 'mirror' || path === codexOwnerMirrorAuthPath())) {
        try { readCodexOwnerAccessMirror(key, { path, now }); }
        catch { return null; }
      }
      return s
        ? { name: accountNameFromStoreKey(key), storeKey: key, ...(s.authMode ? { authMode: s.authMode } : {}), ...(s.source ? { source: s.source } : {}) }
        : null;
    })
    .filter((r): r is StoredCodexAccount => r !== null);
}

/**
 * ⛔⭐⭐⭐ **codex 축이 끝난 뒤 «어디로» 가나** — 체인 판정의 «수집기».
 *
 * 판정 «자체»는 순수 함수(`decideFallback`)가 한다. 이 함수는 그 함수가 볼 것을 모은다:
 * 회전 판정 결과 ⊕ config 체인 ⊕ grok 자격. ⇒ 「무엇을 보고 정했나」가 인자로 남는다.
 * (이 파일이 `resolveCodexAccountForRun` 에서 이미 쓰는 갈래와 «같은 형태»다 — 재발명 0.)
 *
 * ⛔ 기본 체인은 `['codex-rotate']` 이라 **옵션을 안 켠 사용자에겐 항상 `stay`** 다(무변경).
 * ⛔ 실패는 삼키되 «조용히»는 아니다 — 못 정했으면 그 사실을 관측에 남기고 `stay` 로 답한다.
 *   (판정이 못 돌아서 백엔드가 안 뜨는 일은 없어야 한다.)
 */
/** CODEX-CREDITS-STEP 관측 — 회전이 «구독이 다 찬» 판정에 닿았을 때만(크레딧으로 갔든 · 칸을 못 써 건너뛰었든) 한 줄.
 *  ⛔ 비밀·홈 경로를 넣지 않는다(계정 이름 · 이유 · 건너뛴 칸). */
function observeCodexCreditsStep(
  grant: RotationCreditsGrant,
  decision: { readonly reason: string; readonly to?: RotationCandidate; readonly accountThresholds?: readonly { readonly name: string; readonly status: string }[] },
  currentName: string,
): void {
  if (grant.via === 'policy') return;
  // 회전이 «크레딧 계정»으로 옮겼나 — 고른 계정의 구독 창이 이미 찼으면 크레딧 회전이다(구독 회전과 가른다).
  const toStatus = decision.to ? decision.accountThresholds?.find((row) => row.name === decision.to!.name)?.status : undefined;
  const creditRotation = decision.reason === 'rotated' && (toStatus === 'reached' || toStatus === 'threshold-reached');
  if (grant.via === 'chain-step' && (decision.reason === 'credits-allowed' || creditRotation)) {
    debug.log('oauth.fallback-chain', 'codex-credits-step', {
      site: 'rotation', outcome: 'credits', rotationReason: decision.reason, from: currentName, to: decision.to?.name ?? currentName,
      skipped: grant.skipped, creditAccountCount: grant.creditAccountCount,
    }, { level: 'warn' });
  } else if (grant.via === 'none' && decision.reason === 'no-candidate' && grant.why === 'codex-credits-unavailable') {
    debug.log('oauth.fallback-chain', 'codex-credits-step', {
      site: 'rotation', outcome: 'skipped', rotationReason: decision.reason, why: grant.why,
    });
  }
}

/** 크레딧 잔액이 «확인된» codex 계정 이름(잔액 > 0 · 보유 ≠ false · 홈을 안다). 잔액을 모르면 넣지 않는다 — 돈이라 fail-closed.
 *  (budget-gate `codexCreditCandidate` 와 같은 자.) */
export function codexCreditAccountNames(candidates: readonly RotationCandidate[], reserve = 0, allow?: readonly string[]): string[] {
  return creditCandidatesByBalance(candidates, reserve, allow).map((c) => c.name);
}

/** 명시 계정 «자신»의 크레딧 잔액이 확인되나(잔액 > 0 · 보유 ≠ false) — 신호를 귀속 못 하면 후보 목록의 같은 이름 줄. */
function explicitAccountHasCredits(snapshot: {
  readonly current: { readonly name: string };
  readonly candidates: readonly RotationCandidate[];
  readonly currentCreditBalance?: number;
  readonly currentHasCredits?: boolean;
}, reserve = 0, allow?: readonly string[]): boolean {
  // CODEX-CREDIT-ACCOUNTS — 명시 계정이라도 목록 밖이면 크레딧 ✗(구독 전용).
  if (!codexCreditAccountAllowed(snapshot.current.name, allow)) return false;
  const self = snapshot.candidates.find((c) => c.name === snapshot.current.name);
  const balance = snapshot.currentCreditBalance ?? self?.creditBalance;
  const has = snapshot.currentHasCredits ?? self?.hasCredits;
  return typeof balance === 'number' && Number.isFinite(balance) && balance > reserve && has !== false;
}

/** 명시 계정 자신을 후보 모양으로 — 홈을 모르면 없다(그때는 호스트 홈 그대로). */
function explicitAccountCandidate(snapshot: {
  readonly current: { readonly name: string; readonly storeKey: string };
  readonly currentHome?: string;
  readonly candidates: readonly RotationCandidate[];
}): RotationCandidate | undefined {
  const self = snapshot.candidates.find((c) => c.name === snapshot.current.name && c.home.length > 0);
  if (self) return self;
  const home = snapshot.currentHome?.trim();
  return home ? { name: snapshot.current.name, storeKey: snapshot.current.storeKey, home, reached: undefined } : undefined;
}

/** 잔액이 가장 많은(확인된) 계정 — 크레딧 칸이 실제로 쓸 계정. */
function richestCreditCandidate(candidates: readonly RotationCandidate[], reserve = 0, allow?: readonly string[]): RotationCandidate | undefined {
  return creditCandidatesByBalance(candidates, reserve, allow)[0];
}

/**
 * CLAUDE-FAILOVER-FU — 체인에 `claude-pty` 칸이 «있을 때만» 런 원장의 최근 표본을 읽어 성숙도를 낸다.
 *
 * ⛔ 다른 체인에서는 원장을 «안 읽는다» — 비용도 0 이고, claude 를 안 쓰는 구성의 판정 입력도 안 바뀐다.
 * ⛔ 읽기 실패·표본 결손을 «전환 가능»으로 접지 않는다 — `judgeClaudePtyMaturity(null)` 이
 *   `sample-unreadable`(미성숙)을 내고, 판정은 `claude-pty-immature` 로 닫힌다.
 * ⛔ 예외도 삼켜 미성숙으로 닫는다 — 원장 I/O 때문에 폴백 판정 자체가 죽으면 안 된다.
 */
function claudePtyMaturityForChain(
  chain: readonly FallbackStep[],
  ledger: UsageOutcomesDeps | undefined,
): ClaudePtyMaturity | undefined {
  if (!chain.includes('claude-pty')) return undefined;
  try {
    // This ledger-backed collector is only needed for the claude-pty fallback step.
    // Keep the synchronous fallback API while deferring the large run-ledger subtree.
    const { collectClaudePtyMaturitySample, judgeClaudePtyMaturity } = requireFromHere('./claude-pty-maturity.js') as typeof import('./claude-pty-maturity.js');
    return judgeClaudePtyMaturity(collectClaudePtyMaturitySample(ledger ?? {}));
  } catch (error) {
    debug.log('oauth.claude-pty', 'maturity-read-failed', {
      reason: error instanceof Error ? error.message.slice(0, 120) : String(error).slice(0, 120),
    }, { level: 'warn' });
    return { mature: false, why: 'sample-unreadable' };
  }
}

export function resolveRunFallback(
  env: NodeJS.ProcessEnv = process.env,
  deps: {
    readonly storePath?: string;
    readonly grokAvailable?: boolean;
    /** ⛔ grok «잔량» seam — 안 주면 재지 «않고» 'unknown' 이다(이 판정은 네트워크를 안 친다). */
    readonly grokQuota?: 'usable' | 'exhausted' | 'unknown';
    /** OpenRouter 키 «존재» seam(테스트 격리) — 안 주면 `getOpenRouterApiKey()` 로 잰다. 키 값은 기록하지 않는다. */
    readonly openrouterAvailable?: boolean;
    /** Z.ai 키 «존재» seam(테스트 격리) — 안 주면 키 존재만 잰다. */
    readonly zaiAvailable?: boolean;
    /** codex 크레딧 잔액 «확인» seam — 안 주면 회전 후보의 크레딧 신호(잔액 > 0 · 보유 ≠ false)로 잰다. */
    readonly codexCreditsAvailable?: boolean;
    /** ⛔ 런 원장 «읽기» seam — 체인에 `claude-pty` 가 있을 때만 쓴다. 안 주면 실제 런 원장을 읽는다. */
    readonly claudePtyLedger?: UsageOutcomesDeps;
  } & Pick<FallbackInput, 'currentStep' | 'currentCredentialRateLimited'> = {},
): FallbackDecision {
  try {
    const snapshot = inspectCodexRotation(env, deps.storePath ? { storePath: deps.storePath } : {});
    let rotation: RotationOutcome;
    if ((snapshot.reason === 'rotated' || snapshot.reason === 'reset-credit-unknown' || snapshot.reason === 'credit-pace') && snapshot.to) {
      // ⛔ 스냅샷은 이름만 준다 — 후보 목록에서 «그 객체»를 되찾는다(홈까지 필요하다).
      const to = snapshot.candidates.find((c) => c.name === snapshot.to);
      rotation = to ? { reason: snapshot.reason, to } : { reason: 'no-candidate' };
    } else if (
      snapshot.reason === 'explicit'
      || snapshot.reason === 'disabled'
      || snapshot.reason === 'not-reached'
      || snapshot.reason === 'credit-pace'
      || snapshot.reason === 'reset-credit-available'
      || snapshot.reason === 'no-candidate'
    ) {
      rotation = { reason: snapshot.reason };
    } else if (snapshot.reason === 'credits-allowed') {
      // 크레딧으로 머문다 — 폴백 판정엔 «한도 안»과 같다(체인을 타지 않는다).
      rotation = { reason: 'not-reached' };
    } else {
      rotation = { reason: 'no-candidate' };
    }

    const llm = configReader().llm;
    const normalized = effectiveFallbackChain(llm?.fallbackChain, llm?.provider);
    const { dropped, usedDefault } = normalized;
    // 대표 정책 `within-quota` — codex 밖으로 폴백하지 않는다(회전만). 전부 차면 멈춘다.
    const quotaPolicy = codexQuotaPolicyFromConfig();
    // A non-Codex primary has no Codex quota to enforce. Only its implicit
    // provider default bypasses the Codex fallback policy; an explicit chain
    // continues to obey the existing within-quota contract.
    const nonCodexProviderDefault = usedDefault
      && (llm?.provider === 'glm' || llm?.provider === 'zai' || llm?.provider === 'openrouter')
      && fallbackChainForProvider(llm?.provider) !== undefined;
    const chain = codexPolicyAllowsFallback(quotaPolicy) || nonCodexProviderDefault
      ? normalized.chain
      : normalized.chain.filter((step) => step === 'codex-rotate');
    // ⛔ grok 가용성은 «호출자가 확정»해서 줄 수 있다(테스트 격리). 안 주면 여기서 잰다.
    // ⛔ «가용성 판정»이라 갱신을 유도하지 않는다 — 「자격이 있나」만 묻지 「지금 쓸 수 있나」를 묻지 않는다.
    //   (쓸 수 있는지는 실제 요청 경로가 접힌 해석으로 확인한다.)
    const grokAvailable = deps.grokAvailable ?? grokCredentialPresent();
    // ⛔ 「지금 쓸 수 있나」는 «자격과 다른 축»이다. 안 주면 'unknown' — 그리고 unknown 은 «통과»다.
    //   ⇒ 「모르고 갔다」와 「알고 갔다」가 관측에서 갈린다(아래 grokQuota).
    const grokQuota = deps.grokQuota ?? readCachedGrokQuota();
    const fallbackModel = llm?.openrouter?.fallbackModel
      ?? (llm?.provider === 'openrouter' ? llm.model : undefined);
    // SUBSCRIPTION-EXHAUST-REROUTE — 크레딧 예비분에 닿은 «넘김»은 OpenRouter 가 먼저다(대표 OP 10-11: grok 이 아니다).
    //   운영 체인 `['codex-rotate','grok']` 에는 openrouter 칸이 없다 ⇒ 이 경로에만 codex 바로 뒤에 openrouter 를 끼운다
    //   (나머지 칸은 그 뒤 · 키가 없으면 종전 체인으로). 모델은 `llm.openrouter.fallbackModel`, 없으면 «중» 기본 GLM.
    //   ⛔ 정책이 within-quota 면 체인 밖으로 안 나간다(종전 규칙 그대로).
    const reserveHit = snapshot.creditReserveHit;
    const reserveReroute = reserveHit !== undefined && codexPolicyAllowsFallback(quotaPolicy);
    // 구독이 다 찬 함대만 grok 으로 접는다(#37223 · 설정된 zai 를 건너뜀).
    // 예비분 넘김(openrouter)과 설정된 codex-credits 칸은 그 접기보다 앞이다.
    const allCodexUnavailable = !reserveReroute
      && !chain.includes('codex-credits')
      && snapshot.reason === 'no-candidate'
      && snapshot.candidates.length > 0 && chain.includes('grok')
      && (llm?.provider === undefined || llm.provider === 'auto' || llm.provider === 'openai-codex');
    const effectiveChain: readonly FallbackStep[] = reserveReroute
      ? ['codex-rotate', 'openrouter', ...chain.filter((step) => step !== 'codex-rotate' && step !== 'openrouter')]
      : allCodexUnavailable
        ? ['codex-rotate', 'grok']
        : chain;
    const openrouterFallbackModel = typeof fallbackModel === 'string' && fallbackModel.trim()
      ? fallbackModel
      : reserveReroute ? CREDIT_RESERVE_OPENROUTER_MODEL : undefined;
    const openrouterAvailable = effectiveChain.includes('openrouter')
      && (deps.openrouterAvailable ?? Boolean(getOpenRouterApiKey()?.trim()));
    const zaiAvailable = effectiveChain.includes('zai') && (deps.zaiAvailable ?? zaiStandsBy());
    // CODEX-CREDITS-STEP — 체인에 그 칸이 있을 때만 잰다(없으면 판정이 안 읽는다). 잔액을 «모르면» 없다고 본다(돈 · fail-closed).
    //   ⛔ 사람이 계정을 «명시»했으면 그 계정의 잔액만 본다 — 다른 계정 잔액으로 칸을 열고 명시 계정으로 쏘면 fail-closed 가 깨진다.
    const explicitAccount = snapshot.reason === 'explicit';
    const creditReserve = codexCreditReserveFromConfig();
    const creditAllow = codexCreditAccountsFromConfig().names;
    const creditAccounts = !effectiveChain.includes('codex-credits') ? []
      : explicitAccount ? (explicitAccountHasCredits(snapshot, creditReserve, creditAllow) ? [snapshot.current.name] : [])
      : codexCreditAccountNames(snapshot.candidates, creditReserve, creditAllow);
    const codexCreditsAvailable = effectiveChain.includes('codex-credits') && (deps.codexCreditsAvailable ?? creditAccounts.length > 0);
    // CLAUDE-FAILOVER-FU — 체인에 `claude-pty` 가 «있을 때만» 원장 성숙도를 재서 판정 입력에 싣는다.
    //   ⛔ 없으면 `undefined` 이고 판정은 종전 그대로다(수집 0회 · 판정식 무변경).
    const claudePtyMaturity = claudePtyMaturityForChain(effectiveChain, deps.claudePtyLedger);
    const fallbackBase = {
      rotation, chain: effectiveChain, grokAvailable, grokQuota, openrouterFallbackModel, openrouterAvailable, zaiAvailable, codexCreditsAvailable,
      ...(claudePtyMaturity ? { claudePtyMaturity } : {}),
    };
    const fallbackInput: FallbackInput = deps.currentCredentialRateLimited === true && deps.currentStep
      ? { ...fallbackBase, currentStep: deps.currentStep, currentCredentialRateLimited: true }
      : { ...fallbackBase, ...(deps.currentStep ? { currentStep: deps.currentStep } : {}) };
    const judged = decideFallback(fallbackInput);
    // CODEX-CREDITS-STEP — 칸에 닿았으면 «어느 계정 크레딧으로» 갈지도 정한다(잔액 많은 순 · 홈을 안다).
    //   런타임 재시도(grok 429)는 회전을 다시 거치지 않으므로 여기서 계정을 실어 보내야 자식이 그 계정으로 뜬다.
    //   ⛔ 사람이 계정을 «명시»했으면(explicit) 계정을 바꾸지 않는다 — 의도가 이긴다(그 계정 그대로 크레딧).
    //   명시 계정이면 «그 계정»의 홈을 싣는다 — 계정은 안 바꾸되, 잔액을 확인한 계정과 발사 홈이 갈리지 않게.
    const creditTo = judged.action !== 'codex-credits' ? undefined
      : explicitAccount ? explicitAccountCandidate(snapshot)
      : richestCreditCandidate(snapshot.candidates, creditReserve, creditAllow);
    const decision: FallbackDecision = judged.action === 'codex-credits' && creditTo ? { ...judged, to: creditTo } : judged;
    if (reserveHit) {
      debug.log('llm.codex', 'credit-reserve-hit', {
        balance: reserveHit.balance, reserve: reserveHit.reserve,
        next: decision.action === 'switch-backend' ? decision.backend : decision.action === 'codex-rotate' ? 'codex-rotate' : decision.action === 'codex-credits' ? 'codex-credits' : `stay:${decision.why}`,
        ...(decision.action === 'switch-backend' && decision.backend === 'openrouter' ? { model: decision.model } : {}),
        openrouterAvailable, rerouted: reserveReroute,
      }, { level: 'warn' });
    }
    // tier-map 칸(가격·창 근거) — 유료 전환은 «무슨 값으로 가는지»를 관측에 남긴다. 미등록이면 'unregistered'.
    const openrouterSpec = decision.action === 'switch-backend' && decision.backend === 'openrouter'
      ? lookupOpenRouterModelSpec(decision.model) : undefined;

    debug.log('oauth.fallback-chain', 'decide', {
      rotationReason: rotation.reason,
      chain: effectiveChain, usedDefault, quotaPolicy,
      ...(reserveHit ? { creditReserveHit: true } : {}),
      rotationResult: rotation.reason,
      // ⛔⭐ 「안 줬다」를 «false 로 접지 않는다»(무인 리뷰 must-fix · UNKNOWN-DEFAULT).
      //   호출자가 이 값을 생략하면 그것은 「한도가 아니었다」가 «아니라» ***「안 쟀다」***다.
      //   📌 오늘 같은 축에서 그 병을 이미 한 번 고쳤다(`OBS-T188` — 「못 쟀다」가 「0%」로 접힌 것).
      credentialRateLimited: fallbackInput.currentCredentialRateLimited === undefined
        ? 'unknown'
        : fallbackInput.currentCredentialRateLimited === true,
      selectedChainStep: decision.action === 'codex-rotate' ? 'codex-rotate' : decision.action === 'switch-backend' ? decision.backend : decision.action === 'codex-credits' ? 'codex-credits' : null,
      ...(dropped.length > 0 ? { droppedSteps: dropped } : {}),
      grokAvailable,
      grokQuota,
      ...(effectiveChain.includes('openrouter') ? { openrouterAvailable, openrouterModelConfigured: Boolean(openrouterFallbackModel?.trim()) } : {}),
      action: decision.action,
      ...(decision.action === 'switch-backend' ? { backend: decision.backend } : {}),
      ...(decision.action === 'switch-backend' && decision.backend === 'openrouter'
        ? { model: decision.model, modelSpec: openrouterSpec ? `${openrouterSpec.label} · ${openrouterSpec.rationale}` : 'unregistered' }
        : {}),
      ...(decision.action === 'stay' ? { why: decision.why } : {}),
      ...(decision.action === 'codex-rotate' ? { to: decision.to.name } : {}),
    });
    // 칸에 «닿았나» — 판정이 체인을 걸었고(한도 오류 재시도 · codex 축이 끝남) 그 걸음이 칸을 지났나.
    //   최종 결정과 무관하다: 칸을 건너뛰고 뒤 칸으로 갔든, 뒤 칸까지 못 써 머물렀든 도달은 도달이다.
    const selectedStep: FallbackStep | undefined = decision.action === 'switch-backend'
      ? (decision.backend === 'claude' ? 'claude-pty' : decision.backend) : undefined;
    const walked = fallbackInput.currentCredentialRateLimited === true
      || rotation.reason === 'no-candidate' || rotation.reason === 'disabled' || rotation.reason === 'reset-credit-available'
      || ('to' in rotation && !chain.includes('codex-rotate'));
    const walkStart = fallbackInput.currentCredentialRateLimited === true ? fallbackInput.currentStep : 'codex-rotate';
    const walkIdx = walkStart === undefined ? -1 : chain.indexOf(walkStart);
    const walkRest = walkIdx === -1 ? chain : chain.slice(walkIdx + 1);
    const reachedCredits = walked && walkRest.includes('codex-credits')
      && (selectedStep === undefined || walkRest.indexOf('codex-credits') < walkRest.indexOf(selectedStep));
    if (reachedCredits && decision.action !== 'codex-credits') {
      // 칸에 «닿았지만» 잔액 확인된 계정이 없어 못 썼다 — 실패한 도달도 이유와 함께 남긴다.
      debug.log('oauth.fallback-chain', 'codex-credits-step', {
        site: 'chain', outcome: 'skipped', why: 'codex-credits-unavailable', next: selectedStep ?? null, rotationReason: rotation.reason, quotaPolicy, chain,
        grokAvailable, grokQuota, currentStep: fallbackInput.currentStep ?? null,
        credentialRateLimited: fallbackInput.currentCredentialRateLimited === true,
      });
    }
    if (decision.action === 'codex-credits') {
      // ⭐ 체인이 «마지막 칸»(유료)에 닿을 때마다 한 줄 — 왜 앞 칸들을 못 썼나를 값으로(비밀·홈 경로 없음).
      debug.log('oauth.fallback-chain', 'codex-credits-step', {
        site: 'chain', outcome: 'credits',
        to: decision.to?.name ?? null,
        rotationReason: rotation.reason,
        quotaPolicy,
        chain,
        skipped: decision.skipped,
        grokAvailable,
        grokQuota,
        currentStep: fallbackInput.currentStep ?? null,
        credentialRateLimited: fallbackInput.currentCredentialRateLimited === true,
        creditAccountCount: deps.codexCreditsAvailable === undefined ? creditAccounts.length : 'seam',
      }, { level: 'warn' });
      emitDecision({
        kind: 'ROUTE',
        what: '공급자 codex(크레딧) — 체인 마지막 칸',
        reason: `회전 ${rotation.reason} · 정책 ${quotaPolicy} · 건너뜀 ${decision.skipped.map((x) => `${x.step}:${x.why}`).join(', ') || '없음'}${fallbackInput.currentCredentialRateLimited ? ' · 한도 오류' : ''}`,
        purpose: '구독·grok 이 모두 막혀 선불 크레딧으로 작업을 이어 간다',
        target: 'openai-codex(credits)',
        paths: chain.length,
      });
    } else if (decision.action === 'switch-backend') {
      const openrouterNote = decision.backend === 'openrouter'
        ? ` · API 과금 ${decision.model} (${openrouterSpec ? `${openrouterSpec.label} · ${openrouterSpec.rationale}` : 'tier-map 미등록'})`
        : '';
      emitDecision({
        kind: 'ROUTE',
        what: `공급자 전환 codex → ${decision.backend}`,
        reason: `회전 ${rotation.reason} · 정책 ${quotaPolicy}${openrouterNote}${fallbackInput.currentCredentialRateLimited ? ' · 한도 오류' : ''}`,
        purpose: '작업을 멈추지 않고 이어 간다',
        target: decision.backend,
        paths: chain.length,
      });
    } else if (decision.action === 'stay' && rotation.reason === 'no-candidate' && !codexPolicyAllowsFallback(quotaPolicy)) {
      emitDecision({
        kind: 'ESCALATE',
        what: 'codex 계정 전부 한도 — 멈춤',
        reason: '정책 within-quota(한도 안에서만)',
        purpose: '크레딧·다른 공급자로 비용을 쓰지 않는다',
        target: '사람(리셋 대기)',
      });
    }
    return decision;
  } catch (err) {
    debug.log('oauth.fallback-chain', 'decide-failed', {
      message: (err as Error)?.message,
    }, { level: 'warn' });
    return { action: 'stay', why: 'not-reached' };
  }
}
