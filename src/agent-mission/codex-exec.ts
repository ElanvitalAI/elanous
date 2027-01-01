import { spawn as nodeSpawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { startHandTurnClock, type HandTurnClock, type HandTurnEndReason, type HandTurnSummary } from '../acp/hand-turn-clock.js';
import { join } from 'node:path';
import { collectCodexCliSessionUsage, discoverCodexHomes } from '../budget/codex-cli-session-usage.js';
import { codexNextAccount, type LiveCodexHomePorts } from './codex-cli-home.js';
import { codexAccountLine, watchCodexLine } from './codex-line-stop.js';
import { codexPrompt, measureModel, modelArgs } from './mission-model.js';

export type CodexExecResult = {
  ok: boolean;
  reason: 'success' | 'no-session' | 'no-result' | 'cli-error' | 'timeout' | 'spawn-error' | 'wrong-model' | 'account-at-line';
  exitCode: number | null;
  sessionId: string | null;
  result: string | null;
  numTurns: number;
  malformedLines: number;
  heldMs?: number;
  endReason?: HandTurnEndReason;
  /** The model that answered, from the session file. Absent = not known. */
  answeredModel?: string;
  /** Only for `account-at-line`: why it stopped, and who may go on (null = nobody now, with the reason). */
  atLine?: { why: string; next: string | null; nextWhy: string };
};

type Spawn = (command: string, args: string[], options: {
  cwd: string;
  env: NodeJS.ProcessEnv;
  stdio: ['pipe', 'pipe', 'pipe'];
}) => ChildProcessWithoutNullStreams;

type JsonObject = Record<string, unknown>;
const object = (value: unknown): value is JsonObject => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Run one non-interactive Codex exec turn, optionally resuming the exact thread from a prior turn. */
export async function runCodexExec({ cwd, prompt, env, model, effort, resumeSessionId, spawn = nodeSpawn, timeoutMs, onSpawn, clock, now, checkFileActivity, ownFolder, homePorts }: {
  cwd: string;
  prompt: string;
  env: NodeJS.ProcessEnv;
  /** The model this run must use: another one answering ends it. */
  model?: string;
  /** How hard it thinks (absent = the CLI's own). */
  effort?: string;
  resumeSessionId?: string;
  spawn?: Spawn;
  timeoutMs?: number;
  onSpawn?: (pid: number, kill: () => void) => void;
  clock?: HandTurnClock;
  now?: () => Date | number;
  checkFileActivity?: (sinceMs: number) => boolean;
  /** The worktree made for this run (see hand-turn-clock): only there a copy of a cut turn's work is saved. */
  ownFolder?: string;
  /** The accounts of this host (default: live). */
  homePorts?: LiveCodexHomePorts;
}): Promise<CodexExecResult> {
  if (resumeSessionId !== undefined && !resumeSessionId.trim()) throw new Error('Codex resume session id must not be empty');
  const args = modelArgs('codex', resumeSessionId === undefined
    ? ['exec', '--json', '--skip-git-repo-check', '--approve-for-me', '-']
    : ['exec', 'resume', '--json', '--skip-git-repo-check', '-c', 'sandbox_mode="workspace-write"', '-c', 'approval_policy="never"', resumeSessionId, '-'], model, effort);
  const base: CodexExecResult = {
    ok: false, reason: 'no-result', exitCode: null, sessionId: null, result: null, numTurns: 0, malformedLines: 0,
    heldMs: 0, endReason: 'completed',
  };
  let child: ChildProcessWithoutNullStreams;
  try { child = spawn('codex', args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] }); }
  catch { return { ...base, reason: 'spawn-error' }; }
  if (typeof child.pid === 'number' && child.pid > 0) onSpawn?.(child.pid, () => { try { child.kill(); } catch { /* Already exited. */ } });

  return new Promise((resolve) => {
    const state = { ...base };
    let pending = '';
    let sawCompletedTurn = false;
    let failedTurn = false;
    let timedOut = false;
    let spawnError = false;
    let settled = false;
    let timeoutSummary: HandTurnSummary | undefined;
    const home = env.CODEX_HOME ?? (env.HOME ? join(env.HOME, '.codex') : null), account = env.ELANOUS_CODEX_ACCOUNT?.trim();
    // Past the account's line the server goes on and bills its credits: the turn ends here, its folder keeps the work.
    const accountLine = watchCodexLine(account, home, account ? codexAccountLine(account) : null, resumeSessionId ?? null, () => {
      try { child.kill('SIGKILL'); } catch { /* Already exited. */ }
    });
    const measured = measureModel('codex', model, home, () => {
      try { child.kill('SIGKILL'); } catch { /* Already exited. */ }
    });
    const parseLine = (line: string): void => {
      if (!line.trim()) return;
      measured.line(line.trim());
      accountLine.line(line.trim());
      let event: unknown;
      try { event = JSON.parse(line); }
      catch { state.malformedLines++; return; }
      if (!object(event) || typeof event.type !== 'string') { state.malformedLines++; return; }
      if (object(event.item) && typeof event.item.id === 'string') {
        if (event.type === 'item.started') turnClock.toolStarted(event.item.id);
        else if (event.type === 'item.completed') turnClock.toolEnded(event.item.id);
      }
      if (event.type === 'thread.started' && typeof event.thread_id === 'string') state.sessionId = event.thread_id;
      else if (event.type === 'item.completed' && object(event.item) && event.item.type === 'agent_message' && typeof event.item.text === 'string') {
        state.result = event.item.text;
      } else if (event.type === 'turn.completed') {
        sawCompletedTurn = true;
        state.numTurns++;
      } else if (event.type === 'turn.failed') failedTurn = true;
    };
    const finish = (exitCode: number | null): void => {
      if (settled) return;
      settled = true;
      accountLine.close?.();
      const summary = timedOut ? (timeoutSummary ?? turnClock.summary()) : turnClock.complete();
      child.stdout.off('data', onData);
      const finalLine = pending;
      pending = '';
      parseLine(finalLine);
      state.exitCode = exitCode;
      const otherModel = measured.end(false);
      if (measured.answered) state.answeredModel = measured.answered;
      state.reason = otherModel ? 'wrong-model' : accountLine.hit ? 'account-at-line' : timedOut ? 'timeout' : spawnError ? 'spawn-error'
        : exitCode !== 0 || failedTurn ? 'cli-error'
          : !sawCompletedTurn || !state.result ? 'no-result'
            : !state.sessionId ? 'no-session' : 'success';
      if (state.reason === 'account-at-line' && accountLine.hit) {
        const next = codexNextAccount(accountLine.hit.account, env, homePorts);
        state.atLine = { why: accountLine.hit.message, next: next.account, nextWhy: next.why };
      }
      state.ok = state.reason === 'success';
      if (timedOut) turnClock.keepWork();
      state.heldMs = summary.heldMs;
      state.endReason = timedOut ? summary.endReason : 'completed';
      const codexHome = env.CODEX_HOME?.trim() || (env.HOME ? join(env.HOME, '.codex') : null);
      const stateDir = env.ELANOUS_STATE_DIR?.trim() || env.ELANOUS_CONFIG_DIR?.trim() || undefined;
      const envHome = env.HOME?.trim();
      const discovered = stateDir || envHome
        ? discoverCodexHomes({ ...(stateDir ? { stateDir } : {}), homeDir: envHome ?? '' })
        : [];
      const codexHomes = [...new Set([...(codexHome ? [codexHome] : []), ...discovered])];
      if (codexHomes.length > 0) {
        try {
          collectCodexCliSessionUsage({
            codexHomes,
            ...(stateDir ? { stateDir } : {}),
          });
        } catch { /* Fail-soft: never lose the mission result if usage collection fails. */ }
      }
      resolve(state);
    };
    const turnClock = startHandTurnClock({
      cwd,
      ownFolder,
      watchFiles: true,
      timeoutMs,
      clock,
      now,
      checkFileActivity,
      onTimeout: (_reason, summary) => {
        timedOut = true;
        timeoutSummary = summary;
        try { child.kill('SIGKILL'); } catch { /* Report timeout even when the process cannot be killed. */ }
        // The body still writes until it is gone: its `close` finishes the turn, this is only the limit of that wait.
        turnClock.onceStopped(() => finish(null));
      },
    });
    child.stdout.setEncoding('utf8');
    const onData = (chunk: string): void => {
      if (settled) return;
      turnClock.recordActivity();
      pending += chunk;
      let end: number;
      while ((end = pending.indexOf('\n')) !== -1) {
        parseLine(pending.slice(0, end));
        pending = pending.slice(end + 1);
      }
    };
    child.stdout.on('data', onData);
    child.stderr.resume();
    child.on('error', () => { spawnError = true; finish(null); });
    child.on('close', (code) => finish(code));
    child.stdin.on('error', () => { /* A child that exits before reading stdin is classified on close. */ });
    try { child.stdin.end(codexPrompt(prompt, args)); }
    catch { spawnError = true; try { child.kill('SIGKILL'); } catch { /* Already exited. */ } finish(null); }
  });
}
