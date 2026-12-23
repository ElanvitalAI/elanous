// Unified usage assembly — injected fetch, no live credentials, no network.

import { describe, expect, it } from 'bun:test';
import { debug } from '../debug/log.js';
import { Command } from 'commander';
import { visibleWidth } from '../tui.js';
import { grokUsageToSnapshot } from './fetchers/grok.js';
import { grokQuotaFromUsageSnapshot } from '../oauth/fallback-chain.js';
import { collectUnifiedUsage, formatCodexHomeSignals, formatUnifiedUsage, formatUsageCompact, resetClaudeUsageCacheForTest } from './unified-usage.js';
import { llmUsageSnapshotFromReport } from '../statusline/sources/llm-usage.js';
import { registerUsageCommand } from '../cli/usage-cli.js';
import { executeUsageSlash } from '../skills/tools/usage-slash.js';
import { parseGrokBilling } from '../grok/usage.js';
import type { GrokUsageResult } from '../grok/usage.js';
import type { GrokCredential } from '../grok/credential.js';
import type { UsageSnapshot } from './types.js';
import { simWorldScenarios as openRouterUsageScene } from '../ux-sim/sim-world/supervisors/openrouter-usage-ordinary-key.js';
import type { SimWorldScenarioContext } from '../ux-sim/sim-world/types.js';

const GROK_OK = parseGrokBilling({
  creditUsagePercent: 42,
  currentPeriod: { type: 'USAGE_PERIOD_TYPE_WEEKLY', start: '2026-08-07T13:07:00Z', end: '2026-08-14T13:07:00Z' },
  prepaidBalance: 3,
  monthlyLimit: 25,
  used: 7.5,
})!;

function grokOk(): GrokUsageResult {
  return { status: 'ok', usage: GROK_OK };
}

const GROK_CREDENTIAL: GrokCredential = {
  kind: 'subscription',
  baseUrl: 'https://cli-chat-proxy.grok.com/v1',
  token: 'test-token',
  headers: {},
  source: 'auth.json',
};

function codexSnap(
  used: number,
  remaining: number,
  window: Partial<UsageSnapshot['windows'][number]> = {},
): UsageSnapshot {
  return {
    provider: 'codex',
    windows: [{
      kind: 'weekly',
      windowMinutes: 10_080,
      limit: 100,
      used,
      remainingPercent: remaining,
      resetsAt: 1_786_163_948_000,
      ...window,
    }],
    credits: { balance: 10, hasCredits: true, unlimited: false },
    fetchedAt: 1,
    source: 'cli-rpc',
  };
}

describe('collectUnifiedUsage — 계정 행 × 크레딧 축 × 구독 축', () => {
  it('계정이 여럿이면 계정마다 행이 나오고 각 행에 두 축이 각각 있다', async () => {
    const homes: string[] = [];
    const report = await collectUnifiedUsage({
      listCodexAccounts: () => [
        { name: 'default', storeKey: 'openai-codex' },
        { name: 'team', storeKey: 'openai-codex:team' },
      ],
      loadCodexHome: (key) => key === 'openai-codex:team' ? '/tmp/codex-team' : '/tmp/codex-default',
      fetchCodex: async (opts) => {
        homes.push(opts.codexHome ?? '(none)');
        return codexSnap(opts.codexHome?.includes('team') ? 10 : 80, opts.codexHome?.includes('team') ? 90 : 20);
      },
      fetchGrok: async () => grokOk(),
      resolveGrokCredential: () => GROK_CREDENTIAL,
    });
    const codex = report.rows.filter((r) => r.provider === 'codex');
    expect(codex).toHaveLength(2);
    expect(report.accountCounts.codex).toBe(2);
    expect(codex.every((r) => r.accountCount === 2 && r.soleAccount === false)).toBe(true);
    expect(codex.map((r) => r.accountName)).toEqual(['default', 'team']);
    expect(codex[0]!.quotaObservations).toEqual([{ account: 'default', pool: null, window: 'weekly', status: 'ok',
      remainingPercent: 20, resetsAtMs: 1_786_163_948_000 }]);
    expect(codex[0]!.credits.status).toBe('ok');
    expect(codex[0]!.subscription.status).toBe('available');
    expect(codex[1]!.subscription.status).toBe('available');
    const grok = report.rows.find((r) => r.provider === 'grok')!;
    expect(grok.credits.status).toBe('ok');
    expect(grok.subscription).toEqual({
      status: 'available', remainingPercent: 58,
      resetsAt: Date.parse('2026-08-14T13:07:00Z'), windowKind: 'weekly',
    });
    expect(homes).toEqual(['/tmp/codex-default', '/tmp/codex-team']);
    expect(process.env.CODEX_HOME).not.toBe('/tmp/codex-team');
  });

  it('CODEX-DEFAULT-TEST-LEAK — a vanished stored home: default falls back to its rule · a named account says what is wrong', async () => {
    const homes: string[] = [];
    const report = await collectUnifiedUsage({
      listCodexAccounts: () => [
        { name: 'default', storeKey: 'openai-codex' },
        { name: 'team', storeKey: 'openai-codex:team' },
        { name: 'third', storeKey: 'openai-codex:third' },
      ],
      loadCodexHome: (key) => key === 'openai-codex' ? '/tmp/gone/tui-request-size-compact-X/codex'
        : key === 'openai-codex:team' ? '/tmp/gone/team' : '/tmp/codex-third',
      codexHomeExists: (home) => !home.startsWith('/tmp/gone/'),
      fetchCodex: async (opts) => { homes.push(opts.codexHome ?? '(none)'); return codexSnap(19, 81); },
      codexHomeSignals: () => [],
      fetchGrok: async () => grokOk(),
      resolveGrokCredential: () => GROK_CREDENTIAL,
    });
    const codex = report.rows.filter((r) => r.provider === 'codex');
    expect(codex.map((r) => [r.accountName, r.credits.status])).toEqual([['default', 'ok'], ['team', 'error'], ['third', 'ok']]);
    // default never spawns against the vanished temp home — the default rule (no explicit home) is used
    expect(homes).toEqual(['(none)', '/tmp/codex-third']);
    const team = codex[1]!.credits;
    expect(team.status === 'error' && team.detail).toContain('codexHome missing: /tmp/gone/team');
    expect(team.status === 'error' && team.detail).toContain('account import team');
  });

  it('CODEX-USAGE-MIRROR-HOME — a named account with no recorded home is ✗ «home unknown», never the default account\'s numbers under its name', async () => {
    // 12-10 hand hosts: third had no row in the store its home was read from, so its fetch ran against the default home
    //   and the row said «third 100%» (the default account's weekly) while HQ read third at 26%.
    const homes: string[] = [];
    const report = await collectUnifiedUsage({
      listCodexAccounts: () => [
        { name: 'default', storeKey: 'openai-codex' },
        { name: 'team', storeKey: 'openai-codex:team' },
        { name: 'third', storeKey: 'openai-codex:third' },
      ],
      loadCodexHome: (key) => key === 'openai-codex:team' ? '/mirror/codex-accounts/team' : undefined,
      codexHomeExists: () => true,
      fetchCodex: async (opts) => { homes.push(opts.codexHome ?? '(default)'); return opts.codexHome ? codexSnap(76, 24) : codexSnap(100, 0); },
      codexHomeSignals: () => [],
      fetchGrok: async () => grokOk(),
      resolveGrokCredential: () => GROK_CREDENTIAL,
    });
    const codex = report.rows.filter((r) => r.provider === 'codex');
    expect(codex.map((r) => [r.accountName, r.credits.status])).toEqual([['default', 'ok'], ['team', 'ok'], ['third', 'error']]);
    // third is never fetched through the default home (that read printed the default account's 100% as «third»)
    expect(homes).toEqual(['(default)', '/mirror/codex-accounts/team']);
    const third = codex[2]!.credits;
    expect(third.status === 'error' && third.detail).toContain('codexHome unknown for third');
  });

  it('계정이 하나뿐이면 하나뿐임이 값으로 보인다', async () => {
    const report = await collectUnifiedUsage({
      listCodexAccounts: () => [{ name: 'default', storeKey: 'openai-codex' }],
      loadCodexHome: () => '/tmp/codex-default',
      fetchCodex: async () => codexSnap(50, 50),
      fetchGrok: async () => ({ status: 'unauthorized' }),
      resolveGrokCredential: () => GROK_CREDENTIAL,
    });
    const grok = report.rows.find((r) => r.provider === 'grok')!;
    expect(grok.accountCount).toBe(1);
    expect(grok.soleAccount).toBe(true);
    expect(report.accountCounts.grok).toBe(1);
    expect(report.accountCounts.codex).toBe(1);
    const text = formatUnifiedUsage(report);
    expect(text).toContain('grok  accounts=1  (하나뿐)');
    expect(text).toContain('codex  accounts=1  (하나뿐)');
  });

  it('Grok 주간 quota 를 subscription 축으로 실제 읽고 credits 축은 보존한다', async () => {
    const report = await collectUnifiedUsage({
      listCodexAccounts: () => [],
      fetchCodex: async () => { throw new Error('codex should not run when no accounts'); },
      fetchGrok: async () => grokOk(),
      resolveGrokCredential: () => GROK_CREDENTIAL,
    });
    const grok = report.rows.find((r) => r.provider === 'grok')!;
    expect(grok.credits.status).toBe('ok');
    if (grok.credits.status === 'ok') expect(grok.credits.usedPercent).toBe(42);
    expect(grok.subscription).toEqual({
      status: 'available', remainingPercent: 58,
      resetsAt: Date.parse('2026-08-14T13:07:00Z'), windowKind: 'weekly',
    });
    const snapshot = grokUsageToSnapshot(GROK_OK, 1);
    expect(snapshot.windows).toEqual([{
      kind: 'weekly', windowMinutes: 10_080, limit: 100,
      used: 42, remainingPercent: 58, resetsAt: Date.parse('2026-08-14T13:07:00Z'),
    }]);
    expect(grokQuotaFromUsageSnapshot(snapshot)).toBe('usable');
    const text = formatUnifiedUsage(report);
    expect(text).toContain('credits.usedPercent');
    expect(text).toContain('42%');
    expect(text).toContain('available remaining=58% weekly');
    const subLine = text.split('\n').find((l) => l.includes('grok') && l.includes('default'));
    expect(subLine).toBeDefined();
    expect(subLine).toContain('42%');
    expect(subLine).toContain('available remaining=58% weekly');
    expect(subLine).not.toMatch(/available remaining=42/);
  });

  it('부분 실패는 그 행의 credits.status=error 이고 다른 행은 산다', async () => {
    const report = await collectUnifiedUsage({
      listCodexAccounts: () => [
        { name: 'default', storeKey: 'openai-codex' },
        { name: 'team', storeKey: 'openai-codex:team' },
      ],
      loadCodexHome: (key) => key === 'openai-codex:team' ? '/tmp/team' : '/tmp/default',
      fetchCodex: async (opts) => {
        if (opts.codexHome?.includes('team')) throw new Error('team down');
        return codexSnap(11, 89);
      },
      fetchGrok: async () => ({ status: 'error', detail: 'billing 500' }),
      resolveGrokCredential: () => GROK_CREDENTIAL,
    });
    const team = report.rows.find((r) => r.accountName === 'team')!;
    expect(team.credits).toEqual({ status: 'error', detail: 'team down' });
    const def = report.rows.find((r) => r.accountName === 'default')!;
    expect(def.credits.status).toBe('ok');
    const grok = report.rows.find((r) => r.provider === 'grok')!;
    expect(grok.credits).toEqual({ status: 'error', detail: 'billing 500' });
  });
});

describe('claude 구독 행 — 5시간 창 ⊕ 7일 창 (2026-10-11)', () => {
  const noOthers = {
    listCodexAccounts: () => [] as { name: string; storeKey: string }[],
    resolveGrokCredential: () => null,
    openRouterKey: () => undefined,
  };
  const claudeSnap = (): UsageSnapshot => ({
    provider: 'claude',
    windows: [
      { kind: 'session', windowMinutes: 300, limit: 100, used: 8, remainingPercent: 92, resetsAt: Date.parse('2026-10-11T07:00:00Z') },
      { kind: 'weekly', windowMinutes: 10_080, limit: 100, used: 77, remainingPercent: 23, resetsAt: Date.parse('2026-10-14T07:00:00Z') },
    ],
    fetchedAt: 1,
    source: 'oauth-api',
  });

  it('토큰이 없으면 claude 행을 안 만든다 — 0행 ≠ 0% 사용', async () => {
    const r = await collectUnifiedUsage({ ...noOthers, resolveClaudeToken: () => null });
    expect(r.rows.some((x) => x.provider === 'claude')).toBe(false);
    // 토큰이 없으면 칸·줄 자체를 안 싣는다 — 종전 JSON·문면과 바이트 동일(zai 와 같은 접기).
    expect(r.accountCounts.claude).toBeUndefined();
    expect('claude' in r.accountCounts).toBe(false);
    expect(formatUnifiedUsage(r)).not.toContain('claude');
  });

  it('토큰이 있으면 5시간 창은 credits 축 · 7일 창은 subscription 축에 리셋 시각과 함께', async () => {
    const r = await collectUnifiedUsage({ ...noOthers, resolveClaudeToken: () => 'tok', fetchClaude: async () => claudeSnap() });
    const row = r.rows.find((x) => x.provider === 'claude')!;
    expect(row.accountName).toBe('default');
    expect(row.accountCount).toBe(1);
    expect(row.soleAccount).toBe(true);
    expect(row.credits).toMatchObject({
      status: 'ok',
      usedPercent: 8,
      periodType: 'session',
      periodStart: '2026-10-11T02:00:00.000Z',
      periodEnd: '2026-10-11T07:00:00.000Z',
    });
    expect(row.subscription).toEqual({
      status: 'available', remainingPercent: 23,
      resetsAt: Date.parse('2026-10-14T07:00:00Z'), windowKind: 'weekly',
    });
    expect(row.resetCredits).toEqual({ status: 'not-applicable' });
    const text = formatUnifiedUsage(r);
    expect(text).toContain('claude  accounts=1  (하나뿐)');
    const claudeLine = text.split('\n').find((l) => l.includes('claude') && l.includes('default'))!;
    expect(claudeLine).toContain('8%');
    expect(claudeLine).toContain('session 2026-10-11~2026-10-11');
    expect(claudeLine).toContain('available remaining=23% weekly');
  });

  it('조회가 실패하면 그 행만 error 로 접고 다른 행은 산다', async () => {
    const r = await collectUnifiedUsage({
      ...noOthers,
      resolveClaudeToken: () => 'tok',
      fetchClaude: async () => { throw new Error('Claude OAuth usage 401'); },
    });
    const row = r.rows.find((x) => x.provider === 'claude')!;
    expect(row.credits).toEqual({ status: 'error', detail: 'Claude OAuth usage 401' });
    expect(row.subscription).toEqual({ status: 'unavailable', reason: 'query-does-not-supply' });
  });
});

describe('claude 조회 실패 — 다른 공급자 행은 산다 (CLAUDE-USAGE-WINDOW)', () => {
  it('토큰 해석기가 던지면 행 0 · usage/claude-token-resolve-failed 관측', async () => {
    const seen: unknown[] = [];
    const off = debug.registerSink({ name: 'claude-token-resolve-failed', emit: (record) => { if (record.category === 'usage' && record.event === 'claude-token-resolve-failed') seen.push(record.data); } });
    let r: Awaited<ReturnType<typeof collectUnifiedUsage>>;
    try {
      r = await collectUnifiedUsage({
        listCodexAccounts: () => [], resolveGrokCredential: () => null, openRouterKey: () => undefined,
        resolveClaudeToken: () => { throw new Error('credentials.json corrupt'); },
      });
    } finally { off(); }
    expect(r.rows.some((x) => x.provider === 'claude')).toBe(false);
    expect('claude' in r.accountCounts).toBe(false);
    expect(seen).toContainEqual(expect.objectContaining({ detail: 'credentials.json corrupt' }));
  });

  it('claude 가 429 로 실패해도 codex·grok 행은 ok 그대로 · claude 만 error 한 행', async () => {
    const r = await collectUnifiedUsage({
      listCodexAccounts: () => [{ name: 'default', storeKey: 'openai-codex' }],
      loadCodexHome: () => '/tmp/codex-default',
      fetchCodex: async () => codexSnap(50, 50),
      fetchGrok: async () => grokOk(),
      resolveGrokCredential: () => GROK_CREDENTIAL,
      openRouterKey: () => undefined,
      resolveClaudeToken: () => 'tok',
      fetchClaude: async () => { throw new Error('Claude OAuth usage 429 Too Many Requests'); },
    });
    expect(r.rows.find((x) => x.provider === 'codex')!.credits.status).toBe('ok');
    expect(r.rows.find((x) => x.provider === 'grok')!.credits.status).toBe('ok');
    const claude = r.rows.filter((x) => x.provider === 'claude');
    expect(claude).toHaveLength(1);
    expect(claude[0]!.credits).toEqual({ status: 'error', detail: 'Claude OAuth usage 429 Too Many Requests' });
    expect(r.accountCounts.claude).toBe(1);
  });
});

describe('claude 조회 캐시 — 성공 15분 · 실패 5분 · 토큰이 키 (nexus 30초 폴링 vs OAuth 429)', () => {
  const noOthers = {
    listCodexAccounts: () => [] as { name: string; storeKey: string }[],
    resolveGrokCredential: () => null,
    openRouterKey: () => undefined,
  };
  const snap: UsageSnapshot = {
    provider: 'claude',
    windows: [{ kind: 'session', windowMinutes: 300, limit: 100, used: 8, remainingPercent: 92, resetsAt: Date.parse('2026-10-11T07:00:00Z') }],
    fetchedAt: 1,
    source: 'oauth-api',
  };

  it('성공은 15분 안 재사용 · 15분 넘으면 다시 조회 · 토큰이 바뀌면 다시 조회', async () => {
    resetClaudeUsageCacheForTest();
    let calls = 0;
    let now = 1_000_000;
    const run = (token = 'tok') => collectUnifiedUsage({
      ...noOthers, now: () => now, resolveClaudeToken: () => token,
      fetchClaudeUncached: async () => { calls += 1; return snap; },
    });
    await run();
    now += 14 * 60_000;
    await run();
    expect(calls).toBe(1);
    await run('other-token');
    expect(calls).toBe(2);
    now += 16 * 60_000;
    const r = await run('other-token');
    expect(calls).toBe(3);
    expect(r.rows.find((x) => x.provider === 'claude')!.credits).toMatchObject({ status: 'ok', usedPercent: 8 });
    resetClaudeUsageCacheForTest();
  });

  it('실패(429)도 5분 재사용해 같은 error 행 · 5분 넘으면 다시 조회', async () => {
    resetClaudeUsageCacheForTest();
    let calls = 0;
    let now = 1_000_000;
    const run = () => collectUnifiedUsage({
      ...noOthers, now: () => now, resolveClaudeToken: () => 'tok',
      fetchClaudeUncached: async () => { calls += 1; throw new Error('Claude OAuth usage 429'); },
    });
    const a = await run();
    now += 4 * 60_000;
    const b = await run();
    expect(calls).toBe(1);
    expect(b.rows.find((x) => x.provider === 'claude')!.credits).toEqual(a.rows.find((x) => x.provider === 'claude')!.credits);
    now += 2 * 60_000;
    await run();
    expect(calls).toBe(2);
    resetClaudeUsageCacheForTest();
  });
});

describe('formatUsageCompact — 계정별 한 줄 TUI 문면', () => {
  it('주간·월간·일간을 번역하고 상대·기기 지역 시각으로 표기한다', async () => {
    const nowMs = Date.parse('2026-10-28T12:14:00Z');
    const report = await collectUnifiedUsage({
      zaiKey: () => undefined, // 셸·Pod 의 ZAI_API_KEY 에 기대지 않는다(밀폐)
      listCodexAccounts: () => [{ name: 'team', storeKey: 'team' }],
      loadCodexHome: () => '/tmp/team',
      fetchCodex: async () => codexSnap(25, 75, { resetsAt: nowMs + 3 * 3_600_000 }),
      fetchGrok: async () => ({ status: 'ok', usage: parseGrokBilling({
        creditUsagePercent: 42,
        currentPeriod: { type: 'USAGE_PERIOD_TYPE_MONTHLY', start: '2026-10-01T00:00:00Z', end: '2026-10-29T19:14:10.427Z' },
      })! }),
      resolveGrokCredential: () => GROK_CREDENTIAL,
    });
    const lines = formatUsageCompact(report, { width: 160, nowMs });
    expect(lines).toHaveLength(report.rows.length);
    expect(lines[0]).toContain('codex team · 남은 75% · 주간 3시간 뒤에 다시 참 · 크레딧 10');
    const local = new Date('2026-10-29T19:14:10.427Z');
    const day = ['일', '월', '화', '수', '목', '금', '토'][local.getDay()];
    expect(lines[1]).toContain(`grok default · 남은 58% · 월간 ${local.getMonth() + 1}/${local.getDate()} (${day}) ${String(local.getHours()).padStart(2, '0')}:${String(local.getMinutes()).padStart(2, '0')}에 다시 참`);
    expect(lines.join('\n')).not.toMatch(/USAGE_PERIOD_TYPE|T\d\d:\d\d:\d\d|Z/);
    expect(lines.every((line) => visibleWidth(line) <= 160)).toBe(true);
    const grokCredits = report.rows[1]!.credits;
    expect(grokCredits.status).toBe('ok');
    if (grokCredits.status !== 'ok') throw new Error('expected grok credit axis');
    const daily = { ...report, rows: [{ ...report.rows[1]!, credits: {
      ...grokCredits, periodType: 'USAGE_PERIOD_TYPE_DAILY',
    } }] };
    expect(formatUsageCompact(daily, { width: 160, nowMs })[0]).toContain('일간');
  });

  it('크레딧은 큰 수에 쉼표를 찍고 작은 수는 소수 한 자리까지 표기하며 0은 0으로 쓴다', async () => {
    const nowMs = Date.parse('2026-10-02T10:00:00Z');
    const report = await collectUnifiedUsage({
      zaiKey: () => undefined, // 셸·Pod 의 ZAI_API_KEY 에 기대지 않는다(밀폐)
      listCodexAccounts: () => [{ name: 'default', storeKey: 'openai-codex' }],
      loadCodexHome: () => '/tmp/default',
      fetchCodex: async () => ({
        ...codexSnap(89, 11, { resetsAt: nowMs + 3 * 3_600_000 }),
        credits: { balance: 67226.7008331667, hasCredits: true, unlimited: false },
      }),
      resolveGrokCredential: () => null,
    });
    const row = report.rows[0]!;
    if (row.credits.status !== 'ok') throw new Error('expected codex credit axis');
    const options = { width: 120, nowMs };
    const withBalance = (balance: number) => ({
      ...report, rows: [{ ...row, credits: { ...row.credits, balance } }],
    });
    const cliReport = { ...report, rows: [{ ...row, credits: { ...row.credits, periodType: 'prepaid-usd' } }] };
    expect(formatUnifiedUsage(cliReport)).toContain('89% ($67226.7008331667 left)');
    expect(formatUsageCompact(report, options)).toEqual([
      'codex default · 남은 11% · 주간 3시간 뒤에 다시 참 · 크레딧 67,227',
    ]);
    expect(formatUsageCompact(withBalance(22.3), options)).toEqual([
      'codex default · 남은 11% · 주간 3시간 뒤에 다시 참 · 크레딧 22.3',
    ]);
    expect(formatUsageCompact(withBalance(0), options)).toEqual([
      'codex default · 남은 11% · 주간 3시간 뒤에 다시 참 · 크레딧 0',
    ]);
  });

  it('긴 계정명만 생략하고 숫자를 보존하며 모르는 축은 잔량 모름으로 쓴다', async () => {
    const report = await collectUnifiedUsage({
      zaiKey: () => undefined, // 셸·Pod 의 ZAI_API_KEY 에 기대지 않는다(밀폐)
      listCodexAccounts: () => [{ name: '매우긴계정이름'.repeat(30), storeKey: 'team' }, { name: 'unknown', storeKey: 'unknown' }],
      loadCodexHome: (key) => key,
      fetchCodex: async ({ codexHome }) => {
        if (codexHome === 'unknown') throw new Error('secret-token-should-not-leak');
        return codexSnap(12.5, 87.5, { resetsAt: 0 });
      },
      resolveGrokCredential: () => null,
    });
    const lines = formatUsageCompact(report, { width: 80, nowMs: Date.parse('2026-10-28T12:14:00Z') });
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('… · 남은 87.5% · 주간 시각 모름 · 크레딧 10');
    expect(lines[1]).toContain('unknown · 남은 잔량 모름 · 시각 모름');
    expect(lines.join('\n')).not.toContain('secret-token-should-not-leak');
    expect(lines.join('\n')).not.toContain('잔량 모름에 다시 참');
    expect(lines.every((line) => visibleWidth(line) <= 80)).toBe(true);
    const expired = formatUsageCompact({ ...report, rows: [{ ...report.rows[0]!, subscription: {
      status: 'available' as const, remainingPercent: 87.5, windowKind: 'weekly' as const,
      resetsAt: Date.parse('2026-10-27T12:14:00Z'),
    } }] }, { width: 80, nowMs: Date.parse('2026-10-28T12:14:00Z') });
    expect(expired[0]).toContain('재조회 필요');
    expect(expired[0]).not.toContain('다시 참');
  });

  it('선불에 리셋을 지어내지 않고, 알 수 없는 기간과 제어문자 계정도 한 줄로 제한한다', async () => {
    const report = await collectUnifiedUsage({
      zaiKey: () => undefined, // 셸·Pod 의 ZAI_API_KEY 에 기대지 않는다(밀폐)
      listCodexAccounts: () => [{ name: 'team\nnext', storeKey: 'team' }],
      loadCodexHome: () => '/tmp/team',
      fetchCodex: async () => codexSnap(40, 60),
      resolveGrokCredential: () => null,
      openRouterKey: () => 'test-key',
      fetchOpenRouterImpl: (async () => new Response(JSON.stringify({ data: { total_credits: 60, total_usage: 1.36 } }))) as unknown as typeof fetch,
    });
    const prepaid = formatUsageCompact(report, { width: 160, nowMs: 1 })[1]!;
    expect(prepaid).toContain('openrouter default · 남은 97.7% · 크레딧 58.6');
    expect(prepaid).not.toContain('다시 참');
    const codex = report.rows[0]!;
    const unknownPeriod = { ...report, rows: [{ ...codex, subscription: { status: 'unavailable' as const, reason: 'query-does-not-supply' as const }, credits: {
      ...codex.credits, status: 'ok' as const, periodType: 'USAGE_PERIOD_TYPE_YEARLY', usedPercent: 40,
      periodStart: null, periodEnd: null, monthlyLimit: null, used: null, onDemandCap: null,
      onDemandUsed: null, prepaidBalance: null, balance: null, hasCredits: null, unlimited: null,
    } }] };
    const line = formatUsageCompact(unknownPeriod, { width: 160, nowMs: 1 })[0]!;
    expect(line).toContain('codex team next · 남은 60% · yearly 시각 모름');
    expect(line).not.toContain('\n');
  });

  it('좁은 폭은 실제 셀 폭으로 제한하고 숫자의 일부를 출력하지 않는다', async () => {
    const report = await collectUnifiedUsage({
      zaiKey: () => undefined, // 셸·Pod 의 ZAI_API_KEY 에 기대지 않는다(밀폐)
      listCodexAccounts: () => [{ name: '📦계정'.repeat(20), storeKey: 'team' }],
      loadCodexHome: () => '/tmp/team',
      fetchCodex: async () => codexSnap(12.5, 87.5),
      resolveGrokCredential: () => null,
    });
    for (const width of [1, 2, 5, 10, 18, 25, 40]) {
      const [line] = formatUsageCompact(report, { width, nowMs: 1 });
      expect(visibleWidth(line!)).toBeLessThanOrEqual(width);
      if (/\d/.test(line!)) expect(line).toContain('87.5%');
    }
    const [line] = formatUsageCompact(report, { width: 80, nowMs: 1 });
    expect(visibleWidth(line!)).toBeLessThanOrEqual(80);
    expect(line).toContain('87.5%');
    expect(line).toContain('…');
    expect(line).not.toMatch(/[\u200d\ufe0f](?=…)/u);
    const emojiReport = { ...report, rows: [{ ...report.rows[0]!, accountName: '👩‍💻'.repeat(20) }] };
    for (const width of [60, 61, 62, 63, 64, 65]) {
      const [emojiLine] = formatUsageCompact(emojiReport, { width, nowMs: 1 });
      expect(visibleWidth(emojiLine!)).toBeLessThanOrEqual(width);
      expect(emojiLine).not.toMatch(/👩(?!‍💻)|👩‍(?!💻)/u);
    }
  });
});

describe('grokUsageToSnapshot — 실제 주간 할당량 창과 크레딧은 별도 축이다', () => {
  it('weekly query values populate the quota window and prepaid credits stay separate', () => {
    const snap = grokUsageToSnapshot(GROK_OK, 1);
    expect(snap.provider).toBe('grok');
    expect(snap.windows).toEqual([{
      kind: 'weekly', windowMinutes: 10_080, limit: 100,
      used: 42, remainingPercent: 58, resetsAt: Date.parse('2026-08-14T13:07:00Z'),
    }]);
    expect(snap.credits?.balance).toBe(3);
  });
});

describe('formatUnifiedUsage ⊕ CLI 가 같은 문면을 낸다', () => {
  it('connected subscription rows show the next usable reset order without inventing prepaid resets', () => {
    const now = Date.now();
    const base = {
      provider: 'codex' as const, accountCount: 2, soleAccount: false,
      credits: { status: 'absent' as const }, resetCredits: { status: 'not-applicable' as const },
    };
    const report = { accountCounts: { codex: 2, grok: 0, openrouter: 1 }, rows: [
      { ...base, accountName: 'later', subscription: { status: 'available' as const, remainingPercent: 80, resetsAt: now + 120_000, windowKind: 'weekly' as const } },
      { ...base, accountName: 'soon\nspoof', subscription: { status: 'available' as const, remainingPercent: 30, resetsAt: now + 60_000, windowKind: 'weekly' as const } },
      { ...base, provider: 'openrouter' as const, accountName: 'default', subscription: { status: 'unavailable' as const, reason: 'not-a-subscription' as const } },
    ] };
    expect(formatUnifiedUsage(report)).toContain('리셋 순서: codex/soon spoof → codex/later');
    expect(formatUnifiedUsage(report)).not.toContain('soon\nspoof');
    expect(formatUnifiedUsage(report)).not.toContain('openrouter/default →');
  });

  it('빈 리포트의 기존 CLI 문면을 그대로 유지한다', () => {
    expect(formatUnifiedUsage({ rows: [], accountCounts: { codex: 0, grok: 0, openrouter: 0 } })).toBe([
      'usage — 계정마다 한 행 · 크레딧 축과 구독 축은 각각 칸',
      '  codex  accounts=0  (없음)',
      '  grok  accounts=0  (없음)',
      '  openrouter  accounts=0  (없음)',
      '  provider    account     accounts  credits.usedPercent  credits.window              window-resets-in       reset-credit-expiry                  subscription',
    ].join('\n'));
  });

  it('유효한 종료 시각과 창 길이에서 종류를 유지한 날짜 범위를 표시하고 구조화 기간을 보존한다', async () => {
    const report = await collectUnifiedUsage({
      listCodexAccounts: () => [{ name: 'default', storeKey: 'openai-codex' }],
      loadCodexHome: () => '/tmp/default',
      fetchCodex: async () => codexSnap(25, 75, {
        windowMinutes: 60,
        resetsAt: Date.parse('2026-08-15T00:30:00Z'),
      }),
      fetchGrok: async () => grokOk(),
      resolveGrokCredential: () => GROK_CREDENTIAL,
    });
    const codex = report.rows.find((row) => row.provider === 'codex')!;
    expect(codex.credits).toMatchObject({
      status: 'ok',
      usedPercent: 25,
      periodType: 'weekly',
      periodStart: '2026-08-14T23:30:00.000Z',
      periodEnd: '2026-08-15T00:30:00.000Z',
    });
    expect(formatUnifiedUsage(report)).toContain('weekly 2026-08-14~2026-08-15');
    expect(codex).toHaveProperty('provider', 'codex');
    expect(codex).toHaveProperty('accountName', 'default');
    expect(codex).toHaveProperty('accountCount', 1);
    expect(codex).toHaveProperty('credits.usedPercent', 25);
    expect(codex).toHaveProperty('subscription.status', 'available');
  });

  it.each([
    ['종료 시각 없음', { resetsAt: 0 }],
    ['창 길이 없음', { windowMinutes: 0 }],
    ['창 길이가 유효하지 않음', { windowMinutes: Number.NaN }],
    ['창 길이가 Date 범위를 벗어남', { windowMinutes: Number.MAX_VALUE }],
  ])('%s이면 날짜를 지어내지 않고 unknown을 표시한다', async (_caseName, window) => {
    const report = await collectUnifiedUsage({
      listCodexAccounts: () => [{ name: 'default', storeKey: 'openai-codex' }],
      loadCodexHome: () => '/tmp/default',
      fetchCodex: async () => codexSnap(25, 75, window),
      fetchGrok: async () => grokOk(),
      resolveGrokCredential: () => GROK_CREDENTIAL,
    });
    const codex = report.rows.find((row) => row.provider === 'codex')!;
    expect(codex.credits).toMatchObject({ status: 'ok', periodType: 'weekly', periodStart: null });
    const codexLine = formatUnifiedUsage(report).split('\n').find((line) => line.includes('codex') && line.includes('default'))!;
    expect(codexLine).toContain('weekly unknown');
    expect(codexLine).not.toContain('2026-08-');
  });

  it('명령은 같은 구조화 산출을 그대로 찍는다', async () => {
    const report = await collectUnifiedUsage({
      listCodexAccounts: () => [{ name: 'default', storeKey: 'openai-codex' }],
      loadCodexHome: () => '/tmp/default',
      fetchCodex: async () => codexSnap(25, 75, {
        windowMinutes: 60,
        resetsAt: Date.parse('2026-08-15T00:30:00Z'),
      }),
      fetchGrok: async () => grokOk(),
      resolveGrokCredential: () => GROK_CREDENTIAL,
    });
    const expected = formatUnifiedUsage(report);
    const lines: string[] = [];
    const program = new Command();
    registerUsageCommand(program, {
      collect: async () => report,
      creditPlan: () => null,
      out: { log: (s) => { lines.push(s); } },
    });
    await program.parseAsync(['usage'], { from: 'user' });
    expect(lines[0]).toBe(expected);
    expect(lines[1]).toContain('추천 보류');
    expect(expected).toContain('credits.usedPercent');
    expect(expected).toContain('weekly 2026-08-14~2026-08-15');
    expect(expected).toContain('subscription');
    expect(JSON.stringify(report)).not.toMatch(/sk-|Bearer |eyJ/);
    const slash = await executeUsageSlash({ name: 'remaining', args: [] }, {
      listCodexAccounts: () => [{ name: 'default', storeKey: 'openai-codex' }],
      loadCodexHome: () => '/tmp/default',
      fetchCodex: async () => codexSnap(25, 75, {
        windowMinutes: 60,
        resetsAt: Date.parse('2026-08-15T00:30:00Z'),
      }),
      fetchGrok: async () => grokOk(),
      resolveGrokCredential: () => GROK_CREDENTIAL,
    });
    expect(slash?.logLines).toEqual([
      ...formatUsageCompact(report, { width: 120, nowMs: Date.now() }),
      '자세히: elanous usage',
    ]);
  });
});

describe('collectGrokRows — 계정 수는 자격에서 파생한다', () => {
  it('자격이 있으면 grok 행이 하나고 accountCount 는 1 이다', async () => {
    const report = await collectUnifiedUsage({
      listCodexAccounts: () => [],
      fetchGrok: async () => grokOk(),
      resolveGrokCredential: () => GROK_CREDENTIAL,
    });
    const grok = report.rows.filter((r) => r.provider === 'grok');
    expect(grok).toHaveLength(1);
    expect(grok[0]!.accountCount).toBe(1);
    expect(grok[0]!.soleAccount).toBe(true);
    expect(report.accountCounts.grok).toBe(1);
    expect(grok[0]!.credits.status).toBe('ok');
    expect(grok[0]!.subscription).toEqual({
      status: 'available', remainingPercent: 58,
      resetsAt: Date.parse('2026-08-14T13:07:00Z'), windowKind: 'weekly',
    });
  });

  it('자격이 없으면 grok 행이 없고 accountCounts.grok 은 0 이다', async () => {
    const report = await collectUnifiedUsage({
      listCodexAccounts: () => [],
      fetchGrok: async () => { throw new Error('fetch should not run when credential is null'); },
      resolveGrokCredential: () => null,
    });
    expect(report.rows.filter((r) => r.provider === 'grok')).toEqual([]);
    expect(report.accountCounts.grok).toBe(0);
    expect(formatUnifiedUsage(report)).toContain('grok  accounts=0  (없음)');
  });

  it('자격 조회가 던지면 던지지 않고 종전 행(accountCount 1)으로 접는다', async () => {
    const report = await collectUnifiedUsage({
      listCodexAccounts: () => [],
      fetchGrok: async () => grokOk(),
      resolveGrokCredential: () => { throw new Error('credential store down'); },
    });
    const grok = report.rows.filter((r) => r.provider === 'grok');
    expect(grok).toHaveLength(1);
    expect(grok[0]!.accountCount).toBe(1);
    expect(report.accountCounts.grok).toBe(1);
    expect(grok[0]!.credits.status).toBe('ok');
  });
});

describe('openrouter 선불 크레딧 행 (2026-09-23)', () => {
  const noCodexGrok = {
    listCodexAccounts: () => [],
    fetchGrok: async () => ({ status: 'no-subscription' }) as never,
    resolveGrokCredential: () => null,
  };
  const res = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

  it('supervisor scene exercises the ordinary key and refusal edges', async () => {
    const events: string[] = [];
    const ctx = { seed: 1, recorder: { event: (kind: string) => events.push(kind) } } as unknown as SimWorldScenarioContext;
    expect(await openRouterUsageScene[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toEqual(['sup:openrouter-usage-ordinary-key']);
  });

  it('키가 없으면 행을 안 만든다 — 「없음」은 «0달러»가 아니다', async () => {
    const r = await collectUnifiedUsage({ ...noCodexGrok, openRouterKey: () => undefined, fetchOpenRouterImpl: res(200, {}) });
    expect(r.accountCounts.openrouter).toBe(0);
    expect(r.rows.some((x) => x.provider === 'openrouter')).toBe(false);
  });

  it('실물 응답 모양을 크레딧 칸으로 옮기고 남은 달러를 보인다', async () => {
    const r = await collectUnifiedUsage({ ...noCodexGrok, openRouterKey: () => 'k', fetchOpenRouterImpl: res(200, { data: { total_credits: 60, total_usage: 1.359801883 } }) });
    const row = r.rows.find((x) => x.provider === 'openrouter')!;
    expect(row.credits).toMatchObject({ status: 'ok', usedPercent: 2.3, balance: 58.64, periodType: 'prepaid-usd', hasCredits: true });
    expect(formatUnifiedUsage(r)).toContain('2.3% ($58.64 left)');
  });

  it('401 은 unauthorized · 봉투가 틀리면 error(upstream-shape) — 「0」으로 접지 않는다', async () => {
    const a = await collectUnifiedUsage({ ...noCodexGrok, openRouterKey: () => 'k', fetchOpenRouterImpl: res(401, {}) });
    expect(a.rows.find((x) => x.provider === 'openrouter')!.credits).toEqual({ status: 'unauthorized' });
    const b = await collectUnifiedUsage({ ...noCodexGrok, openRouterKey: () => 'k', fetchOpenRouterImpl: res(200, { credits: 1 }) });
    expect(b.rows.find((x) => x.provider === 'openrouter')!.credits).toEqual({ status: 'error', detail: 'upstream-shape' });
  });

  it('403 on credits uses key-scoped spend without inventing an account balance', async () => {
    const calls: string[] = [];
    const report = await collectUnifiedUsage({
      ...noCodexGrok, zaiKey: () => undefined, resolveClaudeToken: () => null, readAcpUsage: async () => null,
      openRouterKey: () => 'test-key',
      fetchOpenRouterImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push(String(input));
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer test-key');
        return String(input).endsWith('/credits')
          ? new Response('{}', { status: 403 })
          : Response.json({ data: { usage: 12.34567, usage_daily: 0.12345, limit: 20, limit_remaining: 7.25 } });
      }) as typeof fetch,
    });
    expect(calls).toEqual(['https://openrouter.ai/api/v1/credits', 'https://openrouter.ai/api/v1/key']);
    const row = report.rows.find((r) => r.provider === 'openrouter')!;
    expect(row.credits).toMatchObject({ status: 'ok', used: null, usedPercent: null, spentTodayUsd: 0.123,
      balance: null, prepaidBalance: null, hasCredits: null, unlimited: null, monthlyLimit: null });
    const line = formatUnifiedUsage(report).split('\n').find((l) => l.includes('openrouter') && l.includes('default'))!;
    expect(line).toContain('이 키 오늘 사용 $0.123');
    expect(line).toContain('이 키 총 사용 $12.346');
    expect(line).toContain('키 한도 $20');
    expect(line).toContain('키 한도 남은 금액 $7.25');
    expect(line).toContain('계정 잔액은 이 키로 조회 불가');
    const snapshot = llmUsageSnapshotFromReport(report, 1).accounts.find((a) => a.provider === 'openrouter')!;
    expect(snapshot.spentTodayUsd).toBe(0.123);
    expect(snapshot.leftUsd).toBeUndefined();
    const lines: string[] = [];
    const program = new Command();
    registerUsageCommand(program, { collect: async () => report, creditPlan: () => null, authoringPay: () => null, out: { log: (s) => lines.push(s) } });
    await program.parseAsync(['usage'], { from: 'user' });
    expect(lines.join('\n')).toContain(line);
  });

  it('a null key limit is not an unlimited or zero account balance', async () => {
    const report = await collectUnifiedUsage({
      ...noCodexGrok, zaiKey: () => undefined, resolveClaudeToken: () => null, readAcpUsage: async () => null,
      openRouterKey: () => 'test-key',
      fetchOpenRouterImpl: (async (input: RequestInfo | URL) => String(input).endsWith('/credits')
        ? new Response('{}', { status: 403 })
        : Response.json({ data: { usage: 0, usage_daily: 0, limit: null, limit_remaining: null } })) as typeof fetch,
    });
    const row = report.rows.find((r) => r.provider === 'openrouter')!;
    expect(row.credits).toMatchObject({ status: 'ok', spentTodayUsd: 0, balance: null, unlimited: null });
    expect(row.note).toContain('이 키 오늘 사용 $0');
    expect(row.note).toContain('이 키 총 사용 $0');
    expect(row.note).toContain('계정 잔액은 이 키로 조회 불가');
    expect(row.note).not.toContain('키 한도');
  });

  it.each([401, 403])('credits 403 followed by key %s remains unauthorized', async (keyStatus) => {
    const calls: string[] = [];
    const report = await collectUnifiedUsage({
      ...noCodexGrok, zaiKey: () => undefined, resolveClaudeToken: () => null, readAcpUsage: async () => null,
      openRouterKey: () => 'test-key',
      fetchOpenRouterImpl: (async (input: RequestInfo | URL) => {
        calls.push(String(input));
        return new Response('{}', { status: calls.length === 1 ? 403 : keyStatus });
      }) as typeof fetch,
    });
    expect(calls).toHaveLength(2);
    expect(report.rows.find((r) => r.provider === 'openrouter')!.credits).toEqual({ status: 'unauthorized' });
  });

  it('credits 401 never calls key; a key server error or malformed response is not unauthorized', async () => {
    for (const [creditsStatus, keyStatus, keyData, expected] of [
      [401, 200, {}, { status: 'unauthorized' }],
      [403, 500, {}, { status: 'error', detail: 'http-500' }],
      [403, 200, { data: { usage: 'bad', usage_daily: null } }, { status: 'error', detail: 'upstream-shape' }],
    ] as const) {
      const calls: string[] = [];
      const report = await collectUnifiedUsage({
        ...noCodexGrok, zaiKey: () => undefined, resolveClaudeToken: () => null, readAcpUsage: async () => null,
        openRouterKey: () => 'test-key',
        fetchOpenRouterImpl: (async (input: RequestInfo | URL) => {
          calls.push(String(input));
          return new Response(JSON.stringify(calls.length === 1 ? {} : keyData), { status: calls.length === 1 ? creditsStatus : keyStatus });
        }) as typeof fetch,
      });
      expect(calls).toHaveLength(creditsStatus === 401 ? 1 : 2);
      expect(report.rows.find((r) => r.provider === 'openrouter')!.credits).toEqual(expected);
    }
  });

  it('CREDIT-READOUT: OpenRouter 숫자 키 한도 남은 금액을 기존 credits 행 note에 추가한다', async () => {
    const calls: string[] = [];
    const report = await collectUnifiedUsage({
      ...noCodexGrok,
      openRouterKey: () => 'k',
      fetchOpenRouterImpl: (async (input: RequestInfo | URL) => {
        const url = String(input);
        calls.push(url);
        if (url.endsWith('/api/v1/credits')) {
          return new Response(JSON.stringify({ data: { total_credits: 60, total_usage: 1.36 } }));
        }
        return new Response(JSON.stringify({ data: { limit: 20, limit_remaining: 7.25 } }));
      }) as typeof fetch,
    });
    const row = report.rows.find((x) => x.provider === 'openrouter')!;
    expect(calls).toEqual([
      'https://openrouter.ai/api/v1/credits',
      'https://openrouter.ai/api/v1/key',
    ]);
    expect(row.credits).toMatchObject({ status: 'ok', usedPercent: 2.3, balance: 58.64 });
    expect(row.note).toContain('키 한도 남은 금액 $7.25');
  });

  it.each([
    ['404', async () => new Response('{}', { status: 404 })],
    ['throw', async () => { throw new Error('/key unavailable'); }],
  ])('CREDIT-READOUT: /key %s 실패는 격리하고 기존 /credits 잔액을 보존한다', async (_kind, keyResponse) => {
    const report = await collectUnifiedUsage({
      ...noCodexGrok,
      openRouterKey: () => 'k',
      fetchOpenRouterImpl: (async (input: RequestInfo | URL) => String(input).endsWith('/api/v1/credits')
        ? new Response(JSON.stringify({ data: { total_credits: 60, total_usage: 1.36 } }))
        : keyResponse()) as typeof fetch,
    });
    const row = report.rows.find((x) => x.provider === 'openrouter')!;
    expect(row.credits).toMatchObject({ status: 'ok', balance: 58.64, prepaidBalance: 60 });
    expect(row.note).toBeUndefined();
    expect(report.accountCounts.openrouter).toBe(1);
  });

  it.each([
    ['null limit', { limit: null, limit_remaining: 7.25 }],
    ['unlimited', { limit: null, limit_remaining: null }],
  ])('CREDIT-READOUT: /key %s leaves the credits row unchanged', async (_kind, keyData) => {
    const report = await collectUnifiedUsage({
      ...noCodexGrok,
      openRouterKey: () => 'k',
      fetchOpenRouterImpl: (async (input: RequestInfo | URL) => String(input).endsWith('/api/v1/credits')
        ? new Response(JSON.stringify({ data: { total_credits: 60, total_usage: 1.36 } }))
        : new Response(JSON.stringify({ data: keyData }))) as typeof fetch,
    });
    const row = report.rows.find((x) => x.provider === 'openrouter')!;
    expect(row.credits).toMatchObject({ status: 'ok', usedPercent: 2.3, balance: 58.64, prepaidBalance: 60 });
    expect(row.note).toBeUndefined();
  });

  it.each([
    ['limit Infinity', { limit: Number.POSITIVE_INFINITY, limit_remaining: 7.25 }],
    ['limit_remaining NaN', { limit: 20, limit_remaining: Number.NaN }],
  ])('CREDIT-READOUT: /key 비유한 %s 는 유한수 판정에 걸려 note 를 안 만든다', async (_kind, keyData) => {
    const report = await collectUnifiedUsage({
      ...noCodexGrok,
      openRouterKey: () => 'k',
      fetchOpenRouterImpl: (async (input: RequestInfo | URL) => String(input).endsWith('/api/v1/credits')
        ? new Response(JSON.stringify({ data: { total_credits: 60, total_usage: 1.36 } }))
        : new Response(JSON.stringify({ data: keyData }))) as typeof fetch,
    });
    const row = report.rows.find((x) => x.provider === 'openrouter')!;
    expect(row.credits).toMatchObject({ status: 'ok', usedPercent: 2.3, balance: 58.64, prepaidBalance: 60 });
    expect(row.note).toBeUndefined();
  });

  // CREDIT-READOUT 관측(logs 관측 무대) — note 가 «안» 붙은 이유를 usage/openrouter-key-unavailable 로 남긴다.
  // 행·잔액·문면은 그대로고(보존 계약), 관측은 «/key 를 불렀는데 왜 한도가 없나» 를 가르는 판단 근거다.
  const collectWithKeyReadoutSink = async (keyOutcome: () => Response | Promise<Response>) => {
    const seen: unknown[] = [];
    const off = debug.registerSink({
      name: 'credit-readout-key-unavailable',
      emit: (record) => {
        if (record.category === 'usage' && record.event === 'openrouter-key-unavailable') seen.push(record.data);
      },
    });
    try {
      const report = await collectUnifiedUsage({
        ...noCodexGrok,
        openRouterKey: () => 'k',
        fetchOpenRouterImpl: (async (input: RequestInfo | URL) => String(input).endsWith('/api/v1/credits')
          ? new Response(JSON.stringify({ data: { total_credits: 60, total_usage: 1.36 } }))
          : keyOutcome()) as unknown as typeof fetch,
      });
      return { report, seen };
    } finally { off(); }
  };

  it('CREDIT-READOUT 관측: /key 404 → reason=http-error detail=http-404 · credits 행은 그대로', async () => {
    const { report, seen } = await collectWithKeyReadoutSink(() => new Response('{}', { status: 404 }));
    expect(seen).toEqual([expect.objectContaining({ reason: 'http-error', detail: 'http-404' })]);
    const row = report.rows.find((x) => x.provider === 'openrouter')!;
    expect(row.credits).toMatchObject({ status: 'ok', usedPercent: 2.3, balance: 58.64, prepaidBalance: 60 });
    expect(row.note).toBeUndefined();
  });

  it('CREDIT-READOUT 관측: /key throw → reason=throw detail=메시지 · credits 행은 그대로', async () => {
    const { report, seen } = await collectWithKeyReadoutSink(() => { throw new Error('/key unavailable'); });
    expect(seen).toEqual([expect.objectContaining({ reason: 'throw', detail: '/key unavailable' })]);
    const row = report.rows.find((x) => x.provider === 'openrouter')!;
    expect(row.credits).toMatchObject({ status: 'ok', usedPercent: 2.3, balance: 58.64, prepaidBalance: 60 });
    expect(row.note).toBeUndefined();
  });

  it('CREDIT-READOUT 관측: /key limit null → reason=limit-not-finite · 원 값이 detail 에 남는다', async () => {
    const { report, seen } = await collectWithKeyReadoutSink(
      () => new Response(JSON.stringify({ data: { limit: null, limit_remaining: 7.25 } })));
    expect(seen).toEqual([expect.objectContaining({ reason: 'limit-not-finite', detail: 'limit=null limit_remaining=7.25' })]);
    const row = report.rows.find((x) => x.provider === 'openrouter')!;
    expect(row.credits).toMatchObject({ status: 'ok', usedPercent: 2.3, balance: 58.64, prepaidBalance: 60 });
    expect(row.note).toBeUndefined();
  });

  it('CREDIT-READOUT 관측: /key 응답에 limit 필드 자체가 없으면 detail=absent 로 남는다', async () => {
    const { seen } = await collectWithKeyReadoutSink(() => new Response(JSON.stringify({ data: {} })));
    expect(seen).toEqual([expect.objectContaining({ reason: 'limit-not-finite', detail: 'limit=absent limit_remaining=absent' })]);
  });

  it('CREDIT-READOUT 관측: 유한 limit·limit_remaining 이면 note 가 붙고 unavailable 관측은 0건', async () => {
    const { report, seen } = await collectWithKeyReadoutSink(
      () => new Response(JSON.stringify({ data: { limit: 20, limit_remaining: 7.25 } })));
    expect(seen).toEqual([]);
    const row = report.rows.find((x) => x.provider === 'openrouter')!;
    expect(row.note).toContain('키 한도 남은 금액 $7.25');
  });
});

// CREDIT-READOUT 생산 배선 무대(fake-fetch · MS-05) — `elanous usage` CLI 진입점
// (registerUsageCommand → 기본 collect = collectUnifiedUsage → collectOpenRouterRows)을
// 그대로 지나며, OpenRouter /credits→/key 호출만 fake-fetch 로 갈아끼운다(실물 네트워크 無).
describe('CREDIT-READOUT 생산 배선 — usage CLI 진입점 ⊕ fake-fetch 무대', () => {
  const openRouterStage = (keyOutcome: () => Response | Promise<Response>) => {
    const calls: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.endsWith('/api/v1/credits')) {
        return new Response(JSON.stringify({ data: { total_credits: 60, total_usage: 1.36 } }));
      }
      return keyOutcome();
    }) as typeof fetch;
    const lines: string[] = [];
    const program = new Command();
    registerUsageCommand(program, {
      // 생산 기본 collect 를 그대로 탄다 — 무대는 키·fetch seam 만 갈아끼운다.
      collect: (deps = {}) => collectUnifiedUsage({
        ...deps,
        listCodexAccounts: () => [],
        resolveGrokCredential: () => null,
        zaiKey: () => undefined,
        openRouterKey: () => 'k',
        fetchOpenRouterImpl: fetchImpl,
      }),
      creditPlan: () => null,
      out: { log: (s) => { lines.push(s); } },
    });
    return { calls, lines, program };
  };

  it('/credits 성공 뒤 /key 의 유한 limit·limit_remaining 이 note 로 사람 문면에 나온다 — 호출 순서 credits→key', async () => {
    const { calls, lines, program } = openRouterStage(
      () => new Response(JSON.stringify({ data: { limit: 20, limit_remaining: 7.25 } })));
    await program.parseAsync(['usage'], { from: 'user' });
    expect(calls).toEqual([
      'https://openrouter.ai/api/v1/credits',
      'https://openrouter.ai/api/v1/key',
    ]);
    const openrouterLine = lines.find((l) => l.includes('openrouter') && l.includes('default'))!;
    expect(openrouterLine).toContain('2.3% ($58.64 left)');
    expect(openrouterLine).toContain('— 키 한도 남은 금액 $7.25');
  });

  it('/key 404 는 무대에서도 격리된다 — 잔액 문면은 그대로 · note 는 없다', async () => {
    const { calls, lines, program } = openRouterStage(() => new Response('{}', { status: 404 }));
    await program.parseAsync(['usage'], { from: 'user' });
    expect(calls).toEqual([
      'https://openrouter.ai/api/v1/credits',
      'https://openrouter.ai/api/v1/key',
    ]);
    const openrouterLine = lines.find((l) => l.includes('openrouter') && l.includes('default'))!;
    expect(openrouterLine).toContain('2.3% ($58.64 left)');
    expect(openrouterLine).not.toContain('키 한도');
  });

  const runUsageWithKeyReadoutSink = async (keyOutcome: () => Response | Promise<Response>) => {
    const { calls, lines, program } = openRouterStage(keyOutcome);
    const seen: unknown[] = [];
    const off = debug.registerSink({
      name: 'credit-readout-cli-key-unavailable',
      emit: (record) => {
        if (record.category === 'usage' && record.event === 'openrouter-key-unavailable') seen.push(record.data);
      },
    });
    try {
      await program.parseAsync(['usage'], { from: 'user' });
    } finally { off(); }
    return { calls, lines, seen };
  };

  it('/key 404 무대에서도 관측이 찍힌다 — usage CLI(생산 진입점) 경로를 그대로 지나고 행 문면은 그대로', async () => {
    const { calls, lines, seen } = await runUsageWithKeyReadoutSink(() => new Response('{}', { status: 404 }));
    expect(calls).toEqual([
      'https://openrouter.ai/api/v1/credits',
      'https://openrouter.ai/api/v1/key',
    ]);
    expect(seen).toEqual([expect.objectContaining({ reason: 'http-error', detail: 'http-404' })]);
    const openrouterLine = lines.find((l) => l.includes('openrouter') && l.includes('default'))!;
    expect(openrouterLine).toContain('2.3% ($58.64 left)');
    expect(openrouterLine).not.toContain('키 한도');
  });

  it('/key limit null 무대에서는 reason=limit-not-finite 관측만 찍히고 note 문면은 없다', async () => {
    const { lines, seen } = await runUsageWithKeyReadoutSink(
      () => new Response(JSON.stringify({ data: { limit: null, limit_remaining: null } })));
    expect(seen).toEqual([expect.objectContaining({ reason: 'limit-not-finite', detail: 'limit=null limit_remaining=null' })]);
    const openrouterLine = lines.find((l) => l.includes('openrouter') && l.includes('default'))!;
    expect(openrouterLine).toContain('2.3% ($58.64 left)');
    expect(openrouterLine).not.toContain('키 한도');
  });

  it('/key 유한 한도 무대에서는 unavailable 관측이 0건 — note 문면만 나온다', async () => {
    const { lines, seen } = await runUsageWithKeyReadoutSink(
      () => new Response(JSON.stringify({ data: { limit: 20, limit_remaining: 7.25 } })));
    expect(seen).toEqual([]);
    const openrouterLine = lines.find((l) => l.includes('openrouter') && l.includes('default'))!;
    expect(openrouterLine).toContain('— 키 한도 남은 금액 $7.25');
  });
});

// CREDIT-READOUT 첫 조각 — 한 공급자의 예외가 usage «전체» 를 죽이지 않는다(Promise.allSettled ⊕ 그 공급자만 error 한 행).
describe('collectUnifiedUsage — 공급자별 실패 격리 (CREDIT-READOUT)', () => {
  const healthyCodexGrok = {
    listCodexAccounts: () => [{ name: 'default', storeKey: 'openai-codex' }],
    loadCodexHome: () => '/tmp/codex-default',
    fetchCodex: async () => codexSnap(50, 50),
    fetchGrok: async () => grokOk(),
    resolveGrokCredential: () => GROK_CREDENTIAL,
  };

  it('openRouterKey seam 이 throw 해도 codex·grok 행은 그대로 · openrouter 는 credits.status error 한 행 · usage/provider-failed 관측', async () => {
    const failed: unknown[] = [];
    const off = debug.registerSink({ name: 'credit-readout-provider-failed', emit: (record) => { if (record.category === 'usage' && record.event === 'provider-failed') failed.push(record.data); } });
    let report: Awaited<ReturnType<typeof collectUnifiedUsage>>;
    try {
      report = await collectUnifiedUsage({
        ...healthyCodexGrok,
        openRouterKey: () => { throw new Error('keychain locked'); },
      });
    } finally { off(); }
    expect(report.rows.filter((r) => r.provider === 'codex')).toHaveLength(1);
    expect(report.rows.find((r) => r.provider === 'grok')!.credits.status).toBe('ok');
    const openrouter = report.rows.filter((r) => r.provider === 'openrouter');
    expect(openrouter).toHaveLength(1);
    expect(openrouter[0]!.credits).toEqual({ status: 'error', detail: 'keychain locked' });
    expect(failed).toContainEqual(expect.objectContaining({ provider: 'openrouter', detail: 'keychain locked' }));
  });

  it('실패 행도 계정 수로 센다 — accountCounts.openrouter 는 1', async () => {
    const report = await collectUnifiedUsage({
      ...healthyCodexGrok,
      openRouterKey: () => { throw new Error('keychain locked'); },
    });
    expect(report.accountCounts.openrouter).toBe(1);
  });

  it('zaiKey seam 이 throw 해도 나머지 셋(codex · grok · openrouter) 행이 산다', async () => {
    const report = await collectUnifiedUsage({
      ...healthyCodexGrok,
      openRouterKey: () => 'k',
      fetchOpenRouterImpl: (async () => new Response(JSON.stringify({ data: { total_credits: 10, total_usage: 1 } }), { status: 200 })) as unknown as typeof fetch,
      zaiKey: () => { throw new Error('zai key read failed'); },
    });
    expect(report.rows.filter((r) => r.provider === 'codex')).toHaveLength(1);
    expect(report.rows.filter((r) => r.provider === 'grok')).toHaveLength(1);
    expect(report.rows.find((r) => r.provider === 'openrouter')!.credits.status).toBe('ok');
    const zai = report.rows.filter((r) => r.provider === 'zai');
    expect(zai).toHaveLength(1);
    expect(zai[0]!.credits.status).toBe('error');
  });
});

describe('GUARDIAN-STATE-STALE-CREDITS — per-home signal age column', () => {
  it('names every home of the account with its used % and age · a stale / reset-passed signal is marked unknown', () => {
    expect(formatCodexHomeSignals([
      { home: '~/.codex-new', usedPercent: 0, ageMin: 1, state: 'fresh' },
      { home: '~/.codex-team-owner', usedPercent: 100, ageMin: 1879, state: 'stale' },
      { home: '~/.codex-third-owner', usedPercent: 42, ageMin: 14749, state: 'reset-passed' },
    ])).toBe('  · 신호 ~/.codex-new 0% 1분 · ~/.codex-team-owner 100% 31h 낡음(=모름) · ~/.codex-third-owner 42% 246h 리셋 지남(=모름)');
  });
  it('no signals → nothing (the row stays byte-identical)', () => {
    expect(formatCodexHomeSignals(undefined)).toBe('');
    expect(formatCodexHomeSignals([])).toBe('');
  });
});

describe('CODEX-CREDIT-BURN — the hourly credit table in `elanous usage`', () => {
  const run = async (rows: Array<{ hour: string; account: string; credits: number; sources: string[]; attribution: string }>) => {
    const report = await collectUnifiedUsage({
      listCodexAccounts: () => [{ name: 'default', storeKey: 'openai-codex' }],
      loadCodexHome: () => '/tmp/default',
      fetchCodex: async () => codexSnap(25, 75, { windowMinutes: 60, resetsAt: Date.parse('2026-08-15T00:30:00Z') }),
      fetchGrok: async () => grokOk(),
      resolveGrokCredential: () => GROK_CREDENTIAL,
    });
    const lines: string[] = [];
    const program = new Command();
    registerUsageCommand(program, { collect: async () => report, creditPlan: () => null, hourlyCredits: () => rows, out: { log: (s) => { lines.push(s); } } });
    await program.parseAsync(['usage'], { from: 'user' });
    return lines.join('\n');
  };
  it('spent credits print one row per sampled hour and account with the observed sources', async () => {
    const out = await run([{ hour: '2026-12-22T03:00Z', account: 'openai-codex:default', credits: 120, sources: ['pad:host-a'], attribution: 'Account balance delta; source allocation unknown' }]);
    expect(out).toContain('Codex credit spend (UTC sample hour; source allocation unknown)');
    expect(out).toContain('2026-12-22T03:00Z | openai-codex:default | 120 | pad:host-a');
  });
  it('no spend → no table (the output stays as before)', async () => {
    expect(await run([])).not.toContain('Codex credit spend');
  });
});

describe('an agy row means its week', () => {
  const week = { pool: 'Gemini Models', window: 'week' as const, resetAt: '2026-12-27T03:46:51.000Z' };
  const five = { pool: 'Gemini Models', window: 'five_hour' as const, resetAt: '2026-12-22T12:40:37.000Z' };
  const nowMs = Date.parse('2026-12-22T07:45:00Z');
  const row = async (weekLeft: number, fiveLeft: number) => {
    const report = await collectUnifiedUsage({ listCodexAccounts: () => [], resolveGrokCredential: () => null, openRouterKey: () => undefined, zaiKey: () => undefined, resolveClaudeToken: () => null, now: () => nowMs,
      readAcpUsage: async backend => backend === 'agy' ? { pools: [{ ...week, remainingPct: weekLeft }, { ...five, remainingPct: fiveLeft }] } : null });
    return llmUsageSnapshotFromReport(report, nowMs).accounts.find(a => a.provider === 'agy');
  };
  it('12% of the week used is 12%, not the 0% of a fresh session (12-22)', async () => {
    expect(await row(88, 100)).toMatchObject({ usedPercent: 12, resetsAt: Date.parse(week.resetAt), status: 'ok' });
  });
  it('a used-up session closes the row until the session resets, not until the week does', async () => {
    expect(await row(88, 0)).toMatchObject({ usedPercent: 100, resetsAt: Date.parse(five.resetAt) });
  });
});
