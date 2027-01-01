import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { runCodexExec } from '../agent-mission/codex-exec.js';
import { debug } from '../debug/log.js';
import { collectCodexCliSessionUsage, discoverCodexHomes, readCodexCliUsageLedger, type CodexCliCreditAlert } from './codex-cli-session-usage.js';

const jwt = (p: Record<string, unknown>) => `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(JSON.stringify(p)).toString('base64url')}.sig`;
const writeAuth = (home: string, id: string, email: string) => {
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: jwt({ exp: 1_900_000_000 }), refresh_token: `refresh-${id}`, id_token: jwt({ email, 'https://api.openai.com/auth': { chatgpt_account_id: id } }), account_id: id } }));
};
const writeStore = (stateDir: string) => {
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(join(stateDir, 'auth.json'), JSON.stringify({ version: 1, providers: { 'openai-codex': { accessToken: 'a1', refreshToken: 'refresh-acct-default-001', expiresAt: 1_900_000_000_000, accountId: 'acct-default-001', email: 'default@example.com' }, 'openai-codex:team': { accessToken: 'a2', refreshToken: 'refresh-acct-team-002', expiresAt: 1_900_000_000_000, accountId: 'acct-team-002', email: 'team@example.com' } } }));
};
const writeRollout = (home: string, sid: string, lines: unknown[]) => {
  const dir = join(home, 'sessions', '2026', '12', '22');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `rollout-2026-12-22T05-00-00-${sid}.jsonl`), `${lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n')}\n`);
};
const tokenEv = (ts: string, input: number, cached: number, output: number, reasoning: number, total: number, usedPct: number, balance: number | string | null) => ({
  timestamp: ts, type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output, reasoning_output_tokens: reasoning, total_tokens: total } }, rate_limits: { primary: { used_percent: usedPct }, credits: { has_credits: true, unlimited: false, balance } } },
});
const fakeSpawn = (sid: string, onRun: () => void): NonNullable<Parameters<typeof runCodexExec>[0]['spawn']> => () => {
  const child = new EventEmitter() as unknown as ChildProcessWithoutNullStreams;
  Object.assign(child, { pid: 41414, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: () => true });
  const stdout = child.stdout as PassThrough;
  queueMicrotask(() => {
    onRun();
    stdout.write(`${JSON.stringify({ type: 'thread.started', thread_id: sid })}\n${JSON.stringify({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: 'ok' } })}\n${JSON.stringify({ type: 'turn.completed' })}\n`);
    stdout.end();
    child.emit('close', 0);
  });
  return child;
};

describe('codex-cli-session-usage', () => {
  test('attributes cumulative usage to each model across first collection and resumption', () => {
    const root = mkdtempSync(join(tmpdir(), 'codex-usage-models-'));
    try {
      const home = join(root, 'codex'), stateDir = join(root, 'state');
      const events = [
        { type: 'session_meta', payload: { id: 'mixed-session' } },
        { type: 'turn_context', payload: { model: 'model-a' } },
        tokenEv('2026-12-22T05:00:00Z', 100, 20, 30, 5, 130, 10, 1000),
        { type: 'turn_context', payload: { model: 'model-b' } },
        tokenEv('2026-12-22T05:01:00Z', 300, 70, 80, 15, 380, 20, 990),
      ];
      writeRollout(home, 'mixed-session', events);
      const opts = { codexHomes: [home], stateDir, logsDbPath: null, now: () => Date.parse('2026-12-22T06:00:00Z') };
      expect(collectCodexCliSessionUsage(opts)).toMatchObject({ ok: true, recordedRows: 2 });
      expect(readCodexCliUsageLedger(stateDir).rows.map(({ model, inputTokens, cachedInputTokens, outputTokens, reasoningOutputTokens, totalTokens }) => ({ model, inputTokens, cachedInputTokens, outputTokens, reasoningOutputTokens, totalTokens }))).toEqual([
        { model: 'model-a', inputTokens: 100, cachedInputTokens: 20, outputTokens: 30, reasoningOutputTokens: 5, totalTokens: 130 },
        { model: 'model-b', inputTokens: 200, cachedInputTokens: 50, outputTokens: 50, reasoningOutputTokens: 10, totalTokens: 250 },
      ]);
      expect(collectCodexCliSessionUsage(opts)).toMatchObject({ ok: true, recordedRows: 0 });
      events.push({ type: 'turn_context', payload: { model: 'model-a' } }, tokenEv('2026-12-22T05:02:00Z', 350, 80, 90, 17, 440, 21, 990));
      writeRollout(home, 'mixed-session', events);
      expect(collectCodexCliSessionUsage(opts)).toMatchObject({ ok: true, recordedRows: 1 });
      expect(readCodexCliUsageLedger(stateDir).rows.at(-1)).toMatchObject({ model: 'model-a', inputTokens: 50, cachedInputTokens: 10, outputTokens: 10, reasoningOutputTokens: 2, totalTokens: 60 });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('records 3 fixtures once each, emits 1 credit-drop alert, and omits email/accountId/conversation', async () => {
    const root = mkdtempSync(join(tmpdir(), 'codex-usage-3fix-'));
    try {
      const stateDir = join(root, 'state'); writeStore(stateDir);
      const home1 = join(root, 'host-a', 'cli-mirror', 'codex-default'), wt1 = join(root, 'wt1');
      mkdirSync(wt1, { recursive: true }); writeAuth(home1, 'acct-default-001', 'default@example.com');
      const execRes = await runCodexExec({
        cwd: wt1, prompt: 'f1', model: 'gpt-5.4', env: { CODEX_HOME: home1, ELANOUS_STATE_DIR: stateDir },
        spawn: fakeSpawn('sess-sub-1', () => writeRollout(home1, 'sess-sub-1', [
          { timestamp: '2026-12-22T05:00:00.000Z', type: 'session_meta', payload: { id: 'sess-sub-1', cwd: wt1 } },
          { timestamp: '2026-12-22T05:00:01.000Z', type: 'turn_context', payload: { model: 'gpt-5.4' } },
          { timestamp: '2026-12-22T05:00:02.000Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'SECRET_CONVERSATION_TEXT' }] } },
          tokenEv('2026-12-22T05:00:10.000Z', 1000, 400, 200, 50, 1200, 25, 25000),
        ])),
      });
      expect(execRes.ok).toBe(true);
      expect(readCodexCliUsageLedger(stateDir).rows).toHaveLength(1);

      const home2 = join(root, 'host-a', 'cli-mirror', 'codex-team'); writeAuth(home2, 'acct-team-002', 'team@example.com');
      writeRollout(home2, 'sess-cred-1', [
        { timestamp: '2026-12-22T06:00:00.000Z', type: 'session_meta', payload: { id: 'sess-cred-1', cwd: join(root, 'wt2') } },
        { timestamp: '2026-12-22T06:00:01.000Z', type: 'turn_context', payload: { model: 'gpt-5.4' } },
        tokenEv('2026-12-22T06:01:00.000Z', 2000, 500, 300, 100, 2300, 100, '25000'),
        tokenEv('2026-12-22T06:05:00.000Z', 6000, 1500, 900, 300, 6900, 100, '24500'),
      ]);
      const home3 = join(root, 'host-b', 'cli-mirror', 'codex-default'); writeAuth(home3, 'acct-team-002', 'team@example.com');
      writeRollout(home3, 'sess-relogin-1', [
        { timestamp: '2026-12-22T07:00:00.000Z', type: 'session_meta', payload: { id: 'sess-relogin-1', cwd: join(root, 'wt3') } },
        { timestamp: '2026-12-22T07:00:01.000Z', type: 'turn_context', payload: { model: 'gpt-5.4-mini' } },
        tokenEv('2026-12-22T07:02:00.000Z', 800, 100, 150, 20, 950, 12, 24500),
      ]);

      const alerts: Array<Omit<CodexCliCreditAlert, 'id'>> = [];
      const first = collectCodexCliSessionUsage({ codexHomes: [home1, home2, home3], stateDir, now: () => Date.parse('2026-12-22T08:00:00.000Z'), onCreditDrop: (a) => alerts.push(a) });
      expect(first).toMatchObject({ ok: true, recordedRows: 2, alertsEmitted: 1 });
      const second = collectCodexCliSessionUsage({ codexHomes: [home1, home2, home3], stateDir, now: () => Date.parse('2026-12-22T08:05:00.000Z'), onCreditDrop: (a) => alerts.push(a) });
      expect(second).toMatchObject({ recordedRows: 0, alertsEmitted: 0 });
      expect(alerts).toHaveLength(1);

      const ledger = readCodexCliUsageLedger(stateDir);
      expect(ledger.rows).toHaveLength(3); expect(ledger.alerts).toHaveLength(1);
      const subRow = ledger.rows.find((r) => r.sessionId === 'sess-sub-1')!;
      const credRow = ledger.rows.find((r) => r.sessionId === 'sess-cred-1')!;
      const reloginRow = ledger.rows.find((r) => r.sessionId === 'sess-relogin-1')!;
      expect(subRow).toMatchObject({ accountAlias: 'default', model: 'gpt-5.4', totalTokens: 1200, creditDelta: 0 });
      expect(credRow).toMatchObject({ accountAlias: 'team', model: 'gpt-5.4', totalTokens: 6900, creditDelta: 500 });
      expect(reloginRow).toMatchObject({ accountAlias: 'team', model: 'gpt-5.4-mini', totalTokens: 950, creditDelta: 0 });
      expect(reloginRow.loginHash).not.toBe(subRow.loginHash);
      const raw = JSON.stringify(ledger);
      for (const s of ['default@example.com', 'team@example.com', 'acct-default-001', 'acct-team-002', 'SECRET_CONVERSATION_TEXT']) expect(raw).not.toContain(s);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('counts codex-auto-review separately, handles concurrent/incremental runs, broken lines, missing auth, and discovery', async () => {
    const root = mkdtempSync(join(tmpdir(), 'codex-usage-edge-'));
    try {
      const stateDir = join(root, 'state'); writeStore(stateDir);
      const home = join(root, 'cli-mirror', 'codex-default'); writeAuth(home, 'acct-default-001', 'default@example.com');
      const base = [
        { timestamp: '2026-12-22T09:00:00.000Z', type: 'session_meta', payload: { id: 'sess-review-1', originator: 'codex-auto-review', cwd: '/tmp/pr-123' } },
        { timestamp: '2026-12-22T09:00:01.000Z', type: 'turn_context', payload: { model: 'gpt-5.4' } },
        tokenEv('2026-12-22T09:01:00.000Z', 500, 100, 100, 0, 600, 10, 1000),
      ];
      writeRollout(home, 'sess-review-1', base);
      const [r1, r2] = await Promise.all([
        Promise.resolve().then(() => collectCodexCliSessionUsage({ codexHomes: [home], stateDir, now: () => Date.parse('2026-12-22T09:05:00.000Z') })),
        Promise.resolve().then(() => collectCodexCliSessionUsage({ codexHomes: [home], stateDir, now: () => Date.parse('2026-12-22T09:05:00.000Z') })),
      ]);
      expect(r1.recordedRows + r2.recordedRows).toBe(1);
      expect(r1.codexAutoReviewSessions + r2.codexAutoReviewSessions).toBe(1);

      writeRollout(home, 'sess-review-1', [...base, tokenEv('2026-12-22T09:02:00.000Z', 900, 200, 250, 0, 1150, 15, 1500)]);
      const r3 = collectCodexCliSessionUsage({ codexHomes: [home], stateDir, now: () => Date.parse('2026-12-22T09:06:00.000Z') });
      expect(r3).toMatchObject({ recordedRows: 1, alertsEmitted: 0 });
      expect(readCodexCliUsageLedger(stateDir).codexAutoReviewRows).toBe(2);

      const userHome = join(root, 'user'), dotCodex = join(userHome, '.codex-work');
      const mirror = join(stateDir, 'remote-parent-credentials', 'cli-mirror', 'codex-default');
      mkdirSync(mirror, { recursive: true }); mkdirSync(dotCodex, { recursive: true });
      expect(discoverCodexHomes({ stateDir, homeDir: userHome })).toEqual([mirror, dotCodex]);
      writeRollout(mirror, 'sess-broken', ['{broken json']);
      expect(collectCodexCliSessionUsage({ codexHomes: [mirror], stateDir, now: () => Date.parse('2026-12-22T10:00:00.000Z') })).toMatchObject({ ok: false, malformedLines: 1 });
      writeRollout(dotCodex, 'sess-unknown', ['{bad', tokenEv('2026-12-22T10:01:00.000Z', 10, 0, 5, 0, 15, 1, null)]);
      expect(collectCodexCliSessionUsage({ codexHomes: [dotCodex], stateDir, now: () => Date.parse('2026-12-22T10:05:00.000Z') })).toMatchObject({ ok: false, malformedLines: 1, recordedRows: 0 });
      writeRollout(dotCodex, 'sess-unknown', [tokenEv('2026-12-22T10:01:00.000Z', 10, 0, 5, 0, 15, 1, null)]);
      expect(collectCodexCliSessionUsage({ codexHomes: [dotCodex], stateDir, now: () => Date.parse('2026-12-22T10:05:00.000Z') })).toMatchObject({ ok: true, recordedRows: 1 });
      expect(readCodexCliUsageLedger(stateDir).rows.at(-1)).toMatchObject({ accountAlias: 'unknown', loginHash: 'unknown', model: 'unknown', creditBalance: null, creditDelta: 0 });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('writes to logs.db with sinks off and surfaces mission + codex-auto-review via usage CLI', async () => {
    const root = mkdtempSync(join(tmpdir(), 'codex-usage-cli-'));
    try {
      debug.disable();
      debug.setFileEnabled(false);
      expect(debug.isAnySinkEnabled()).toBe(false);
      const stateDir = join(root, 'state'), configDir = join(root, 'cfg'), fakeHome = join(root, 'home');
      mkdirSync(configDir, { recursive: true }); mkdirSync(fakeHome, { recursive: true });
      writeStore(stateDir);
      const home1 = join(root, 'cli-mirror', 'codex-default'), wt1 = join(root, 'wt1');
      mkdirSync(wt1, { recursive: true }); writeAuth(home1, 'acct-default-001', 'default@example.com');
      const reviewHome = join(stateDir, 'cli-mirror', 'codex-auto-review');
      writeAuth(reviewHome, 'acct-default-001', 'default@example.com');
      writeRollout(reviewHome, 'sess-review-cli-1', [
        { timestamp: new Date(Date.now() - 120_000).toISOString(), type: 'session_meta', payload: { id: 'sess-review-cli-1', originator: 'codex-auto-review', cwd: join(root, 'wt-rev') } },
        { timestamp: new Date(Date.now() - 110_000).toISOString(), type: 'turn_context', payload: { model: 'gpt-5.4-mini' } },
        tokenEv(new Date(Date.now() - 100_000).toISOString(), 400, 50, 80, 10, 480, 8, 25000),
      ]);
      const execRes = await runCodexExec({
        cwd: wt1, prompt: 'mission-with-sinks-off', model: 'gpt-5.4',
        env: { CODEX_HOME: home1, ELANOUS_STATE_DIR: stateDir, ELANOUS_CONFIG_DIR: configDir, HOME: fakeHome },
        spawn: fakeSpawn('sess-mission-off-1', () => writeRollout(home1, 'sess-mission-off-1', [
          { timestamp: new Date(Date.now() - 60_000).toISOString(), type: 'session_meta', payload: { id: 'sess-mission-off-1', cwd: wt1 } },
          { timestamp: new Date(Date.now() - 55_000).toISOString(), type: 'turn_context', payload: { model: 'gpt-5.4' } },
          tokenEv(new Date(Date.now() - 50_000).toISOString(), 900, 200, 150, 30, 1050, 15, 25000),
        ])),
      });
      expect(execRes.ok).toBe(true);
      const cliEnv = { ...process.env, HOME: fakeHome, ELANOUS_STATE_DIR: stateDir, ELANOUS_CONFIG_DIR: configDir };
      const script = [
        "import { Command } from 'commander';",
        "import { registerUsageCommand } from './src/cli/usage-cli.js';",
        "const run = async (args: string[]) => { const out: string[] = []; const p = new Command(); registerUsageCommand(p, { out: { log: (s) => out.push(s) } }); await p.parseAsync(['node', 'elanous', ...args]); return JSON.parse(out.join('\\n')); };",
        "const runs = await run(['usage', 'runs', '--json']);",
        "const codexCli = await run(['usage', 'codex-cli', '--json']);",
        "console.log(JSON.stringify({ runs, codexCli }));",
      ].join('\n');
      const cliOut = spawnSync('bun', ['-e', script], { encoding: 'utf8', env: cliEnv });
      expect(cliOut.status).toBe(0);
      const parsedCli = JSON.parse(cliOut.stdout) as {
        runs: Array<{ runId: string; inputTokens: number; outputTokens: number }>;
        codexCli: { rows: Array<{ sessionId: string; sessionKind: string }>; codexAutoReviewRows: number };
      };
      expect(parsedCli.runs.find((r) => r.runId === 'sess-mission-off-1')).toMatchObject({ inputTokens: 900, outputTokens: 150 });
      expect(parsedCli.runs.find((r) => r.runId === 'sess-review-cli-1')).toMatchObject({ inputTokens: 400, outputTokens: 80 });
      expect(parsedCli.codexCli.codexAutoReviewRows).toBe(1);
      expect(parsedCli.codexCli.rows.map((r) => r.sessionId)).toEqual(['sess-review-cli-1', 'sess-mission-off-1']);

      writeRollout(reviewHome, 'sess-review-cli-2', [
        { timestamp: new Date(Date.now() - 30_000).toISOString(), type: 'session_meta', payload: { id: 'sess-review-cli-2', originator: 'codex-auto-review', cwd: join(root, 'wt-rev-2') } },
        { timestamp: new Date(Date.now() - 25_000).toISOString(), type: 'turn_context', payload: { model: 'gpt-5.4-mini' } },
        tokenEv(new Date(Date.now() - 20_000).toISOString(), 300, 0, 50, 0, 350, 9, 25000),
      ]);
      const collectScript = [
        "import { Command } from 'commander';",
        "import { registerUsageCommand } from './src/cli/usage-cli.js';",
        "const out: string[] = []; const p = new Command(); registerUsageCommand(p, { out: { log: (s) => out.push(s) } });",
        "await p.parseAsync(['node', 'elanous', 'usage', 'codex-cli', '--collect', '--json']);",
        "console.log(out.join('\\n'));",
      ].join('\n');
      const codexCliOut = spawnSync('bun', ['-e', collectScript], { encoding: 'utf8', env: cliEnv });
      expect(codexCliOut.status).toBe(0);
      const codexCliJson = JSON.parse(codexCliOut.stdout) as { rows: Array<{ sessionId: string; sessionKind: string }>; codexAutoReviewRows: number };
      expect(codexCliJson.codexAutoReviewRows).toBe(2);
      expect(codexCliJson.rows.map((r) => r.sessionId)).toEqual(['sess-review-cli-1', 'sess-mission-off-1', 'sess-review-cli-2']);

      const valid = tokenEv(new Date().toISOString(), 12, 0, 3, 0, 15, 1, null);
      writeRollout(reviewHome, 'sess-partial', ['{broken', valid]);
      const partial = spawnSync('bun', ['-e', collectScript], { encoding: 'utf8', env: cliEnv });
      expect(partial.status).toBe(0);
      const partialResult = JSON.parse(partial.stdout) as { collect: { ok: boolean; malformedLines: number }; rows: Array<{ sessionId: string }> };
      expect(partialResult.collect).toMatchObject({ ok: false, malformedLines: 1 });
      expect(partialResult.rows.some((row) => row.sessionId === 'sess-partial')).toBe(false);
      writeRollout(reviewHome, 'sess-partial', [valid]);
      const recovered = spawnSync('bun', ['-e', collectScript], { encoding: 'utf8', env: cliEnv });
      expect(recovered.status).toBe(0);
      const recoveredResult = JSON.parse(recovered.stdout) as { collect: { ok: boolean }; rows: Array<{ sessionId: string }> };
      expect(recoveredResult.collect.ok).toBe(true);
      expect(recoveredResult.rows.some((row) => row.sessionId === 'sess-partial')).toBe(true);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
