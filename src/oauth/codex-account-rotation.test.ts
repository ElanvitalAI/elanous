import { describe, expect, test } from 'bun:test';
import { decideCodexRotation } from './codex-account-rotation.js';
import { decideFallback } from './fallback-chain.js';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { recordCreditBalances } from '../budget/codex-credit-pace.js';
import { writeAvailabilityState, writeQuotaSignal } from '../budget/codex-reset-credit-state.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { inspectCodexRotation, resolveCodexAccountForRun, _setCodexAccountOutboundSenderForTesting } from './codex-account-store.js';
import { saveTokens } from './store.js';
import { debug } from '../debug/log.js';

test('multi-account Codex subscription selection rotates to the eligible healthy account and respects explicit pinning', () => {
  const root = mkdtempSync(join(tmpdir(), 'codex-multi-select-'));
  const previousState = process.env.ELANOUS_STATE_DIR;
  const previousSource = process.env.ELANOUS_STATE_DIR_SOURCE;
  try {
    process.env.ELANOUS_STATE_DIR = root;
    delete process.env.ELANOUS_STATE_DIR_SOURCE;
    setElanousConfigDir(root);
    const storePath = join(root, 'auth.json');
    const homes: Record<string, string> = {};
    for (const name of ['default', 'team', 'third']) {
      homes[name] = join(root, name);
      mkdirSync(homes[name]!, { recursive: true });
      const key = name === 'default' ? 'openai-codex' : `openai-codex:${name}`;
      saveTokens(key, { accessToken: `tok-${name}`, refreshToken: `ref-${name}`, expiresAt: null }, { mirrorCodex: false, codexHome: homes[name] }, storePath);
    }
    _setCodexAccountOutboundSenderForTesting(() => true);

    // default hits 100% quota, team has 18% usage, third is at 100% -> selects team.
    writeAvailabilityState(0, homes.default);
    writeAvailabilityState(0, homes.team);
    writeQuotaSignal('usage_limit_reached', 100, homes.default, undefined, { balance: 0, hasCredits: false });
    writeQuotaSignal(undefined, 18, homes.team, undefined, { balance: 0, hasCredits: false });
    writeQuotaSignal('usage_limit_reached', 100, homes.third, undefined, { balance: 0, hasCredits: false });
    const env = { ELANOUS_CODEX_ACCOUNT: '', CODEX_HOME: homes.default } as NodeJS.ProcessEnv;
    const inspect1 = inspectCodexRotation(env, { storePath });
    expect(inspect1.reason).toBe('rotated');
    expect(inspect1.to).toBe('team');
    expect(resolveCodexAccountForRun(env, { storePath })).toEqual({
      name: 'team',
      storeKey: 'openai-codex:team',
      home: homes.team!,
      source: 'rotated',
    });

    // team becomes reached and third drops to 25% -> selects third.
    writeQuotaSignal('usage_limit_reached', 100, homes.team, undefined, { balance: 0, hasCredits: false });
    writeQuotaSignal(undefined, 25, homes.third, undefined, { balance: 0, hasCredits: false });
    const inspect2 = inspectCodexRotation(env, { storePath });
    expect(inspect2.reason).toBe('rotated');
    expect(inspect2.to).toBe('third');
    expect(resolveCodexAccountForRun(env, { storePath })).toEqual({
      name: 'third',
      storeKey: 'openai-codex:third',
      home: homes.third!,
      source: 'rotated',
    });

    // Explicit account selection wins over rotation.
    const pinnedEnv = { ELANOUS_CODEX_ACCOUNT: 'default', CODEX_HOME: homes.default } as NodeJS.ProcessEnv;
    expect(inspectCodexRotation(pinnedEnv, { storePath }).reason).toBe('explicit');
    expect(resolveCodexAccountForRun(pinnedEnv, { storePath })).toEqual({
      name: 'default',
      storeKey: 'openai-codex',
      home: homes.default!,
      source: 'env',
    });
  } finally {
    _setCodexAccountOutboundSenderForTesting(null);
    resetElanousConfigDir();
    if (previousState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = previousState;
    if (previousSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE; else process.env.ELANOUS_STATE_DIR_SOURCE = previousSource;
    rmSync(root, { recursive: true, force: true });
  }
});

const BALANCED_CHOICES_REQUIRED = 3; // Source: both eligible accounts must receive three choices across ten deterministic runs (rotation distribution fixture).
// Source: the credit-pace fixture keeps usage below its test threshold before exhaustion.
const CREDIT_PACE_USED_PERCENT = 90;
const CREDIT_PACE_THRESHOLD_PERCENT = 95;

test('new run balances healthy accounts by remaining capacity and keeps the run choice stable', () => {
  const current = { name: 'first', storeKey: 'openai-codex', home: '/h/first', source: 'default' } as const;
  const candidates = [
    { name: 'first', storeKey: 'openai-codex', home: '/h/first', reached: false, usedPercent: 19 },
    { name: 'busy', storeKey: 'openai-codex:busy', home: '/h/busy', reached: false, usedPercent: 92 },
    { name: 'other', storeKey: 'openai-codex:other', home: '/h/other', reached: false, usedPercent: 33 },
  ];
  const input = { current, explicit: false, enabled: true, currentReached: false, currentUsedPercent: 19,
    resetCreditAvailability: 'unavailable' as const, candidates };
  const chosen = Array.from({ length: 10 }, (_, index) => {
    const decision = decideCodexRotation({ ...input, balanceKey: `run-${index}` });
    return decision.to?.name ?? current.name;
  });
  expect(chosen.filter((name) => name === 'busy')).toHaveLength(0);
  expect(chosen.filter((name) => name === 'first').length).toBeGreaterThanOrEqual(BALANCED_CHOICES_REQUIRED);
  expect(chosen.filter((name) => name === 'other').length).toBeGreaterThanOrEqual(BALANCED_CHOICES_REQUIRED);
  expect(decideCodexRotation({ ...input, balanceKey: 'run-4' }).to?.name ?? current.name).toBe(chosen[4]);
});

test('run id keeps ordinal selection when usage is unknown and still skips an unhealthy account', () => {
  const current = { name: 'default', storeKey: 'openai-codex', home: '/h/default', source: 'default' } as const;
  const team = { name: 'team', storeKey: 'openai-codex:team', home: '/h/team', reached: undefined };
  const third = { name: 'third', storeKey: 'openai-codex:third', home: '/h/third', reached: undefined };
  const input = {
    current, explicit: false, enabled: true,
    currentReached: undefined, currentUsedPercent: undefined,
    resetCreditAvailability: 'unavailable' as const,
    candidates: [team, third],
    balanceKey: 'run-mirror-unknown-usage',
  };
  expect(decideCodexRotation(input)).toMatchObject({ reason: 'rotated', to: { name: 'team' } });
  expect(decideCodexRotation({
    ...input,
    candidates: [{ ...team, unhealthy: true }, third],
  })).toMatchObject({ reason: 'rotated', to: { name: 'third' } });
});

describe('일별 선불 크레딧 페이스', () => {
  const current = { name: 'third', storeKey: 'k-third', home: '/h/third', source: 'default' } as const;
  const team = { name: 'team', storeKey: 'k-team', home: '/h/team', reached: true, usedPercent: 100, creditBalance: 65_833, hasCredits: true };
  const base = { current, explicit: false, enabled: true, currentReached: false,
    currentUsedPercent: CREDIT_PACE_USED_PERCENT, thresholdPercent: CREDIT_PACE_THRESHOLD_PERCENT,
    resetCreditAvailability: 'unavailable', candidates: [team] } as const;
  // CODEX-ORDER(10-09): 구독 → 리셋권 → 크레딧. 페이스는 «구독 남은 계정도 리셋권도 없을 때»만 본다.
  const exhausted = { ...base, currentReached: true, currentUsedPercent: 100 } as const;
  test('찬 team 구독의 크레딧을 미달 몫만큼 먼저 쓰고, 몫이 차면 기존 판정으로 돌아간다', () => {
    expect(decideCodexRotation({ ...exhausted, creditPace: { active: true } }).reason).toBe('credit-pace');
    expect(decideCodexRotation({ ...exhausted, creditPace: { active: true } }).to?.name).toBe('team');
    // 순서 ① 구독이 남아 있으면 페이스가 켜져도 구독에 머문다.
    expect(decideCodexRotation({ ...base, creditPace: { active: true } }).reason).toBe('not-reached');
    // 순서 ② 리셋권이 있으면 페이스(크레딧)보다 먼저다.
    expect(decideCodexRotation({ ...exhausted, resetCreditAvailability: 'available', creditPace: { active: true } }).reason).toBe('reset-credit-available');
    expect(decideFallback({ rotation: { reason: 'credit-pace', to: team }, chain: ['codex-rotate', 'grok'], grokAvailable: true }))
      .toEqual({ action: 'codex-rotate', to: team });
    expect(decideFallback({ rotation: { reason: 'credit-pace' }, chain: ['codex-rotate', 'grok'], grokAvailable: true }))
      .toEqual({ action: 'stay', why: 'not-reached' });
    expect(decideCodexRotation({ ...base, creditPace: { active: false } }).reason).toBe('not-reached');
    expect(decideCodexRotation(base).reason).toBe('not-reached');
  });
  test('미달 구독·크레딧 불명 또는 없음이면 페이스가 아닌 기존 규칙', () => {
    for (const candidate of [{ ...team, reached: false, usedPercent: 8 }, { ...team, creditBalance: 0 }, { ...team, hasCredits: false }]) {
      expect(decideCodexRotation({ ...base, candidates: [candidate], creditPace: { active: true } }).reason).toBe('not-reached');
    }
  });
  test('잔액 많은 찬 계정을 선택하고 명시/비활성 설정은 페이스보다 우선한다', () => {
    const alternatives = [team, { ...team, name: 'backup', storeKey: 'k-backup', creditBalance: 90_000 }];
    expect(decideCodexRotation({ ...exhausted, candidates: alternatives, creditPace: { active: true } }).to?.name).toBe('backup');
    expect(decideCodexRotation({ ...base, candidates: alternatives, explicit: true, creditPace: { active: true } }).reason).toBe('explicit');
    expect(decideCodexRotation({ ...base, candidates: alternatives, enabled: false, creditPace: { active: true } }).reason).toBe('disabled');
  });
  test('순서 ① — 페이스가 켜져도 구독이 남은 다른 계정이 있으면 그 계정으로 회전한다(rotated)', () => {
    const fresh = { name: 'fresh', storeKey: 'k-fresh', home: '/h/fresh', reached: false, usedPercent: 10, creditBalance: 0, hasCredits: false };
    const d = decideCodexRotation({ ...exhausted, candidates: [team, fresh], creditPace: { active: true } });
    expect(d.reason).toBe('rotated');
    expect(d.to?.name).toBe('fresh');
  });
  test('현재 계정이 찬 구독이며 크레딧을 보유하면 그 자리에 머문다', () => {
    expect(decideCodexRotation({ ...base, currentReached: true, currentUsedPercent: 100, currentCreditBalance: 10, currentHasCredits: true, creditPace: { active: true } }).reason).toBe('credit-pace');
    expect(decideCodexRotation({ ...base, currentReached: true, currentUsedPercent: 100, currentCreditBalance: 10, currentHasCredits: true, creditPace: { active: true } }).to).toBeUndefined();
  });
});

test('policy + ledger + quota signal feed both inspection and runtime rotation', () => {
  const root = mkdtempSync(join(tmpdir(), 'codex-pace-wiring-'));
  const previous = process.env.ELANOUS_STATE_DIR;
  const previousSource = process.env.ELANOUS_STATE_DIR_SOURCE;
  try {
    process.env.ELANOUS_STATE_DIR = root;
    delete process.env.ELANOUS_STATE_DIR_SOURCE;
    setElanousConfigDir(root);
    mkdirSync(join(root, 'policy'), { recursive: true });
    writeFileSync(join(root, 'policy/llm.yaml'), 'credits:\n  codex: use\n  pace:\n    targetPerDay: 2200\n    until: 2099-12-31\n');
    const storePath = join(root, 'auth.json');
    const homes: Record<string, string> = Object.fromEntries(['third', 'team'].map(name => [name, join(root, name)]));
    for (const name of ['third', 'team']) {
      mkdirSync(homes[name]!, { recursive: true });
      saveTokens(`openai-codex:${name}`, { accessToken: 'a', refreshToken: 'r', expiresAt: null }, { mirrorCodex: false, codexHome: homes[name] }, storePath);
    }
    writeQuotaSignal(undefined, 100, homes.third, undefined, { balance: 0, hasCredits: false }); // CODEX-ORDER: 구독이 찬 뒤에만 페이스
    writeQuotaSignal(undefined, 100, homes.team, undefined, { balance: 65_833, hasCredits: true });
    recordCreditBalances({ team: 65_833 }, new Date());
    _setCodexAccountOutboundSenderForTesting(() => true);
    const env = { ELANOUS_CODEX_ACCOUNT: '', CODEX_HOME: homes.third } as NodeJS.ProcessEnv;
    // The unpinned default path needs to resolve to third while the account remains non-explicit.
    saveTokens('openai-codex', { accessToken: 'a', refreshToken: 'r', expiresAt: null }, { mirrorCodex: false, codexHome: homes.third }, storePath);
    expect(inspectCodexRotation(env, { storePath }).reason).toBe('credit-pace');
    expect(inspectCodexRotation(env, { storePath }).to).toBe('team');
    expect(resolveCodexAccountForRun(env, { storePath }).name).toBe('team');
    recordCreditBalances({ team: 62_000 }, new Date());
    writeQuotaSignal(undefined, 100, homes.team, undefined, { balance: 62_000, hasCredits: true });
    // 페이스 몫이 차면 페이스 갈래는 닫힌다. 정책 `credits.codex: use`(#26407 부터 파일이 실제로 읽힌다)라
    //   지출 순서 «다른 계정 구독 → 리셋권 → 선불 크레딧»의 마지막 칸으로 내려간다 — 지금 계정(third)은 크레딧 0 이라
    //   크레딧이 남은 team 으로 옮긴다(CREDIT-SPEND-ORDER 10-12: 이 이동은 «크레딧 진입» 표지를 단다).
    const afterPace = inspectCodexRotation(env, { storePath });
    expect(afterPace.reason).toBe('rotated');
    expect(afterPace.to).toBe('team');
    expect(decideCodexRotation({
      current: { name: 'third', storeKey: 'k-third', home: homes.third!, source: 'default' }, explicit: false, enabled: true,
      currentReached: true, currentUsedPercent: 100, resetCreditAvailability: 'unavailable', creditsAllowed: true,
      currentCreditBalance: 0, currentHasCredits: false, creditPace: { active: false },
      candidates: [{ name: 'team', storeKey: 'k-team', home: homes.team!, reached: true, usedPercent: 100, creditBalance: 62_000, hasCredits: true }],
    }).creditEntry).toBe(true);
  } finally {
    _setCodexAccountOutboundSenderForTesting(null);
    resetElanousConfigDir();
    if (previous === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = previous;
    if (previousSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE; else process.env.ELANOUS_STATE_DIR_SOURCE = previousSource;
    rmSync(root, { recursive: true, force: true });
  }
});

describe('크레딧 정책 — 크레딧이 더 남은 계정으로 (09-28)', () => {
  const cand = (name: string, creditBalance?: number, hasCredits?: boolean) => ({
    name, storeKey: `k-${name}`, home: `/h/${name}`, reached: true as const, usedPercent: 100,
    ...(creditBalance === undefined ? {} : { creditBalance }), ...(hasCredits === undefined ? {} : { hasCredits }),
  });
  const base = {
    current: { name: 'default', storeKey: 'openai-codex', home: '/h/default', source: 'default' },
    explicit: false, enabled: true, currentReached: true, currentUsedPercent: 100,
    resetCreditAvailability: 'unavailable', creditsAllowed: true,
  } as const;
  test('지금 계정 크레딧이 바닥나면 가장 많이 남은 계정으로 옮긴다', () => {
    const d = decideCodexRotation({ ...base, currentCreditBalance: 0, currentHasCredits: false, candidates: [cand('team', 29_998, true), cand('third', 25_000, true)] } as never);
    expect(d.reason).toBe('rotated');
    expect(d.to?.name).toBe('team');
  });
  test('다른 계정이 20% 넘게 많으면 옮기고, 비슷하면 머문다(흔들림 방지)', () => {
    expect(decideCodexRotation({ ...base, currentCreditBalance: 20_000, currentHasCredits: true, candidates: [cand('team', 29_998, true)] } as never).to?.name).toBe('team');
    expect(decideCodexRotation({ ...base, currentCreditBalance: 27_000, currentHasCredits: true, candidates: [cand('team', 29_998, true)] } as never).reason).toBe('credits-allowed');
  });
  test('잔액을 모르면 종전대로 머문다 · 크레딧 정책이 아니면 no-candidate', () => {
    expect(decideCodexRotation({ ...base, candidates: [cand('team')] } as never).reason).toBe('credits-allowed');
    expect(decideCodexRotation({ ...base, creditsAllowed: false, currentCreditBalance: 0, candidates: [cand('team', 29_998, true)] } as never).reason).toBe('no-candidate');
  });
  test('지금 계정 잔액을 입력으로 못 받으면 후보 목록의 같은 이름 줄에서 읽는다', () => {
    const d = decideCodexRotation({ ...base, candidates: [cand('default', 19_787, true), cand('team', 29_998, true), cand('third', 25_000, true)] } as never);
    expect(d.to?.name).toBe('team');
  });
});

describe('CREDIT-SPEND-ORDER — 크레딧 진입은 머물든 옮기든 💳 알림 ⊕ credit-spend-start (10-12 S2)', () => {
  function fixture(scen: 'stay' | 'move') {
    const root = mkdtempSync(join(tmpdir(), `codex-credit-entry-${scen}-`));
    setElanousConfigDir(root);
    mkdirSync(join(root, 'policy'), { recursive: true });
    writeFileSync(join(root, 'policy/llm.yaml'), 'credits:\n  codex: use\n');
    const storePath = join(root, 'auth.json');
    const homes: Record<string, string> = {};
    for (const name of ['team', 'third']) {
      homes[name] = join(root, name); mkdirSync(homes[name]!, { recursive: true });
      saveTokens(`openai-codex:${name}`, { accessToken: 'a', refreshToken: 'r', expiresAt: null }, { mirrorCodex: false, codexHome: homes[name] }, storePath);
    }
    saveTokens('openai-codex', { accessToken: 'a', refreshToken: 'r', expiresAt: null }, { mirrorCodex: false, codexHome: homes.third }, storePath);
    // 모든 구독 100% · 리셋권 없음 — 크레딧 단계.
    writeQuotaSignal(undefined, 100, homes.third, undefined, scen === 'stay' ? { balance: 50_000, hasCredits: true } : { balance: 0, hasCredits: false });
    writeQuotaSignal(undefined, 100, homes.team, undefined, scen === 'stay' ? { balance: 0, hasCredits: false } : { balance: 60_000, hasCredits: true });
    const sent: string[] = [];
    _setCodexAccountOutboundSenderForTesting((text) => { sent.push(text); return true; });
    const events: string[] = [];
    const originalLog = debug.log;
    (debug as { log: typeof debug.log }).log = ((category: string, event: string, ...rest: unknown[]) => {
      if (category === 'oauth.codex-account') events.push(event);
      return (originalLog as (...a: unknown[]) => void).call(debug, category, event, ...rest);
    }) as typeof debug.log;
    const env = { ELANOUS_CODEX_ACCOUNT: '', CODEX_HOME: homes.third } as NodeJS.ProcessEnv;
    const counterPath = join(root, 'budget', 'codex-credit-spend-alert.json');
    const cleanup = () => {
      (debug as { log: typeof debug.log }).log = originalLog;
      _setCodexAccountOutboundSenderForTesting(null);
      resetElanousConfigDir();
      rmSync(root, { recursive: true, force: true });
    };
    return { storePath, env, counterPath, sent, events, cleanup };
  }
  for (const [scen, reason, account] of [['stay', 'credits-allowed', 'default'], ['move', 'credits-rotated', 'team']] as const) {
    test(`${scen}: ${account} 크레딧으로(지금 계정 = 기본 슬롯 · third 홈) — 💳 1통 · credit-spend-start 1 · 둘째 호출 중복 0`, () => {
      const t = fixture(scen);
      try {
        const r1 = resolveCodexAccountForRun(t.env, { storePath: t.storePath, counterPath: t.counterPath });
        const r2 = resolveCodexAccountForRun(t.env, { storePath: t.storePath, counterPath: t.counterPath });
        expect([r1.name, r2.name]).toEqual([account, account]);
        const credit = t.sent.filter((text) => text.startsWith('💳 Codex credits in use'));
        expect(credit).toHaveLength(1);
        expect(credit[0]).toContain(`account: ${account}`);
        expect(credit[0]).toContain(`reason: ${reason}`);
        expect(t.events.filter((e) => e === 'credit-spend-start')).toHaveLength(1);
        expect(t.events.filter((e) => e === 'credit-spend-alert-skipped')).toHaveLength(1); // 둘째 호출 = already-alerted-today
      } finally { t.cleanup(); }
    });
  }
});

// CODEX-OWNER-MIRROR-EXPIRED-REMOTE (12-08 S1): mbp·msb1 — codex third 계정 미러 만료/없음 +
// 기본 계정 97% 소진 → 폴백 실패 → 구현 캡슐 40초 pod-died. 이 시험은 회전이 «미러 항목의
// 만료»를 감지해 unhealthy 로 표시하는지(= 회전이 죽은 third 로 넘어가지 않는지)를 고정한다.
test('CODEX-OWNER-MIRROR-EXPIRED-REMOTE — 만료된 owner-mirror third 계정은 회전 후보에서 unhealthy 로 빠진다', () => {
  const root = mkdtempSync(join(tmpdir(), 'codex-mirror-expired-'));
  const previousState = process.env.ELANOUS_STATE_DIR;
  const previousSource = process.env.ELANOUS_STATE_DIR_SOURCE;
  const mirrorEnv = ['CODEX_HOME', 'ELANOUS_REMOTE_CODEX_ACCESS_ONLY', 'ELANOUS_REMOTE_CODEX_MIRROR_PATH'] as const;
  const previousMirror = mirrorEnv.map(key => [key, process.env[key]] as const);
  _setCodexAccountOutboundSenderForTesting(() => true);
  try {
    process.env.ELANOUS_STATE_DIR = root;
    delete process.env.ELANOUS_STATE_DIR_SOURCE;
    setElanousConfigDir(root);
    const storePath = join(root, 'auth.json');
    const homes: Record<string, string> = {};
    for (const name of ['third', 'team']) {
      homes[name] = join(root, name); mkdirSync(homes[name]!, { recursive: true });
    }
    // ⛔ third 는 정본 스토어에 두지 않는다 — 미러가 들여온 계정(#126554 후보 우주)이어야
    // buildRotationCandidates 가 미러 행(storePath === mirrorPath)을 그대로 심는다.
    saveTokens('openai-codex:team', { accessToken: 'tok-team', refreshToken: 'ref-team', expiresAt: null }, { mirrorCodex: false, codexHome: homes.team }, storePath);
    // 기본 계정 = third 홈, 97% 소진(미달 — 핀 해제 없이 회전이 일어나는 소진 국면).
    saveTokens('openai-codex', { accessToken: 'tok-default', refreshToken: 'ref-default', expiresAt: null }, { mirrorCodex: false, codexHome: homes.third }, storePath);
    writeQuotaSignal(undefined, 97, homes.third, undefined, { balance: 0, hasCredits: false });
    writeQuotaSignal(undefined, 10, homes.team, undefined, { balance: 0, hasCredits: false });
    // owner mirror 스토어: third 의 접근 사본이 «만료» 상태(expiresAt 과거) — readCodexOwnerAccessMirror 가 throw(reason=expiry).
    const mirrorPath = join(root, 'remote-parent-credentials', 'cli-mirror', 'auth.json');
    delete process.env.CODEX_HOME;
    process.env.ELANOUS_REMOTE_CODEX_ACCESS_ONLY = '1';
    process.env.ELANOUS_REMOTE_CODEX_MIRROR_PATH = mirrorPath;
    mkdirSync(dirname(mirrorPath), { recursive: true });
    // 액세스 전용 미러(리프레시 없음): camelCase refreshToken 와 스네이크 refresh_token 이 모두
    // 빈 문자열이어야 readCodexOwnerAccessMirror 의 reason 사다리가 refresh-missing/refresh-not-empty
    // 를 넘어 expiry 까지 내려간다(12-08 S1 실계측 reason=expiry).
    saveTokens('openai-codex:third', { accessToken: 'mirror-tok', refreshToken: '', expiresAt: Date.now() - 60_000 }, { mirrorCodex: true, codexHome: homes.third, authMode: 'chatgpt' }, mirrorPath);
    const mirrorRaw = JSON.parse(readFileSync(mirrorPath, 'utf8')) as { providers: Record<string, { tokens: { refresh_token?: string } }> };
    mirrorRaw.providers['openai-codex:third']!.tokens.refresh_token = '';
    writeFileSync(mirrorPath, JSON.stringify(mirrorRaw));
    const env = { ELANOUS_CODEX_ACCOUNT: '', CODEX_HOME: homes.third } as NodeJS.ProcessEnv;
    const inspection = inspectCodexRotation(env, { storePath });
    const mirrorThird = inspection.candidates.find((c) => c.storeKey === 'openai-codex:third');
    expect(mirrorThird?.mirrorRejected).toBe('expiry');
    expect(mirrorThird?.unhealthy).toBe(true);
    // 97% 국면(credit-pace 없음·크레딧 0) — 죽은 third 미러로 회전하지 않는다: 해결이 team 이거나 머물더라도 third 미러 아님.
    const resolved = resolveCodexAccountForRun(env, { storePath });
    expect(resolved.name).not.toBe('third');
  } finally {
    _setCodexAccountOutboundSenderForTesting(null);
    for (const [key, value] of previousMirror) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    resetElanousConfigDir();
    if (previousState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = previousState;
    if (previousSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE; else process.env.ELANOUS_STATE_DIR_SOURCE = previousSource;
    rmSync(root, { recursive: true, force: true });
  }
});
