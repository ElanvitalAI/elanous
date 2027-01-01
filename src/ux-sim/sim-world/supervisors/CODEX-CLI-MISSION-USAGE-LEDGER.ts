import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { runCodexExec } from '../../../agent-mission/codex-exec.js';
import { collectCodexCliSessionUsage, readCodexCliUsageLedger } from '../../../budget/codex-cli-session-usage.js';
import { readUsageDaily } from '../../../budget/usage-daily-store.js';
import { LogStore } from '../../../mss/logging/log-store.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const jwt = (p: Record<string, unknown>) => `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(JSON.stringify(p)).toString('base64url')}.sig`;
const writeAuth = (home: string, id: string, email: string) => {
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: jwt({ exp: 1_900_000_000 }), refresh_token: `refresh-${id}`, id_token: jwt({ email, 'https://api.openai.com/auth': { chatgpt_account_id: id } }), account_id: id } }));
};
const writeRollout = (home: string, sid: string, lines: unknown[]) => {
  const dir = join(home, 'sessions', '2026', '12', '22');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `rollout-2026-12-22T05-00-00-${sid}.jsonl`), `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`);
};
const tokenEv = (ts: string, input: number, cached: number, output: number, reasoning: number, total: number, usedPct: number, balance: number) => ({
  timestamp: ts, type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output, reasoning_output_tokens: reasoning, total_tokens: total } }, rate_limits: { primary: { used_percent: usedPct }, credits: { has_credits: true, unlimited: false, balance } } },
});
const fakeSpawn = (onRun: () => void): NonNullable<Parameters<typeof runCodexExec>[0]['spawn']> => () => {
  const child = new EventEmitter() as unknown as ChildProcessWithoutNullStreams;
  Object.assign(child, { pid: 42424, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: () => true });
  const stdout = child.stdout as PassThrough;
  queueMicrotask(() => {
    onRun();
    stdout.write(`${JSON.stringify({ type: 'thread.started', thread_id: 'sess-sub-1' })}\n${JSON.stringify({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: 'done' } })}\n${JSON.stringify({ type: 'turn.completed' })}\n`);
    stdout.end();
    child.emit('close', 0);
  });
  return child;
};

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const fail = (reason: string, data: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(data) });
  const stateDir = join(ctx.universeRoot, 'state');
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(join(stateDir, 'auth.json'), JSON.stringify({ version: 1, providers: { 'openai-codex': { accessToken: 'a1', refreshToken: 'refresh-acct-default-001', expiresAt: 1_900_000_000_000, accountId: 'acct-default-001', email: 'default@example.com' }, 'openai-codex:team': { accessToken: 'a2', refreshToken: 'refresh-acct-team-002', expiresAt: 1_900_000_000_000, accountId: 'acct-team-002', email: 'team@example.com' } } }));

  const home1 = join(ctx.universeRoot, 'host-a', 'cli-mirror', 'codex-default'), wt1 = join(ctx.universeRoot, 'wt-1');
  mkdirSync(wt1, { recursive: true }); writeAuth(home1, 'acct-default-001', 'default@example.com');
  const reviewHome = join(stateDir, 'cli-mirror', 'codex-auto-review');
  writeAuth(reviewHome, 'acct-default-001', 'default@example.com');
  writeRollout(reviewHome, 'sess-review-exec-1', [
    { timestamp: '2026-12-22T04:50:00.000Z', type: 'session_meta', payload: { id: 'sess-review-exec-1', originator: 'codex-auto-review', cwd: join(ctx.universeRoot, 'wt-review') } },
    { timestamp: '2026-12-22T04:50:01.000Z', type: 'turn_context', payload: { model: 'fixture-model-small' } },
    tokenEv('2026-12-22T04:51:00.000Z', 500, 100, 120, 30, 620, 10, 25000),
  ]);
  const execRes = await runCodexExec({
    cwd: wt1, prompt: 'implement fixture 1', model: 'fixture-model', env: { CODEX_HOME: home1, ELANOUS_STATE_DIR: stateDir, ELANOUS_STATE_DIR_SOURCE: 'explicit' },
    spawn: fakeSpawn(() => writeRollout(home1, 'sess-sub-1', [
      { timestamp: '2026-12-22T05:00:00.000Z', type: 'session_meta', payload: { id: 'sess-sub-1', cwd: wt1 } },
      { timestamp: '2026-12-22T05:00:01.000Z', type: 'turn_context', payload: { model: 'fixture-model' } },
      { timestamp: '2026-12-22T05:00:02.000Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'DO_NOT_LEAK_CONVERSATION' }] } },
      tokenEv('2026-12-22T05:00:10.000Z', 1000, 400, 200, 50, 1200, 25, 25000),
    ])),
  });
  if (!execRes.ok) return fail('codex-exec-failed', execRes);
  const afterExec = readCodexCliUsageLedger(stateDir);
  if (afterExec.rows.length !== 2 || afterExec.codexAutoReviewRows !== 1) return fail('codex-exec-missing-mission-or-review', afterExec);
  const logsPath = join(stateDir, 'logs', 'logs.db');
  if (!existsSync(logsPath)) return fail('existing-ledger-logs-db-missing', { logsPath });
  const store = LogStore.openReadOnly(logsPath);
  const llmUsageRows = (() => { try { return store.query({ exactCategories: ['llm.usage'], events: ['llm-usage'], limit: 100 }); } finally { store.close(); } })();
  if (llmUsageRows.length !== 2) return fail('existing-ledger-missing-usage-rows', { count: llmUsageRows.length });
  const daily = readUsageDaily(logsPath);
  if (!daily || daily.rows.length !== 2) return fail('existing-ledger-daily-missing-rows', daily);

  const home2 = join(ctx.universeRoot, 'host-a', 'cli-mirror', 'codex-team'); writeAuth(home2, 'acct-team-002', 'team@example.com');
  writeRollout(home2, 'sess-cred-1', [
    { timestamp: '2026-12-22T06:00:00.000Z', type: 'session_meta', payload: { id: 'sess-cred-1', cwd: join(ctx.universeRoot, 'wt-2') } },
    { timestamp: '2026-12-22T06:00:01.000Z', type: 'turn_context', payload: { model: 'fixture-model' } },
    tokenEv('2026-12-22T06:01:00.000Z', 2000, 500, 300, 100, 2300, 100, 25000),
    tokenEv('2026-12-22T06:05:00.000Z', 6000, 1500, 900, 300, 6900, 100, 24500),
  ]);
  const home3 = join(ctx.universeRoot, 'host-b', 'cli-mirror', 'codex-default'); writeAuth(home3, 'acct-team-002', 'team@example.com');
  writeRollout(home3, 'sess-relogin-1', [
    { timestamp: '2026-12-22T07:00:00.000Z', type: 'session_meta', payload: { id: 'sess-relogin-1', cwd: join(ctx.universeRoot, 'wt-3') } },
    { timestamp: '2026-12-22T07:00:01.000Z', type: 'turn_context', payload: { model: 'fixture-model-small' } },
    tokenEv('2026-12-22T07:02:00.000Z', 800, 100, 150, 20, 950, 12, 24500),
  ]);

  collectCodexCliSessionUsage({ codexHomes: [home1, home2, home3], stateDir });
  const second = collectCodexCliSessionUsage({ codexHomes: [home1, home2, home3], stateDir });
  if (second.recordedRows !== 0 || second.alertsEmitted !== 0) return fail('not-idempotent', second);

  const ledger = readCodexCliUsageLedger(stateDir);
  if (ledger.rows.length !== 4 || ledger.codexAutoReviewRows !== 1 || ledger.alerts.length !== 1) return fail('unexpected-counts', ledger);
  const sub = ledger.rows.find((r) => r.sessionId === 'sess-sub-1');
  const cred = ledger.rows.find((r) => r.sessionId === 'sess-cred-1');
  const relogin = ledger.rows.find((r) => r.sessionId === 'sess-relogin-1');
  if (!sub || sub.accountAlias !== 'default' || sub.model !== 'fixture-model' || sub.totalTokens !== 1200 || sub.creditDelta !== 0) return fail('fixture1', sub);
  if (!cred || cred.accountAlias !== 'team' || cred.model !== 'fixture-model' || cred.totalTokens !== 6900 || cred.creditDelta !== 500) return fail('fixture2', cred);
  if (!relogin || relogin.accountAlias !== 'team' || relogin.loginHash === sub.loginHash || relogin.model !== 'fixture-model-small' || relogin.totalTokens !== 950 || relogin.creditDelta !== 0) return fail('fixture3', relogin);

  const raw = JSON.stringify(ledger);
  for (const s of ['default@example.com', 'team@example.com', 'acct-default-001', 'acct-team-002', 'DO_NOT_LEAK_CONVERSATION']) {
    if (raw.includes(s)) return fail('pii-or-content-leaked', { s });
  }
  ctx.recorder.event('codex-cli-usage-ledger', { rows: ledger.rows.length, alerts: ledger.alerts.length, creditDelta: cred.creditDelta });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  { id: 'CODEX-CLI-MISSION-USAGE-LEDGER', title: 'Codex CLI mission usage ledger records 3 fixtures once without PII', run },
];
