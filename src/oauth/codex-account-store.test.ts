// 회전 스냅샷의 홈 해석 — 쿼터 새로고침과 «같은 정본»(`effectiveCodexHome`)을 쓰는지 문다.
//
// 결함 모양: 기본 계정은 `codexHome` 이 기록되지 않아도 규칙(`CODEX_HOME || ~/.codex`)으로
// 홈이 정해져 있는데, 스냅샷이 저장된 값만 보면 usedPercent/resetCredit 가 미지가 되어
// 회전이 `reset-credit-unknown` 으로 건강한 기본 계정에서 도망친다.

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnRealCli } from '../testing/real-cli-spawn.js';
import { writeAvailabilityState, writeQuotaSignal } from '../budget/codex-reset-credit-state.js';
import { readAccountWindowSnapshot } from '../model-tier/account-window-snapshot.js';
import { planWorkRoute, windowAccountChildEnv } from '../self-implement/work-route.js';
import type { RunLedgerEntry } from '../self-implement/run-ledger.js';
import { debug } from '../debug/log.js';
import { resetLiveDetailCacheForTesting, writeLiveDetail } from '../live/detail-switch.js';
import { saveTokens } from './store.js';
import { recordCodexUnauthorized } from './codex-account-health.js';
import {
  _resetCodexRotationPinForTesting,
  _setCodexAccountOutboundSenderForTesting,
  _setCreditSpendAlertLockWaitMsForTesting,
  _setRotationConfigReaderForTesting,
  autoConsumeCodexResetCredit,
  checkCodexResetTickets,
  codexAccountLoginFile,
  inspectCodexRotation,
  notifyCodexResetCreditConsumed,
  resolveCodexAccountForRun,
  resolveRunFallback,
} from './codex-account-store.js';

const madeDirs: string[] = [];
const original = {
  state: process.env.ELANOUS_STATE_DIR,
  home: process.env.CODEX_HOME,
  account: process.env.ELANOUS_CODEX_ACCOUNT,
  run: process.env.ELANOUS_RUN_ID,
};

beforeEach(() => {
  // ⛔ 모든 시험이 기본으로 새 임시 뿌리를 쓴다(12-03) — isolatedRoot 를 안 부르는 시험이 자리 패널이 내보낸
  //   운영 ELANOUS_STATE_DIR(~/.elanous)에 resource-facts 적용 보고를 남겼다. isolatedRoot 는 그 위에 다시 세운다.
  isolatedRoot('codex-account-store-');
  delete process.env.ELANOUS_CODEX_ACCOUNT;
  delete process.env.ELANOUS_RUN_ID;
  _setCodexAccountOutboundSenderForTesting(() => true);
});

afterEach(() => {
  if (original.state === undefined) delete process.env.ELANOUS_STATE_DIR;
  else process.env.ELANOUS_STATE_DIR = original.state;
  if (original.home === undefined) delete process.env.CODEX_HOME;
  else process.env.CODEX_HOME = original.home;
  if (original.account === undefined) delete process.env.ELANOUS_CODEX_ACCOUNT;
  else process.env.ELANOUS_CODEX_ACCOUNT = original.account;
  if (original.run === undefined) delete process.env.ELANOUS_RUN_ID;
  else process.env.ELANOUS_RUN_ID = original.run;
  _setRotationConfigReaderForTesting(null);
  _setCodexAccountOutboundSenderForTesting(null);
  _resetCodexRotationPinForTesting();
  for (const dir of madeDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function isolatedRoot(label: string): string {
  const root = mkdtempSync(join(tmpdir(), label));
  madeDirs.push(root);
  process.env.ELANOUS_STATE_DIR = root;
  return root;
}

function tokens() {
  return { accessToken: 'a', refreshToken: 'r', expiresAt: null };
}

test('a rejected run-pinned default grant rotates to a healthy account', () => {
  const root = isolatedRoot('codex-rejected-pin-');
  const defaultHome = join(root, 'default');
  const teamHome = join(root, 'team');
  mkdirSync(defaultHome, { recursive: true });
  mkdirSync(teamHome, { recursive: true });
  const storePath = join(root, 'auth.json');
  saveTokens('openai-codex', tokens(), { mirrorCodex: false, codexHome: defaultHome }, storePath);
  const env = { CODEX_HOME: defaultHome, ELANOUS_RUN_ID: 'rejected-pin' } as NodeJS.ProcessEnv;
  writeQuotaSignal(undefined, 10, defaultHome);
  expect(resolveCodexAccountForRun(env, { storePath }).name).toBe('default');
  saveTokens('openai-codex:team', tokens(), { mirrorCodex: false, codexHome: teamHome }, storePath);
  writeQuotaSignal(undefined, 10, teamHome);
  recordCodexUnauthorized(storePath, 'openai-codex', 'r');
  expect(resolveCodexAccountForRun(env, { storePath }).name).toBe('team');
});

test('a replacement grant keeps a pinned account after the old grant was rejected', () => {
  const root = isolatedRoot('codex-replaced-pin-');
  const defaultHome = join(root, 'default');
  const teamHome = join(root, 'team');
  mkdirSync(defaultHome, { recursive: true });
  mkdirSync(teamHome, { recursive: true });
  const storePath = join(root, 'auth.json');
  saveTokens('openai-codex', tokens(), { mirrorCodex: false, codexHome: defaultHome }, storePath);
  const env = { CODEX_HOME: defaultHome, ELANOUS_RUN_ID: 'replaced-pin' } as NodeJS.ProcessEnv;
  writeQuotaSignal(undefined, 10, defaultHome);
  expect(resolveCodexAccountForRun(env, { storePath }).name).toBe('default');
  saveTokens('openai-codex:team', tokens(), { mirrorCodex: false, codexHome: teamHome }, storePath);
  writeQuotaSignal(undefined, 10, teamHome);
  recordCodexUnauthorized(storePath, 'openai-codex', 'r');
  saveTokens('openai-codex', { ...tokens(), refreshToken: 'replacement' }, { mirrorCodex: false, codexHome: defaultHome }, storePath);
  expect(resolveCodexAccountForRun(env, { storePath }).name).toBe('default');
});

function stripStoredHome(storePath: string, storeKey: string): void {
  const parsed = JSON.parse(readFileSync(storePath, 'utf8')) as {
    providers: Record<string, { codexHome?: string }>;
  };
  delete parsed.providers[storeKey]?.codexHome;
  writeFileSync(storePath, `${JSON.stringify(parsed, null, 2)}\n`);
}

test('window selection uses one changing quota observation per home through the real launch path', () => {
  const root = isolatedRoot('codex-window-race-');
  const defaultHome = join(root, 'default-home');
  const teamHome = join(root, 'team-home');
  for (const home of [defaultHome, teamHome]) mkdirSync(home, { recursive: true });
  process.env.CODEX_HOME = defaultHome;
  const store = join(root, 'auth.json');
  saveTokens('openai-codex', tokens(), { mirrorCodex: false, codexHome: defaultHome }, store);
  saveTokens('openai-codex:team', tokens(), { mirrorCodex: false, codexHome: teamHome }, store);
  const now = Date.now();
  const reads = new Map<string, number>();
  const quotaRead = (_at: number, home: string) => {
    const count = (reads.get(home) ?? 0) + 1;
    reads.set(home, count);
    return home === realpathSync(defaultHome)
      ? count === 1
        ? { fresh: true, observedAtMs: now, usedPercent: 20, resetsAtMs: now + 600_000, creditBalance: 100, hasCredits: true }
        : { fresh: true, observedAtMs: now, usedPercent: 90, resetsAtMs: now + 30_000, creditBalance: 0, hasCredits: false }
      : { fresh: true, observedAtMs: now, usedPercent: 20, resetsAtMs: now + 60_000, creditBalance: 200, hasCredits: true };
  };
  const inspected = inspectCodexRotation({ CODEX_HOME: defaultHome }, { storePath: store, now, quotaRead });
  // jud-39528 ② · COST-OPTIMIZER-WINDOW-AWARE(ROSTER-0334 P2-11) — 창 인지 계정 전환(등급 배정 반영 포함)은
  // router.subscription_window_aware(프로+ 게이트) 안이다. 실경로 시험에 자격(pro)을 주입한다 —
  // 기본(free)이면 활성 계정 고정으로 team 전환을 못 한다(선재 실패의 정체 · 2026-11-23 재실행 원문으로 실측).
  // ⛔ 게이트는 «스냅샷을 읽을 때» 선다(account-window-snapshot.ts `authorizeRouterFeatureAtEntry`) —
  // 자격을 planWorkRoute 앞에서만 주면 스냅샷이 이미 shadow 로 강등돼 있다(main 선재 실패 · 12-03).
  const previousRouterTier = process.env.ELANOUS_ROUTER_TIER;
  process.env.ELANOUS_ROUTER_TIER = 'pro';
  let plan: ReturnType<typeof planWorkRoute>;
  try {
    const snapshot = readAccountWindowSnapshot('openai-codex', {
      now: () => now, config: () => ({ harness: { windowAccounts: 'on' } }), inspectCodex: () => inspected,
    });
    expect(snapshot?.selection).toBe('on');
    plan = planWorkRoute('대상 경로: src/self-implement/run-ledger.ts', 'openai-codex', snapshot);
  } finally {
    if (previousRouterTier === undefined) delete process.env.ELANOUS_ROUTER_TIER;
    else process.env.ELANOUS_ROUTER_TIER = previousRouterTier;
  }
  expect(reads.get(realpathSync(defaultHome))).toBe(1);
  expect(reads.get(realpathSync(teamHome))).toBe(1);
  expect(inspected.currentCreditBalance).toBe(100);
  expect(plan.decision.account).toBe('team');
  expect(windowAccountChildEnv(plan, 'openai-codex')).toEqual({ ELANOUS_CODEX_ACCOUNT: 'team' });
});

describe('회전 임계 관측 — 설정에서 판정까지', () => {
  test('inspect는 계정별 실효 임계와 상태를 내고 로그를 남기지 않으며 실행은 계정마다 기록한다', () => {
    const root = isolatedRoot('codex-threshold-observation-');
    const defaultHome = join(root, 'default-home');
    const teamHome = join(root, 'team-home');
    const thirdHome = join(root, 'third-home');
    for (const home of [defaultHome, teamHome, thirdHome]) mkdirSync(home, { recursive: true });
    process.env.CODEX_HOME = defaultHome;
    const store = join(root, 'auth.json');
    saveTokens('openai-codex', tokens(), { mirrorCodex: false, codexHome: defaultHome }, store);
    saveTokens('openai-codex:team', tokens(), { mirrorCodex: false, codexHome: teamHome }, store);
    saveTokens('openai-codex:third', tokens(), { mirrorCodex: false, codexHome: thirdHome }, store);
    writeQuotaSignal(undefined, 70, defaultHome);
    writeQuotaSignal(undefined, 80, teamHome);
    writeQuotaSignal(undefined, 85, thirdHome);
    _setRotationConfigReaderForTesting(() => ({ llm: {
      codexAccountRotationThresholdPercent: 90,
      // third = 범위 밖 값(101) → 무효 override 라 전역(90)으로 접힌다.
      // ⛔ 0 이 아니다 — 0 은 CODEX-ACCOUNT-EXCLUDE-DEFAULT(#41624)부터 «제외 계정» 명시값이다
      //   (codex-account-rotation.ts codexAccountRotationThresholdOverridePercent · 0 = excluded account).
      codexAccountRotationThresholdPercentByAccount: { default: 75, team: 80, third: 101 },
    } }));
    const originalLog = debug.log;
    const recorded: Record<string, unknown>[] = [];
    (debug as { log: typeof debug.log }).log = ((category: string, event: string, data: Record<string, unknown>) => {
      if (category === 'oauth.codex-account' && event === 'rotation-account-threshold') recorded.push(data);
    }) as typeof debug.log;
    try {
      const first = inspectCodexRotation({ CODEX_HOME: defaultHome }, { storePath: store });
      expect(first.reason).toBe('not-reached');
      expect(first.thresholdPercent).toBe(75);
      expect(first.accountThresholds).toEqual([
        { name: 'default', thresholdPercent: 75, source: 'account-override', status: 'below-threshold', usedPercent: 70 },
        { name: 'team', thresholdPercent: 80, source: 'account-override', status: 'threshold-reached', usedPercent: 80 },
        { name: 'third', thresholdPercent: 90, source: 'global', status: 'below-threshold', usedPercent: 85 },
      ]);
      expect(recorded).toHaveLength(0);
      writeQuotaSignal(undefined, 75, defaultHome);
      const inspected = inspectCodexRotation({ CODEX_HOME: defaultHome }, { storePath: store });
      expect(inspected.reason).toBe('reset-credit-unknown');
      expect(inspected.to).toBe('third');
      expect(recorded).toHaveLength(0);
      expect(resolveCodexAccountForRun({ CODEX_HOME: defaultHome }, { storePath: store }).name).toBe('third');
      expect(recorded).toEqual([
        { name: 'default', thresholdPercent: 75, source: 'account-override', status: 'threshold-reached', usedPercent: 75 },
        { name: 'team', thresholdPercent: 80, source: 'account-override', status: 'threshold-reached', usedPercent: 80 },
        { name: 'third', thresholdPercent: 90, source: 'global', status: 'below-threshold', usedPercent: 85 },
      ]);
    } finally {
      (debug as { log: typeof debug.log }).log = originalLog;
    }
  });
});

describe('the notice «account rotated» comes once per change', () => {
  function world() {
    const root = isolatedRoot('codex-rotation-told-'), home = (name: string) => join(root, name), store = join(root, 'auth.json');
    for (const name of ['first', 'team', 'third']) mkdirSync(home(name), { recursive: true });
    process.env.CODEX_HOME = home('first');
    saveTokens('openai-codex', tokens(), { mirrorCodex: false, codexHome: home('first') }, store);
    for (const name of ['team', 'third']) saveTokens(`openai-codex:${name}`, tokens(), { mirrorCodex: false, codexHome: home(name) }, store);
    const used = (name: string, percent: number) => { writeQuotaSignal(percent >= 95 ? 'rate_limit_reached' : undefined, percent, home(name)); writeAvailabilityState(0, home(name)); };
    used('first', 96); used('team', 2); used('third', 96);
    _setRotationConfigReaderForTesting(() => ({})); _resetCodexRotationPinForTesting();
    const sent: string[] = [];
    _setCodexAccountOutboundSenderForTesting((text) => { if (text.includes('Codex account rotated')) sent.push(text.split('\n').slice(1, 3).join(' ')); return true; });
    const ask = (run?: string) => resolveCodexAccountForRun({ CODEX_HOME: home('first'), ...(run ? { ELANOUS_RUN_ID: run } : {}) }, { storePath: store }).name;
    return { used, sent, ask, told: join(root, 'codex-rotation-told') };
  }

  test('without a run id: many calls, one notice', () => {
    const w = world();
    expect(Array.from({ length: 12 }, () => w.ask())).toEqual(Array(12).fill('team'));
    expect(w.sent).toEqual(['from: default to: team']);
  });
  test('with run ids: many runs, one notice', () => {
    const w = world();
    for (const run of ['a', 'b', 'c', 'd']) { expect(w.ask(run)).toBe('team'); expect(w.ask(run)).toBe('team'); }
    expect(w.sent).toEqual(['from: default to: team']);
  });
  test('another account is a new notice, and so is leaving the first one again', () => {
    const w = world();
    w.ask(); w.used('team', 96); w.used('third', 2); expect(w.ask()).toBe('third'); w.ask();
    expect(w.sent).toEqual(['from: default to: team', 'from: default to: third']);
    w.used('first', 2); expect(w.ask()).toBe('default'); expect(w.sent).toHaveLength(2);
    w.used('first', 96); expect(w.ask()).toBe('third'); w.ask();
    expect(w.sent.slice(2)).toEqual(['from: default to: third']);
  });
  test('a change that still holds is told again after a day', () => {
    const w = world(); w.ask();
    const old = new Date(Date.now() - 86_400_001);
    for (const name of readdirSync(w.told)) utimesSync(join(w.told, name), old, old);
    w.ask(); w.ask(); expect(w.sent).toHaveLength(2);
  });
  test('a folder that cannot be written still gives one notice and an account', () => {
    const w = world(); writeFileSync(w.told, 'not a folder');
    expect([w.ask(), w.ask(), w.ask()]).toEqual(['team', 'team', 'team']); expect(w.sent).toHaveLength(1);
  });
});

describe('usageSnapshotForStore — 홈이 기록되지 않은 기본 계정', () => {
  test('ⓐ 기본 계정의 usedPercent·resetCreditAvailability 가 미지가 아니다', () => {
    const root = isolatedRoot('codex-store-default-home-');
    const defaultHome = join(root, 'default-home');
    mkdirSync(defaultHome, { recursive: true });
    process.env.CODEX_HOME = defaultHome;
    const store = join(root, 'auth.json');
    saveTokens('openai-codex', tokens(), { mirrorCodex: false }, store);
    stripStoredHome(store, 'openai-codex');
    expect(JSON.parse(readFileSync(store, 'utf8')).providers['openai-codex'].codexHome).toBeUndefined();

    writeQuotaSignal(undefined, 25, defaultHome);
    writeAvailabilityState(1, defaultHome);

    const outbound: string[] = [];
    _setCodexAccountOutboundSenderForTesting((text) => {
      outbound.push(text);
      return true;
    });
    notifyCodexResetCreditConsumed({ name: 'default' }, 1, { storePath: store, now: Date.now() });
    expect(outbound).toHaveLength(1);
    const text = outbound[0]!;
    expect(text).toContain('default=25%');
    expect(text).toContain('resetCredit=available');
    expect(text).not.toContain('default=unknown');
    expect(text).not.toMatch(/default=unknown resetCredit=unknown/);
  });

  test('ⓑ 임계 아래인 기본 계정은 reset-credit-unknown 으로 떠나지 않는다', () => {
    const root = isolatedRoot('codex-store-no-flee-');
    const defaultHome = join(root, 'default-home');
    const teamHome = join(root, 'team-home');
    mkdirSync(defaultHome, { recursive: true });
    mkdirSync(teamHome, { recursive: true });
    process.env.CODEX_HOME = defaultHome;
    const store = join(root, 'auth.json');
    saveTokens('openai-codex', tokens(), { mirrorCodex: false }, store);
    saveTokens('openai-codex:team', tokens(), { mirrorCodex: false, codexHome: teamHome }, store);
    stripStoredHome(store, 'openai-codex');

    writeQuotaSignal(undefined, 25, defaultHome);
    writeAvailabilityState(1, defaultHome);
    writeQuotaSignal(undefined, 2, teamHome);
    writeAvailabilityState(1, teamHome);

    _setRotationConfigReaderForTesting(() => ({}));
    _resetCodexRotationPinForTesting();
    const inspected = inspectCodexRotation(process.env, { storePath: store });
    expect(inspected.reason).not.toBe('reset-credit-unknown');
    expect(inspected.reason).toBe('not-reached');
    expect(inspected.to).toBeUndefined();
    expect(resolveCodexAccountForRun(process.env, { storePath: store }).name).toBe('default');
  });

  test('ⓒ 이름 계정이 홈을 정말 모르면 스냅샷이 미지로 남는다', () => {
    const root = isolatedRoot('codex-store-named-unknown-');
    const defaultHome = join(root, 'default-home');
    mkdirSync(defaultHome, { recursive: true });
    process.env.CODEX_HOME = defaultHome;
    const store = join(root, 'auth.json');
    saveTokens('openai-codex', tokens(), { mirrorCodex: false }, store);
    saveTokens('openai-codex:ghost', tokens(), { mirrorCodex: false }, store);
    stripStoredHome(store, 'openai-codex');
    stripStoredHome(store, 'openai-codex:ghost');
    expect(JSON.parse(readFileSync(store, 'utf8')).providers['openai-codex:ghost'].codexHome).toBeUndefined();

    writeQuotaSignal(undefined, 25, defaultHome);
    writeAvailabilityState(1, defaultHome);

    const outbound: string[] = [];
    _setCodexAccountOutboundSenderForTesting((text) => {
      outbound.push(text);
      return true;
    });
    notifyCodexResetCreditConsumed({ name: 'default' }, 1, { storePath: store, now: Date.now() });
    const text = outbound[0]!;
    expect(text).toContain('default=25%');
    expect(text).toContain('resetCredit=available');
    expect(text).toContain('ghost=unknown resetCredit=unknown');
  });

  test('ⓓ 쿼터가 실제로 임계를 넘은 계정에서는 회전이 일어난다', () => {
    const root = isolatedRoot('codex-store-over-threshold-');
    const defaultHome = join(root, 'default-home');
    const teamHome = join(root, 'team-home');
    mkdirSync(defaultHome, { recursive: true });
    mkdirSync(teamHome, { recursive: true });
    process.env.CODEX_HOME = defaultHome;
    const store = join(root, 'auth.json');
    saveTokens('openai-codex', tokens(), { mirrorCodex: false }, store);
    saveTokens('openai-codex:team', tokens(), { mirrorCodex: false, codexHome: teamHome }, store);
    stripStoredHome(store, 'openai-codex');

    writeQuotaSignal('rate_limit_reached', 96, defaultHome);
    writeAvailabilityState(0, defaultHome);
    writeQuotaSignal(undefined, 2, teamHome);
    writeAvailabilityState(1, teamHome);

    _setRotationConfigReaderForTesting(() => ({}));
    _resetCodexRotationPinForTesting();
    const inspected = inspectCodexRotation(process.env, { storePath: store });
    expect(inspected.reason).toBe('rotated');
    expect(inspected.to).toBe('team');
    expect(resolveCodexAccountForRun(process.env, { storePath: store }).name).toBe('team');
  });
});

/**
 * ⛔⭐⭐⭐ 2026-09-23 인시던트 회귀 — ***핀이 만료되지 않아 소진된 계정에 갇혔다.***
 *
 * 📏 실측: 런 셋이 `default`·`team`(둘 다 100% 소진)으로 수천 콜을 냈고, 같은 시각
 *   `third` 는 100% 남은 채 «0건»이었다. `inspectCodexRotation()` 은 그때도
 *   `reason:"rotated" · to:"third"` 라 답했다 — ***판정은 옳았고 핀이 그 답을 안 읽었다.***
 * 🔑 핀은 「한 런 안에서 토큰이 섞이는 것」을 막는 장치라 «지우면» 안 된다.
 *   ⇒ 탈출구를 ***「그 계정이 임계를 넘었을 때」로만*** 연다.
 */
describe('회전 핀 — 소진되면 «풀린다»', () => {
  function setupTwoAccounts(label: string): { store: string; defaultHome: string; thirdHome: string } {
    const root = isolatedRoot(label);
    const defaultHome = join(root, 'default-home');
    const thirdHome = join(root, 'third-home');
    mkdirSync(defaultHome, { recursive: true });
    mkdirSync(thirdHome, { recursive: true });
    process.env.CODEX_HOME = defaultHome;
    const store = join(root, 'auth.json');
    saveTokens('openai-codex', tokens(), { mirrorCodex: false }, store);
    // ⛔ 둘째 계정에 «자기 홈»을 준다 — 안 주면 기본 홈을 공유해 두 계정이 «같은 신호»를 본다
    //   (첫 판이 그 실수를 했고 시험이 「갇혔다」로 «거짓» 빨강을 냈다).
    saveTokens('openai-codex:third', tokens(), { mirrorCodex: false, codexHome: thirdHome }, store);
    _setRotationConfigReaderForTesting(() => ({}));
    _resetCodexRotationPinForTesting();
    return { store, defaultHome, thirdHome };
  }

  test('⛔ 핀이 박힌 뒤 그 계정이 «소진되면» 다른 계정으로 간다 (인시던트 재현)', () => {
    const { store, defaultHome, thirdHome } = setupTwoAccounts('codex-pin-exhaust-');
    process.env.ELANOUS_RUN_ID = 'run-pin-incident';
    try {
      // ⑴ 남은 용량에 따라 첫 계정이 선택되고 같은 런에는 핀이 박힌다
      writeQuotaSignal(undefined, 25, defaultHome); writeAvailabilityState(1, defaultHome);
      writeQuotaSignal(undefined, 0, thirdHome); writeAvailabilityState(1, thirdHome);
      const first = resolveCodexAccountForRun(process.env, { storePath: store });
      expect(['default', 'third']).toContain(first.name);
      expect(resolveCodexAccountForRun(process.env, { storePath: store }).name).toBe(first.name);

      // ⑵ 선택된 계정이 소진되면 핀이 풀려 다른 계정으로 간다
      writeQuotaSignal(undefined, 100, first.name === 'default' ? defaultHome : thirdHome);
      const after = resolveCodexAccountForRun(process.env, { storePath: store });
      expect(after.name, '소진된 계정에 «갇혔다» — 이것이 2026-09-23 인시던트다')
        .toBe(first.name === 'default' ? 'third' : 'default');
    } finally { delete process.env.ELANOUS_RUN_ID; }
  });

  test('⛔ 소진되지 «않았으면» 핀은 그대로다 — 한 런에서 계정이 오락가락하면 토큰이 섞인다', () => {
    const { store, defaultHome, thirdHome } = setupTwoAccounts('codex-pin-hold-');
    process.env.ELANOUS_RUN_ID = 'run-pin-hold';
    try {
      writeQuotaSignal(undefined, 25, defaultHome); writeAvailabilityState(1, defaultHome);
      writeQuotaSignal(undefined, 0, thirdHome); writeAvailabilityState(1, thirdHome);
      expect(resolveCodexAccountForRun(process.env, { storePath: store }).name).toBe('default');
      writeQuotaSignal(undefined, 40, defaultHome);   // 올랐지만 임계(95) 아래
      expect(resolveCodexAccountForRun(process.env, { storePath: store }).name).toBe('default');
    } finally { delete process.env.ELANOUS_RUN_ID; }
  });

  test('⛔ 「모른다」를 «소진»으로 읽지 않는다 — 신호 없는 기계에서 핀이 무의미해진다', () => {
    const { store, defaultHome, thirdHome } = setupTwoAccounts('codex-pin-unknown-');
    process.env.ELANOUS_RUN_ID = 'run-pin-unknown';
    try {
      writeQuotaSignal(undefined, 25, defaultHome); writeAvailabilityState(1, defaultHome);
      writeQuotaSignal(undefined, 0, thirdHome); writeAvailabilityState(1, thirdHome);
      const first = resolveCodexAccountForRun(process.env, { storePath: store });
      expect(['default', 'third']).toContain(first.name);
      // 신호를 «지우지» 않고 그대로 둔 채 다시 묻는다 — 모름이 아니라 동일 값이므로 유지돼야 한다
      expect(resolveCodexAccountForRun(process.env, { storePath: store }).name).toBe(first.name);
    } finally { delete process.env.ELANOUS_RUN_ID; }
  });
});

describe('기본 계정은 정본에 홈을 안 적어도 회전 후보다 (🅢 2026-09-27)', () => {
  test('`openai-codex` 에 codexHome 이 없으면 기본 위치(CODEX_HOME)로 풀어 후보에 넣는다 — 이름 계정은 여전히 홈이 있어야 한다', () => {
    const root = isolatedRoot('codex-default-candidate-');
    const defaultHome = join(root, 'default-home');
    const teamHome = join(root, 'team-home');
    for (const home of [defaultHome, teamHome]) mkdirSync(home, { recursive: true });
    const store = join(root, 'auth.json');
    // 운영 모양: 기본 계정은 codexHome 없이 저장된다.
    saveTokens('openai-codex', tokens(), { mirrorCodex: false, codexHome: defaultHome }, store);
    stripStoredHome(store, 'openai-codex');
    saveTokens('openai-codex:team', tokens(), { mirrorCodex: false, codexHome: teamHome }, store);
    saveTokens('openai-codex:ghost', tokens(), { mirrorCodex: false, codexHome: join(root, 'ghost') }, store);
    stripStoredHome(store, 'openai-codex:ghost');
    writeQuotaSignal(undefined, 1, defaultHome);
    writeQuotaSignal(undefined, 98, teamHome);
    const inspected = inspectCodexRotation({ CODEX_HOME: defaultHome }, { storePath: store });
    const byName = Object.fromEntries(inspected.candidates.map((c) => [c.name, c]));
    expect(byName.default?.home).toBe(defaultHome);
    expect(byName.default?.usedPercent).toBe(1);
    expect(byName.team?.home).toBe(teamHome);
    expect(byName.ghost).toBeUndefined();
  });
});

describe('CODEX-ORDER ② — 리셋권 자동 소비(주입 가짜만 · 실물 소비 0)', () => {
  type Credit = { id: string; status: string; granted_at: string | null; expires_at: string | null; redeem_started_at: string | null; redeemed_at: string | null; title: string | null; description: string | null };
  const credit = (id: string, expires: string): Credit => ({ id, status: 'available', granted_at: null, expires_at: expires, redeem_started_at: null, redeemed_at: null, title: null, description: null });

  const RULE = { useAtPercent: 90, useBeforeExpiryHours: 6, checkEveryMin: 60 };
  function setup() {
    const root = isolatedRoot('codex-reset-auto-');
    const homes = { default: join(root, 'default-home'), team: join(root, 'team-home') };
    for (const h of Object.values(homes)) mkdirSync(h, { recursive: true });
    process.env.CODEX_HOME = homes.default;
    const store = join(root, 'auth.json');
    saveTokens('openai-codex', tokens(), { mirrorCodex: false, codexHome: homes.default }, store);
    saveTokens('openai-codex:team', tokens(), { mirrorCodex: false, codexHome: homes.team }, store);
    // 구독 남은 계정 없음 ⊕ 리셋권 available.
    writeQuotaSignal(undefined, 100, homes.default); writeAvailabilityState(1, homes.default);
    writeQuotaSignal(undefined, 100, homes.team); writeAvailabilityState(1, homes.team);
    _setRotationConfigReaderForTesting(() => ({ llm: {} }));
    const consumed: Array<{ authFilePath?: string }> = [];
    const consume = (async (opts: { authFilePath?: string } = {}) => {
      consumed.push(opts);
      return { ok: true, value: { code: 'reset', credit: { ...credit('x', '2026-10-10T00:00:00Z'), status: 'redeemed', redeemed_at: 'now' } }, redeemRequestId: 'r' };
    }) as never;
    const list = (async (opts: { authFilePath?: string } = {}) => {
      const team = opts.authFilePath?.startsWith(homes.team);
      return { ok: true, value: { credits: [credit(team ? 'team-1' : 'def-1', team ? '2026-10-12T00:00:00Z' : '2026-10-20T00:00:00Z')], availableCount: 1, totalEarnedCount: 1 } };
    }) as never;
    const events: Array<{ category: string; event: string; data: Record<string, unknown> }> = [];
    const originalLog = debug.log;
    (debug as { log: typeof debug.log }).log = ((category: string, event: string, data: Record<string, unknown>) => {
      events.push({ category, event, data });
    }) as typeof debug.log;
    const restore = () => { (debug as { log: typeof debug.log }).log = originalLog; };
    return { root, homes, store, consumed, consume, list, events, restore, counterPath: join(root, 'budget', 'codex-reset-auto-consume.json') };
  }

  test('판정이 reset-credit-available 이고 오늘 0회면 만료가 가장 이른 계정으로 정확히 한 번 소비하고 reset-consumed 를 남긴다', async () => {
    const t = setup();
    try {
      expect(inspectCodexRotation(process.env, { storePath: t.store }).reason).toBe('reset-credit-available');
      const out = await autoConsumeCodexResetCredit({ storePath: t.store, consume: t.consume, list: t.list, counterPath: t.counterPath, rule: RULE });
      expect(out).toMatchObject({ consumed: true, account: 'team', todayCount: 1 });
      expect(t.consumed).toHaveLength(1);
      expect(t.consumed[0]!.authFilePath).toBe(join(t.homes.team, 'auth.json'));
      const ev = t.events.find((e) => e.category === 'codex.rotation' && e.event === 'reset-consumed');
      expect(ev?.data).toMatchObject({ account: 'team', expiresAt: '2026-10-12T00:00:00Z', todayCount: 1 });
    } finally { t.restore(); }
  });

  test('an observational decision refuses a reset-only account without spending or recording it', () => {
    const t = setup();
    try {
      expect(inspectCodexRotation(process.env, { storePath: t.store }).reason).toBe('reset-credit-available');
      t.events.length = 0;
      const before = readFileSync(t.store);
      expect(() => resolveCodexAccountForRun(process.env, { storePath: t.store, counterPath: t.counterPath, observeOnly: true })).toThrow('reset credit required');
      expect(readFileSync(t.store)).toEqual(before);
      expect(existsSync(t.counterPath)).toBe(false);
      expect(t.events.filter(e => e.event === 'rotation' || e.event === 'reset-consumed')).toEqual([]);
      expect(t.consumed).toEqual([]);
    } finally { t.restore(); }
  });

  test('오늘 이미 상한(1)이면 소비하지 않고 reset-consume-skipped 에 상한 이유를 남긴다', async () => {
    const t = setup();
    try {
      mkdirSync(join(t.root, 'budget'), { recursive: true });
      writeFileSync(t.counterPath, JSON.stringify({ day: new Date().toISOString().slice(0, 10), count: 1 }));
      const out = await autoConsumeCodexResetCredit({ storePath: t.store, consume: t.consume, list: t.list, counterPath: t.counterPath, rule: RULE });
      expect(out).toMatchObject({ consumed: false, reason: 'daily-cap-reached' });
      expect(t.consumed).toHaveLength(0);
      expect(t.events.find((e) => e.event === 'reset-consume-skipped')?.data).toMatchObject({ reason: 'daily-cap-reached' });
      // 크레딧 단계로 내려간다 — 판정은 여전히 리셋권을 가리키지만 적용부는 머문다(소비 없음).
      expect(inspectCodexRotation(process.env, { storePath: t.store }).reason).toBe('reset-credit-available');
    } finally { t.restore(); }
  });

  test('llm.codexResetAutoConsumePerDay=0 이면 끔', async () => {
    const t = setup();
    try {
      _setRotationConfigReaderForTesting(() => ({ llm: { codexResetAutoConsumePerDay: 0 } }));
      const out = await autoConsumeCodexResetCredit({ storePath: t.store, consume: t.consume, list: t.list, counterPath: t.counterPath, rule: RULE });
      expect(out).toMatchObject({ consumed: false, reason: 'disabled' });
      expect(t.consumed).toHaveLength(0);
    } finally { t.restore(); }
  });

  test('reset_ticket: a week under the line and a far expiry use nothing · the last hours before expiry do, whatever the week says', async () => {
    const t = setup();
    try {
      const day = Date.parse('2026-10-08T00:00:00Z');
      const low = { storePath: t.store, consume: t.consume, list: t.list, counterPath: t.counterPath, rule: RULE, used: async () => 40 };
      expect(await autoConsumeCodexResetCredit({ ...low, now: day })).toMatchObject({ consumed: false, reason: 'not-due' });
      expect(t.consumed).toHaveLength(0);
      expect(await autoConsumeCodexResetCredit({ ...low, now: Date.parse('2026-10-12T00:00:00Z') - 5 * 3_600_000 })).toMatchObject({ consumed: true, account: 'team', why: 'expires-soon' });
    } finally { t.restore(); }
  });

  test('a home that holds another account\'s login never lists nor spends that account\'s ticket', async () => {
    const t = setup();
    try {
      const jwt = (id: string) => `h.${Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: id } })).toString('base64url')}.s`;
      const login = (home: string, id: string) => writeFileSync(join(home, 'auth.json'), JSON.stringify({ tokens: { access_token: jwt(id), account_id: id } }));
      saveTokens('openai-codex', { ...tokens(), accessToken: jwt('acct-first') }, { mirrorCodex: false, codexHome: t.homes.default }, t.store);
      saveTokens('openai-codex:team', { ...tokens(), accessToken: jwt('acct-team') }, { mirrorCodex: false, codexHome: t.homes.team }, t.store);
      login(t.homes.default, 'acct-first'); login(t.homes.team, 'acct-first');
      expect(codexAccountLoginFile('team', t.homes.team, t.store)).toBeNull();
      const listed: string[] = [];
      const list = (async (o: { authFilePath: string }) => { listed.push(o.authFilePath); return (t.list as unknown as (x: unknown) => unknown)(o); }) as never;
      await autoConsumeCodexResetCredit({ storePath: t.store, consume: t.consume, list, counterPath: t.counterPath, rule: RULE, used: async () => 100 });
      expect([...listed, ...t.consumed.map(c => c.authFilePath)].filter(f => f?.startsWith(t.homes.team))).toEqual([]);
      login(t.homes.team, 'acct-team');
      expect(codexAccountLoginFile('team', t.homes.team, t.store)).toBe(join(t.homes.team, 'auth.json'));
    } finally { t.restore(); }
  });

  test('the owner host looks once an hour: each due account uses one ticket, the answer is read again and filed · no other host looks', async () => {
    const t = setup();
    try {
      const now = Date.parse('2026-10-08T00:00:00Z');
      const left: Record<string, number> = { team: 1, default: 1 }; const week: Record<string, number> = { team: 91, default: 93 };
      const who = (s: string) => (s.startsWith(t.homes.team) ? 'team' : 'default');
      const list = (async (o: { authFilePath: string }) => ({ ok: true, value: { credits: left[who(o.authFilePath)] ? [credit(who(o.authFilePath), '2026-10-20T00:00:00Z')] : [], availableCount: 9, totalEarnedCount: 9 } })) as never;
      const consume = (async (o: { authFilePath: string }) => { const a = who(o.authFilePath); left[a]!--; week[a] = 0; return { ok: true, value: { code: 'reset', credit: credit('x', null as never) }, redeemRequestId: 'r' }; }) as never;
      const deps = { storePath: t.store, list, consume, counterPath: t.counterPath, rule: RULE, used: async (h: string) => week[who(h)], now };
      expect(await checkCodexResetTickets({ ...deps, owner: false })).toBeNull();
      const out = await checkCodexResetTickets({ ...deps, owner: true });
      expect(out!.filter(r => r.consumed).map(r => (r.consumed ? [r.account, r.why, r.usedAfter, r.ticketsLeft] : []))
        .sort()).toEqual([['default', 'week-full', 0, 0], ['team', 'week-full', 0, 0]]);
      const filed = readFileSync(join(t.root, 'budget', 'codex-reset-tickets.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
      expect(filed.map(r => [r.account, r.usedBefore, r.usedAfter, r.ticketsBefore, r.ticketsAfter]).sort()).toEqual([['default', 93, 0, 1, 0], ['team', 91, 0, 1, 0]]);
      expect(await checkCodexResetTickets({ ...deps, owner: true, now: now + 59 * 60_000 })).toBeNull();
      expect(await checkCodexResetTickets({ ...deps, owner: true, now: now + 60 * 60_000 })).toMatchObject([{ consumed: false }]);
      // the same day, full again with tickets left: the look an hour later does not wipe today's count, so no second one goes
      left.team = 2; week.team = 95;
      expect(await checkCodexResetTickets({ ...deps, owner: true, now: now + 121 * 60_000 })).toMatchObject([{ consumed: false, reason: 'daily-cap-reached' }]);
      expect(left.team).toBe(2);
      // a simulated universe looks at nothing and writes nothing
      rmSync(join(t.root, 'budget', 'codex-reset-checked.json'));
      expect(await checkCodexResetTickets({ storePath: t.store, counterPath: t.counterPath, rule: RULE, owner: true })).toBeNull();
      expect(existsSync(join(t.root, 'budget', 'codex-reset-checked.json'))).toBe(false);
    } finally { t.restore(); }
  });

  test('⛔ 가짜를 안 주면 테스트 러너 안에서는 실물 소비에 닿지 않는다(resolve 경로 포함)', async () => {
    const t = setup();
    try {
      const out = await autoConsumeCodexResetCredit({ storePath: t.store, counterPath: t.counterPath, rule: RULE });
      expect(out).toMatchObject({ consumed: false, reason: 'test-runtime-guard' });
      resolveCodexAccountForRun(process.env, { storePath: t.store });
      await new Promise((r) => setTimeout(r, 10));
      expect(t.events.some((e) => e.event === 'reset-consumed')).toBe(false);
      expect(t.events.filter((e) => e.event === 'reset-consume-skipped').every((e) => e.data.reason === 'test-runtime-guard')).toBe(true);
    } finally { t.restore(); }
  });
});

test('다른 계정의 리셋권 후보가 실행 판정과 자동 소비 테스트 가드에 닿는다', async () => {
  const root = isolatedRoot('codex-other-reset-');
  const defaultHome = join(root, 'default-home');
  const teamHome = join(root, 'team-home');
  for (const home of [defaultHome, teamHome]) mkdirSync(home, { recursive: true });
  const store = join(root, 'auth.json');
  saveTokens('openai-codex', tokens(), { mirrorCodex: false, codexHome: defaultHome }, store);
  saveTokens('openai-codex:team', tokens(), { mirrorCodex: false, codexHome: teamHome }, store);
  writeQuotaSignal(undefined, 100, defaultHome); writeAvailabilityState(0, defaultHome);
  writeQuotaSignal(undefined, 100, teamHome); writeAvailabilityState(1, teamHome);
  _setRotationConfigReaderForTesting(() => ({ llm: { codexCreditsAllowed: true } }));
  const recorded: Array<{ category: string; event: string; data: Record<string, unknown> }> = [];
  const originalLog = debug.log;
  (debug as { log: typeof debug.log }).log = ((category: string, event: string, data: Record<string, unknown>) => {
    recorded.push({ category, event, data });
  }) as typeof debug.log;
  try {
    const env = { CODEX_HOME: defaultHome } as NodeJS.ProcessEnv;
    const snapshot = inspectCodexRotation(env, { storePath: store });
    expect(snapshot.candidates.find((c) => c.name === 'team')?.resetCreditAvailability).toBe('available');
    expect(snapshot.reason).toBe('reset-credit-available');
    expect(resolveCodexAccountForRun(env, { storePath: store }).name).toBe('default');
    await new Promise((r) => setTimeout(r, 10));
    expect(recorded.filter((e) => e.category === 'oauth.codex-account' && e.event === 'rotation')).toEqual([
      expect.objectContaining({ category: 'oauth.codex-account', event: 'rotation', data: expect.objectContaining({ reason: 'reset-credit-available', resetCreditAccount: 'team' }) }),
    ]);
    expect(recorded.filter((e) => e.category === 'codex.rotation' && e.event === 'reset-consume-skipped' && e.data.reason === 'test-runtime-guard')).toHaveLength(1);
  } finally { (debug as { log: typeof debug.log }).log = originalLog; }
});

test('발송 비활성화·false·예외는 일일 알림을 차지하지 않고 성공 후에만 기록한다', () => {
  const root = isolatedRoot('codex-credit-retry-');
  const home = join(root, 'home');
  mkdirSync(home);
  const store = join(root, 'auth.json');
  const counterPath = join(root, 'budget', 'codex-credit-spend-alert.json');
  saveTokens('openai-codex', tokens(), { mirrorCodex: false, codexHome: home }, store);
  writeQuotaSignal(undefined, 100, home); writeAvailabilityState(0, home);
  const logs: Array<{ event: string; level?: string }> = [];
  const originalLog = debug.log;
  (debug as { log: typeof debug.log }).log = ((category: string, event: string, _data: unknown, opts?: { level?: string }) => {
    if (category === 'oauth.codex-account') logs.push({ event, level: opts?.level });
  }) as typeof debug.log;
  try {
    const env = { CODEX_HOME: home } as NodeJS.ProcessEnv;
    _setRotationConfigReaderForTesting(() => ({ llm: { codexCreditsAllowed: true, codexAccountAlerts: false } }));
    resolveCodexAccountForRun(env, { storePath: store, counterPath });
    expect(existsSync(counterPath)).toBe(false);
    _setRotationConfigReaderForTesting(() => ({ llm: { codexCreditsAllowed: true } }));
    _setCodexAccountOutboundSenderForTesting(() => false);
    resolveCodexAccountForRun(env, { storePath: store, counterPath });
    expect(existsSync(counterPath)).toBe(false);
    _setCodexAccountOutboundSenderForTesting(() => { throw new Error('sender failure'); });
    resolveCodexAccountForRun(env, { storePath: store, counterPath });
    expect(existsSync(counterPath)).toBe(false);
    let sent = 0;
    _setCodexAccountOutboundSenderForTesting(() => { sent++; return true; });
    resolveCodexAccountForRun(env, { storePath: store, counterPath });
    resolveCodexAccountForRun(env, { storePath: store, counterPath });
    expect(sent).toBe(1);
    expect(JSON.parse(readFileSync(counterPath, 'utf8')).accounts).toEqual(['default']);
    expect(logs.filter((log) => log.event === 'credit-spend-start' && log.level === 'warn')).toHaveLength(1);
    expect(logs.filter((log) => log.event === 'outbound-suppressed')).toHaveLength(1);
    expect(logs.filter((log) => log.event === 'outbound-failed')).toHaveLength(1);
    expect(logs.filter((log) => log.event === 'credit-spend-alert-skipped')).toHaveLength(1);
  } finally { (debug as { log: typeof debug.log }).log = originalLog; }
});

function creditLockFixture(prefix: string) {
  const root = isolatedRoot(prefix);
  const home = join(root, 'home');
  mkdirSync(home);
  const store = join(root, 'auth.json');
  const counterPath = join(root, 'budget', 'codex-credit-spend-alert.json');
  mkdirSync(join(root, 'budget'));
  saveTokens('openai-codex', tokens(), { mirrorCodex: false, codexHome: home }, store);
  writeQuotaSignal(undefined, 100, home); writeAvailabilityState(0, home);
  _setRotationConfigReaderForTesting(() => ({ llm: { codexCreditsAllowed: true } }));
  const sent: string[] = [];
  _setCodexAccountOutboundSenderForTesting((text) => { sent.push(text); return true; });
  const env = { CODEX_HOME: home } as NodeJS.ProcessEnv;
  return { root, store, counterPath, lockPath: `${counterPath}.lock`, sent, env, day: new Date().toISOString().slice(0, 10) };
}

test('죽은 소유자의 오래된 잠금 파일은 걷고 알림을 보낸 뒤 잠금을 남기지 않는다', () => {
  const t = creditLockFixture('codex-credit-lock-');
  writeFileSync(t.lockPath, '99999999');
  const old = new Date(Date.now() - 121_000);
  utimesSync(t.lockPath, old, old);
  resolveCodexAccountForRun(t.env, { storePath: t.store, counterPath: t.counterPath });
  expect(t.sent).toHaveLength(1);
  expect(existsSync(t.lockPath)).toBe(false);
  expect(JSON.parse(readFileSync(t.counterPath, 'utf8'))).toEqual({ day: t.day, accounts: ['default'] });
});

test('다른 런이 잠금을 쥐고 있으면 풀릴 때까지 기다려, 그 런이 쓴 카운터를 읽고 이 계정 알림을 보낸다', async () => {
  const t = creditLockFixture('codex-credit-contended-');
  const events: string[] = [];
  const originalLog = debug.log;
  (debug as { log: typeof debug.log }).log = ((category: string, event: string) => {
    if (category === 'oauth.codex-account') events.push(event);
  }) as typeof debug.log;
  writeFileSync(t.lockPath, 'other');
  const child = spawn('sh', ['-c', `sleep 0.6; printf '%s' '${JSON.stringify({ day: t.day, accounts: ['team'] })}' > '${t.counterPath}'; rm -f '${t.lockPath}'`], { stdio: 'ignore' });
  try {
    const started = Date.now();
    resolveCodexAccountForRun(t.env, { storePath: t.store, counterPath: t.counterPath });
    expect(Date.now() - started).toBeGreaterThan(400);
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0]).toContain('account: default');
    expect(JSON.parse(readFileSync(t.counterPath, 'utf8'))).toEqual({ day: t.day, accounts: ['team', 'default'] });
    expect(events).toContain('credit-spend-start');
    expect(events).not.toContain('credit-spend-alert-lock-timeout');
    expect(existsSync(t.lockPath)).toBe(false);
    resolveCodexAccountForRun(t.env, { storePath: t.store, counterPath: t.counterPath });
    expect(t.sent).toHaveLength(1);
    expect(events).toContain('credit-spend-alert-skipped');
  } finally {
    (debug as { log: typeof debug.log }).log = originalLog;
    child.kill();
  }
});

test('살아 있는 잠금이 상한을 넘겨도 알림을 잃지 않는다 — 잠금 없이 보내고 남의 잠금은 안 지운다', () => {
  const t = creditLockFixture('codex-credit-timeout-');
  const events: string[] = [];
  const originalLog = debug.log;
  (debug as { log: typeof debug.log }).log = ((category: string, event: string) => {
    if (category === 'oauth.codex-account') events.push(event);
  }) as typeof debug.log;
  writeFileSync(t.lockPath, 'other');
  _setCreditSpendAlertLockWaitMsForTesting(150);
  try {
    resolveCodexAccountForRun(t.env, { storePath: t.store, counterPath: t.counterPath });
    expect(t.sent).toHaveLength(1);
    expect(events).toContain('credit-spend-alert-lock-timeout');
    expect(events).toContain('credit-spend-start');
    expect(readFileSync(t.lockPath, 'utf8')).toBe('other');
  } finally {
    _setCreditSpendAlertLockWaitMsForTesting(null);
    (debug as { log: typeof debug.log }).log = originalLog;
  }
});

test('크레딧 지출 시작 알림은 계정별 UTC 일자에 한 번만 발송한다', () => {
  const root = isolatedRoot('codex-credit-alert-');
  const home = join(root, 'default-home');
  mkdirSync(home, { recursive: true });
  const store = join(root, 'auth.json');
  const counterPath = join(root, 'budget', 'codex-credit-spend-alert.json');
  saveTokens('openai-codex', tokens(), { mirrorCodex: false, codexHome: home }, store);
  writeQuotaSignal(undefined, 100, home); writeAvailabilityState(0, home);
  _setRotationConfigReaderForTesting(() => ({ llm: { codexCreditsAllowed: true } }));
  const sent: Array<{ text: string; kind?: string }> = [];
  _setCodexAccountOutboundSenderForTesting((text, kind) => { sent.push({ text, kind }); return true; });
  const recorded: Array<{ event: string; data: Record<string, unknown>; level?: string }> = [];
  const originalLog = debug.log;
  (debug as { log: typeof debug.log }).log = ((category: string, event: string, data: Record<string, unknown>, options?: { level?: string }) => {
    if (category === 'oauth.codex-account') recorded.push({ event, data, level: options?.level });
  }) as typeof debug.log;
  try {
    const env = { CODEX_HOME: home } as NodeJS.ProcessEnv;
    resolveCodexAccountForRun(env, { storePath: store, counterPath });
    resolveCodexAccountForRun(env, { storePath: store, counterPath });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.kind).toBe('alert');
    expect(sent[0]?.text).toContain('💳 Codex credits in use');
    expect(sent[0]?.text).toContain('account: default');
    expect(sent[0]?.text).toContain('reason: credits-allowed');
    expect(sent[0]?.text).toContain('usage: default=100%');
    expect(sent[0]?.text).not.toMatch(/balance|amount|₩|\$/i);
    const day = new Date().toISOString().slice(0, 10);
    expect(JSON.parse(readFileSync(counterPath, 'utf8'))).toEqual({ day, accounts: ['default'] });
    expect(recorded.filter((e) => e.event === 'credit-spend-start')).toEqual([
      expect.objectContaining({ data: { account: 'default', reason: 'credits-allowed', day }, level: 'warn' }),
    ]);
    expect(recorded.filter((e) => e.event === 'credit-spend-alert-skipped')).toEqual([
      expect.objectContaining({ data: { account: 'default', reason: 'already-alerted-today' } }),
    ]);
  } finally { (debug as { log: typeof debug.log }).log = originalLog; }
});

describe('OR-FALLBACK-TIER-1 — resolveRunFallback 이 config 의 openrouter 모델·키 존재를 판정에 싣는다', () => {
  const chainCfg = (fallbackModel?: string) => () => ({ llm: {
    fallbackChain: ['codex-rotate', 'openrouter'],
    ...(fallbackModel ? { openrouter: { fallbackModel } } : {}),
  } });
  const run = (openrouterAvailable: boolean) => {
    const root = isolatedRoot('or-fallback-');
    process.env.CODEX_HOME = join(root, 'codex-home');
    // 판단 스위치(MAX)를 이 격리 우주에서 켠다 — 그래야 ROUTE 결정(emitDecision)이 실제로 나간다.
    resetLiveDetailCacheForTesting();
    writeLiveDetail({ ttlMin: 5 }, { path: join(root, 'live', 'detail.json') });
    const logs: Array<{ category: string; event: string; data: any }> = [];
    const original = debug.log;
    (debug as any).log = (category: string, event: string, data: any) => { logs.push({ category, event, data }); };
    try {
      const decision = resolveRunFallback(process.env, {
        storePath: join(root, 'store.json'), grokAvailable: false, openrouterAvailable,
        currentStep: 'codex-rotate', currentCredentialRateLimited: true,
      });
      return {
        decision,
        decide: logs.find((l) => l.category === 'oauth.fallback-chain' && l.event === 'decide')?.data,
        route: logs.find((l) => l.category === 'harness.decision' && l.data?.kind === 'ROUTE')?.data,
      };
    } finally { (debug as any).log = original; resetLiveDetailCacheForTesting(); }
  };

  test('모델 ⊕ 키 → 그 모델로 전환하고 tier-map 칸(미측정)을 관측에 남긴다', () => {
    _setRotationConfigReaderForTesting(chainCfg('openrouter/z-ai/glm-5.3-flash'));
    const { decision, decide, route } = run(true);
    expect(decision).toEqual({ action: 'switch-backend', backend: 'openrouter', model: 'openrouter/z-ai/glm-5.3-flash' });
    expect(decide).toMatchObject({ openrouterAvailable: true, openrouterModelConfigured: true, model: 'openrouter/z-ai/glm-5.3-flash' });
    expect(decide.modelSpec).toContain('GLM 5.3 Flash');
    expect(decide.modelSpec).toContain('미측정');
    // ROUTE 결정의 reason 에 모델 id ⊕ tier-map 라벨 ⊕ 미측정 근거가 모두 실린다.
    expect(route?.target).toBe('openrouter');
    expect(route?.reason).toContain('openrouter/z-ai/glm-5.3-flash');
    expect(route?.reason).toContain('GLM 5.3 Flash (OpenRouter)');
    expect(route?.reason).toContain('미측정');
  });

  test('키 없음 / 모델 없음 → 머물고 openrouter-unavailable', () => {
    _setRotationConfigReaderForTesting(chainCfg('openrouter/z-ai/glm-5.3-flash'));
    expect(run(false).decision).toEqual({ action: 'stay', why: 'openrouter-unavailable' });
    _setRotationConfigReaderForTesting(chainCfg());
    expect(run(true).decision).toEqual({ action: 'stay', why: 'openrouter-unavailable' });
  });
});

test('all Codex accounts exhausted route to Grok without a run ID, never configured Z.ai', () => {
  const root = isolatedRoot('codex-all-unavailable-no-run-id-');
  const home = join(root, 'default-home');
  mkdirSync(home, { recursive: true });
  const store = join(root, 'auth.json');
  saveTokens('openai-codex', tokens(), { mirrorCodex: false, codexHome: home }, store);
  writeQuotaSignal(undefined, 92, home);
  _setRotationConfigReaderForTesting(() => ({ llm: {
    provider: 'openai-codex', fallbackChain: ['codex-rotate', 'zai', 'grok'],
  } }));
  const env: NodeJS.ProcessEnv = { ...process.env, CODEX_HOME: home };
  delete env.ELANOUS_RUN_ID;
  expect(inspectCodexRotation(env, { storePath: store }).reason).toBe('no-candidate');
  expect(resolveRunFallback(env, { storePath: store, grokAvailable: true, grokQuota: 'usable', zaiAvailable: true }))
    .toEqual({ action: 'switch-backend', backend: 'grok' });
  expect(resolveRunFallback(env, { storePath: store, grokAvailable: true, grokQuota: 'exhausted', zaiAvailable: true }))
    .toEqual({ action: 'stay', why: 'grok-exhausted' });
});

describe('LLM-PROVIDER-ANY-ONE — GLM 설정은 Z.ai 단독 fallback으로 해석한다', () => {
  test('GLM 전용 설정에서 Codex/Grok 없이 Z.ai 키로 직접 전환한다', () => {
    const root = isolatedRoot('glm-only-fallback-');
    process.env.CODEX_HOME = join(root, 'codex-home');
    _setRotationConfigReaderForTesting(() => ({ llm: { provider: 'glm' as const } }));
    expect(resolveRunFallback(process.env, {
      storePath: join(root, 'store.json'), grokAvailable: false, zaiAvailable: true,
    })).toEqual({ action: 'switch-backend', backend: 'zai' });
    expect(resolveRunFallback(process.env, {
      storePath: join(root, 'store.json'), grokAvailable: false, zaiAvailable: false,
    })).toEqual({ action: 'stay', why: 'zai-unavailable' });
  });
  test('OpenRouter 단독 설정은 llm.model을 fallback 모델로 쓴다', () => {
    const root = isolatedRoot('openrouter-only-fallback-');
    process.env.CODEX_HOME = join(root, 'codex-home');
    _setRotationConfigReaderForTesting(() => ({ llm: { provider: 'openrouter' as const, model: 'openrouter/z-ai/glm-5.3' } }));
    expect(resolveRunFallback(process.env, {
      storePath: join(root, 'store.json'), grokAvailable: false, openrouterAvailable: true,
    })).toEqual({ action: 'switch-backend', backend: 'openrouter', model: 'openrouter/z-ai/glm-5.3' });
  });
  test('API provider에 명시 체인이 있으면 within-quota가 외부 fallback을 계속 막는다', () => {
    const root = isolatedRoot('api-explicit-chain-quota-');
    const previous = process.env.ELANOUS_CODEX_QUOTA_POLICY;
    process.env.ELANOUS_CODEX_QUOTA_POLICY = 'within-quota';
    process.env.CODEX_HOME = join(root, 'codex-home');
    _setRotationConfigReaderForTesting(() => ({ llm: {
      provider: 'openrouter', model: 'openrouter/z-ai/glm-5.3', fallbackChain: ['codex-rotate', 'openrouter'],
      codexQuotaPolicy: 'within-quota',
    } }));
    try {
      expect(resolveRunFallback(process.env, {
        storePath: join(root, 'store.json'), grokAvailable: false, openrouterAvailable: true,
      })).not.toEqual(expect.objectContaining({ action: 'switch-backend', backend: 'openrouter' }));
    } finally {
      if (previous === undefined) delete process.env.ELANOUS_CODEX_QUOTA_POLICY;
      else process.env.ELANOUS_CODEX_QUOTA_POLICY = previous;
    }
  });
  test('Grok 설정은 Codex within-quota 정책을 우회해 fallback 체인을 열지 않는다', () => {
    const root = isolatedRoot('grok-default-chain-quota-');
    const previous = process.env.ELANOUS_CODEX_QUOTA_POLICY;
    process.env.ELANOUS_CODEX_QUOTA_POLICY = 'within-quota';
    process.env.CODEX_HOME = join(root, 'codex-home');
    _setRotationConfigReaderForTesting(() => ({ llm: { provider: 'grok', codexQuotaPolicy: 'within-quota' } }));
    try {
      expect(resolveRunFallback(process.env, {
        storePath: join(root, 'store.json'), grokAvailable: true, grokQuota: 'usable',
      })).toEqual({ action: 'stay', why: 'no-candidate' });
    } finally {
      if (previous === undefined) delete process.env.ELANOUS_CODEX_QUOTA_POLICY;
      else process.env.ELANOUS_CODEX_QUOTA_POLICY = previous;
    }
  });
});

describe('CLAUDE-FAILOVER-FU — resolveRunFallback 이 원장 성숙도를 판정 입력에 싣는다', () => {
  const NOW_MS = 1_800_000_000_000;

  /** claude-pty 런 원장 고정 입력 — 앞 index 8개가 landed(merged), 첫 런에 화면 미상 1건. */
  function claudePtyLedger(count: number, options: { readonly missingFieldAt?: number } = {}): Map<string, RunLedgerEntry[]> {
    const runs = new Map<string, RunLedgerEntry[]>();
    for (let index = 0; index < count; index += 1) {
      const runId = `run-${String(index + 1).padStart(8, '0')}`;
      const timestamp = new Date(NOW_MS - index * 1_000).toISOString();
      const entries: RunLedgerEntry[] = [{
        runId,
        timestamp,
        event: 'run-origin',
        data: {
          childProvider: 'claude-pty',
          claudePtyUnknownScreens: index === 0 ? 1 : 0,
          ...(options.missingFieldAt === index ? {} : { humanInterventions: 0 }),
        },
      }];
      if (index < 8) {
        entries.push({ runId, timestamp, event: 'merged', data: { merged: true } });
      }
      runs.set(`${runId}.jsonl`, entries);
    }
    return runs;
  }

  /** 격리 원장 seam — `calls` 는 «수집이 실제로 돌았나»를 세는 자다. */
  function ledgerDeps(runs: Map<string, RunLedgerEntry[]>, calls: { count: number }) {
    return {
      nowMs: NOW_MS,
      dir: '/unused-claude-pty-ledger-fixture',
      list: (): string[] => {
        calls.count += 1;
        return [...runs.keys()];
      },
      load: (runId: string): RunLedgerEntry[] | null => runs.get(`${runId}.jsonl`) ?? null,
    };
  }

  /** 회전 판정이 «갈 곳 없음»에 닿는 격리 우주에서 생산 진입점 `resolveRunFallback` 을 부른다. */
  function runFallback(
    steps: readonly string[],
    ledger: ReturnType<typeof ledgerDeps>,
    grokAvailable = false,
  ) {
    const root = isolatedRoot('claude-failover-fu-');
    _setRotationConfigReaderForTesting(() => ({ llm: { fallbackChain: steps } }));
    return resolveRunFallback(
      { CODEX_HOME: join(root, 'codex-home') } as NodeJS.ProcessEnv,
      { storePath: join(root, 'auth.json'), grokAvailable, claudePtyLedger: ledger },
    );
  }

  test('명시 claude-pty 체인 ⊕ 성숙 표본 10런 → Claude 전환', () => {
    const calls = { count: 0 };
    const ledger = ledgerDeps(claudePtyLedger(10), calls);
    expect(runFallback(['codex-rotate', 'claude-pty'], ledger))
      .toEqual({ action: 'switch-backend', backend: 'claude' });
    expect(calls.count).toBe(1);
  });

  test('표본이 9런뿐이면 성숙도가 모자라 claude-pty-immature 로 닫힌다', () => {
    const calls = { count: 0 };
    expect(runFallback(['codex-rotate', 'claude-pty'], ledgerDeps(claudePtyLedger(9), calls)))
      .toEqual({ action: 'stay', why: 'claude-pty-immature' });
    expect(calls.count).toBe(1);
  });

  test('원장 칸이 결손된 표본은 추정하지 않고 claude-pty-immature 로 닫힌다', () => {
    const calls = { count: 0 };
    expect(runFallback(['codex-rotate', 'claude-pty'], ledgerDeps(claudePtyLedger(10, { missingFieldAt: 4 }), calls)))
      .toEqual({ action: 'stay', why: 'claude-pty-immature' });
  });

  test('원장 읽기가 실패해도 전환하지 않고 claude-pty-immature 로 닫힌다', () => {
    const calls = { count: 0 };
    const throwing = {
      nowMs: NOW_MS,
      dir: '/unused-claude-pty-ledger-fixture',
      list: (): string[] => { calls.count += 1; throw new Error('ledger unreadable'); },
      load: (): RunLedgerEntry[] | null => null,
    };
    expect(runFallback(['codex-rotate', 'claude-pty'], throwing))
      .toEqual({ action: 'stay', why: 'claude-pty-immature' });
    expect(calls.count).toBe(1);
  });

  test('claude-pty 가 없는 체인은 성숙도를 수집하지 않는다', () => {
    const calls = { count: 0 };
    expect(runFallback(['codex-rotate', 'grok'], ledgerDeps(claudePtyLedger(10), calls), true))
      .toEqual({ action: 'switch-backend', backend: 'grok' });
    expect(calls.count).toBe(0);
  });
});

test('codex-account-store defers the claude-pty maturity loader until that chain is selected', () => {
  const entry = new URL('./codex-account-store.ts', import.meta.url).href;
  const probe = `
    import { createRequire } from 'node:module';
    const { _setRotationConfigReaderForTesting, resolveRunFallback } = await import(${JSON.stringify(entry)});
    const require = createRequire(import.meta.url);
    const loaded = () => Object.keys(require.cache).some((path) => path.endsWith('/claude-pty-maturity.ts'));
    const chain = process.argv[1] === 'claude' ? ['codex-rotate', 'claude-pty'] : ['codex-rotate'];
    _setRotationConfigReaderForTesting(() => ({ llm: { fallbackChain: chain } }));
    resolveRunFallback({ HOME: '/tmp', CODEX_HOME: '/tmp/imp1-lazy-codex-home' }, {
      storePath: '/tmp/imp1-lazy-auth.json', grokAvailable: false,
      claudePtyLedger: { nowMs: Date.now(), dir: '/tmp/imp1-lazy-ledger', list: () => [], load: () => null },
    });
    process.stdout.write(loaded() ? 'loaded' : 'not-loaded');
  `;
  for (const [step, expected] of [['codex', 'not-loaded'], ['claude', 'loaded']] as const) {
    const result = spawnSync(process.execPath, ['-e', probe, step], { encoding: 'utf8', timeout: 15_000 });
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(expected);
  }
  // 자식 둘이 각 15s 상한(spawnSync timeout)인데 bun 기본 시험 상한은 5s — 상한이 서로 모순이라
  // 부하 걸린 호스트에서 콜드 기동 두 번이 5s 를 넘으면 자식이 null 로 끊긴다(12-03 load 60 실측).
}, 2 * 15_000 + 5_000); // 출처: 위 자식 두 번의 spawnSync 상한(15 s) 합 + 여유

describe('SELF-UPDATE-HELP-ALERT-NOISE-1 — baseline reproduction & isolated credit alert tests', () => {
  const repoRoot = resolve(dirname(new URL(import.meta.url).pathname), '../..');
  const cliBin = join(repoRoot, 'bin', 'elanous.mjs');

  test('self-update --help on a fresh install does not queue or print credit alerts', async () => {
    const root = isolatedRoot('self-update-help-clean-');
    const home = join(root, 'home');
    const cfg = join(root, 'cfg');
    mkdirSync(home, { recursive: true });
    mkdirSync(cfg, { recursive: true });
    const res = await spawnRealCli(
      [process.execPath, cliBin, '--config-dir', cfg, 'self-update', '--help'],
      { cwd: repoRoot, env: {
        PATH: process.env.PATH,
        HOME: home,
        CODEX_HOME: join(home, '.codex'),
        TERM: 'dumb',
        ELANOUS_REMOTE_CODEX_ACCESS_ONLY: '1',
      }, timeoutMs: 45_000 },
    );
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('Usage: elanous self-update|update');
    expect(`${res.stdout}\n${res.stderr}`).not.toContain('Codex credits in use');
    expect(res.stderr).not.toContain('[outbound]');
    expect(existsSync(join(home, '.elanous', 'conatus', 'outbound_deferred.jsonl'))).toBe(false);
  }, 60_000);

  test('self-update --help on isolated HOME + --config-dir does not send credit alerts', async () => {
    const root = isolatedRoot('self-update-help-repro-');
    const home = join(root, 'home');
    const cfg = join(root, 'cfg');
    mkdirSync(home, { recursive: true });
    mkdirSync(cfg, { recursive: true });
    const childEnv: Record<string, string | undefined> = {
      PATH: process.env.PATH,
      TMPDIR: process.env.TMPDIR,
      USER: process.env.USER,
      LOGNAME: process.env.LOGNAME,
      SHELL: process.env.SHELL,
      TERM: process.env.TERM,
      HOME: home,
      CODEX_HOME: join(home, '.codex'),
      ELANOUS_REMOTE_CODEX_ACCESS_ONLY: '1',
    };

    const res = await spawnRealCli(
      [process.execPath, cliBin, '--config-dir', cfg, 'self-update', '--help'],
      { cwd: repoRoot, env: childEnv, timeoutMs: 45_000 },
    );
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('Usage: elanous self-update|update');
    // The baseline reproduction expected this defect; the normal contract is zero help-time alerts.
    const combined = `${res.stdout}\n${res.stderr}`;
    expect(combined).not.toContain('💳 Codex credits in use');
    expect(combined).not.toContain('[outbound]');
    expect(existsSync(join(home, '.elanous', 'conatus', 'outbound_deferred.jsonl'))).toBe(false);
  }, 60_000);

  test('isolated no-account resolution preserves default resolution without touching operational config', () => {
    const root = isolatedRoot('codex-no-accounts-');
    const store = join(root, 'auth.json');
    const emptyCodexHome = join(root, 'empty-codex-home');
    const counterPath = join(root, 'budget', 'codex-credit-spend-alert.json');
    mkdirSync(emptyCodexHome, { recursive: true });
    _setRotationConfigReaderForTesting(() => ({ llm: { codexCreditsAllowed: false } }));
    const sent: string[] = [];
    _setCodexAccountOutboundSenderForTesting((text) => { sent.push(text); return true; });
    // SELF-UPDATE-HELP-ALERT-NOISE-2: the unconfigured skip must be observable as exactly one debug line.
    const events: Array<{ event: string; data: unknown }> = [];
    const off = debug.registerSink({ name: `codex-no-accounts-${Math.random()}`, emit: (record) => {
      if (record.category === 'oauth.codex-account') events.push({ event: record.event, data: record.data });
    } });
    try {
      const account = resolveCodexAccountForRun({ CODEX_HOME: emptyCodexHome }, { storePath: store, counterPath });
      expect(account.name).toBe('default');
      expect(account.storeKey).toBe('openai-codex');
      // Zero outbound requests, zero rotation alerts, zero counter file on the skipped path.
      expect(sent).toEqual([]);
      expect(existsSync(counterPath)).toBe(false);
      // Exactly one observable no-accounts debug line (no rotation noise around it).
      const noAccountLines = events.filter((e) => e.event === 'no-accounts');
      expect(noAccountLines).toHaveLength(1);
      // The skip itself is observed once as the no-accounts rotation decision — anything beyond
      // that (more rotation decisions or credit-pace telemetry) would be skip-path noise.
      const rotationEvents = events.filter((e) => e.event === 'rotation');
      expect(rotationEvents).toHaveLength(1);
      expect(JSON.stringify(rotationEvents[0]?.data)).toContain('no-accounts');
      expect(events.filter((e) => e.event === 'credit-pace')).toEqual([]);
    } finally { off(); }
  });

  test('isolated real-spend credit decision still sends daily alert once per UTC day', () => {
    const root = isolatedRoot('codex-real-spend-');
    const home = join(root, 'default-home');
    mkdirSync(home, { recursive: true });
    const store = join(root, 'auth.json');
    const counterPath = join(root, 'budget', 'codex-credit-spend-alert.json');
    saveTokens('openai-codex', tokens(), { mirrorCodex: false, codexHome: home }, store);
    writeQuotaSignal(undefined, 100, home);
    writeAvailabilityState(0, home);
    _setRotationConfigReaderForTesting(() => ({ llm: { codexCreditsAllowed: true } }));
    const sent: Array<{ text: string; kind?: string }> = [];
    _setCodexAccountOutboundSenderForTesting((text, kind) => { sent.push({ text, kind }); return true; });

    resolveCodexAccountForRun({ CODEX_HOME: home }, { storePath: store, counterPath });
    resolveCodexAccountForRun({ CODEX_HOME: home }, { storePath: store, counterPath });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.kind).toBe('alert');
    expect(sent[0]?.text).toContain('💳 Codex credits in use');
  });
});
