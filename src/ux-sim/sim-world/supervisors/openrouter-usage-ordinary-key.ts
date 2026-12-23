// The real usage collector with a simulated OpenRouter transport; no credentials or network.
import { collectUnifiedUsage, formatUnifiedUsage } from '../../../budget/unified-usage.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function runScene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const collect = async (creditsStatus: number, keyStatus: number) => {
    const calls: string[] = [];
    const report = await collectUnifiedUsage({
      listCodexAccounts: () => [], resolveGrokCredential: () => null,
      resolveClaudeToken: () => null, readAcpUsage: async () => null, zaiKey: () => undefined,
      openRouterKey: () => 'simulated-key',
      fetchOpenRouterImpl: (async (input: RequestInfo | URL) => {
        const path = new URL(String(input)).pathname;
        calls.push(path);
        if (path === '/api/v1/credits') return new Response('{}', { status: creditsStatus });
        if (path === '/api/v1/key') return new Response(JSON.stringify({ data: {
          usage: 12.5, usage_daily: 0.25, limit: 20, limit_remaining: 7.5,
        } }), { status: keyStatus });
        throw new Error(`unexpected request: ${path}`);
      }) as typeof fetch,
    });
    return { calls, row: report.rows.find((r) => r.provider === 'openrouter')!, text: formatUnifiedUsage(report) };
  };
  const ordinary = await collect(403, 200);
  const unauthorized = await collect(401, 200);
  const refused = await collect(403, 403);
  const c = ordinary.row.credits;
  const observed = {
    ordinaryCalls: ordinary.calls,
    status: c.status,
    daily: c.status === 'ok' ? c.spentTodayUsd : null,
    balance: c.status === 'ok' ? c.balance : 'invalid',
    unlimited: c.status === 'ok' ? c.unlimited : 'invalid',
    todayShown: ordinary.text.includes('이 키 오늘 사용 $0.25'),
    totalShown: ordinary.text.includes('이 키 총 사용 $12.5'),
    limitShown: ordinary.text.includes('키 한도 $20'),
    balanceUnknown: ordinary.text.includes('계정 잔액은 이 키로 조회 불가'),
    unauthorizedCalls: unauthorized.calls,
    unauthorizedStatus: unauthorized.row.credits.status,
    refusedCalls: refused.calls,
    refusedStatus: refused.row.credits.status,
  };
  const expected = {
    ordinaryCalls: ['/api/v1/credits', '/api/v1/key'], status: 'ok', daily: 0.25, balance: null, unlimited: null,
    todayShown: true, totalShown: true, limitShown: true, balanceUnknown: true,
    unauthorizedCalls: ['/api/v1/credits'], unauthorizedStatus: 'unauthorized',
    refusedCalls: ['/api/v1/credits', '/api/v1/key'], refusedStatus: 'unauthorized',
  };
  ctx.recorder.event('sup:openrouter-usage-ordinary-key', observed);
  return JSON.stringify(observed) === JSON.stringify(expected)
    ? { ok: true } : { ok: false, reason: 'openrouter-usage-ordinary-key', diff: JSON.stringify({ observed, expected }) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OPENROUTER-USAGE-ORDINARY-KEY',
  title: 'Ordinary OpenRouter key exposes its spend without claiming an account balance',
  run: runScene,
}];
