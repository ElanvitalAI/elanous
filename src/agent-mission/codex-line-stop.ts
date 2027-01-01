// CODEX-RUN-LEAVES-BEFORE-CREDITS (CEO 12-23): placement refuses an account at its line, but a job that already ran was not looked at again;
// past 100 % the server goes on and bills the account's credits without a word.
// Observe: codex writes the account's used percent in its session file after every answer. Decide: at the line of accounts.yaml
// (subscription_cap_percent) the job stops here. Recover: the same task goes on in the same folder on another account that has no paid credits
// switched on, or ends with the reason — never on credits.
import { closeSync, fstatSync, openSync, readdirSync, readSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Enough for the last few answers' rows; the file itself can be many MB. */
const TAIL_BYTES = 256 * 1024; // not-policy: read window
// 100ms: poll session file while a step runs so mid-step rate_limits writes stop the run before item.completed
const STEP_POLL_MS = 100; // not-policy: mid-step session usage poll

export class AccountAtLineError extends Error {
  constructor(readonly account: string, readonly usedPercent: number, readonly line: number) {
    super(`account-at-line: ${account} is at ${usedPercent}% (line ${line}%), so this job stopped before its paid credits`);
    this.name = 'AccountAtLineError';
  }
}

/** A session cannot go on because the policy closed its account between two turns. */
export class SessionAccountClosedError extends Error {
  constructor(readonly account: string, why: string) {
    super(`account-closed: the session's account ${account} takes no job now (${why})`);
    this.name = 'SessionAccountClosedError';
  }
}

/** The fullest subscription window that the session itself last reported · null = it reported none. */
export function sessionUsedPercent(file: string): number | null {
  let fd: number | undefined;
  try {
    fd = openSync(file, 'r');
    const size = fstatSync(fd).size, from = Math.max(0, size - TAIL_BYTES), buf = Buffer.alloc(size - from);
    readSync(fd, buf, 0, buf.length, from);
    for (const line of buf.toString('utf8').split('\n').reverse()) {
      if (!line.includes('"rate_limits"')) continue;
      try {
        const limits = (JSON.parse(line) as { payload?: { rate_limits?: Record<string, { used_percent?: unknown } | null> } }).payload?.rate_limits;
        const used = [limits?.primary?.used_percent, limits?.secondary?.used_percent].filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
        if (used.length) return Math.max(...used);
      } catch { /* the first line of the window may be cut */ }
    }
    return null;
  } catch { return null; } finally { if (fd !== undefined) closeSync(fd); }
}

/** The general stop line for codex accounts without their own cap. */
function codexGeneralLine(): number {
  const { capOf } = require('../kit/resource-facts/facts.js') as typeof import('../kit/resource-facts/facts.js');
  const { DEFAULT_CAPS } = require('../kit/resource-facts/defaults.js') as typeof import('../kit/resource-facts/defaults.js');
  const cap = capOf('codexDefaultCapPercent');
  return Number.isFinite(cap) ? cap : DEFAULT_CAPS.codexDefaultCapPercent;
}

/** The line of an account · falls back to the general line when the account has none of its own. */
export function codexAccountLine(account: string): number | null {
  const name = account.trim();
  if (!name) return null;
  const { loadLlmAccountPack } = require('../kit/resource-facts/llm-accounts.js') as typeof import('../kit/resource-facts/llm-accounts.js');
  return loadLlmAccountPack().pack?.providers['openai-codex']?.accounts[name]?.capPercent ?? codexGeneralLine();
}

export interface LineWatch { line(text: string): void; close?(): void; readonly hit: AccountAtLineError | null }

/** `resumed` = the session a continued job goes on in, known before the CLI names it. Reads the session while steps run and after; `stop` is called once, when the account reaches its line. */
export function watchCodexLine(account: string | null | undefined, home: string | null, line: number | null, resumed: string | null, stop: () => void): LineWatch {
  const name = account?.trim() || null;
  const effectiveLine = name ? (line ?? codexGeneralLine()) : null;
  let hit: AccountAtLineError | null = null, sessionId = resumed, file: string | null = null, closed = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  const root = join(home ?? join(homedir(), '.codex'), 'sessions');
  const close = (): void => {
    if (closed) return;
    closed = true;
    if (timer) { clearInterval(timer); timer = undefined; }
  };
  const check = (): void => {
    if (closed || hit || effectiveLine === null || !name || !sessionId) return;
    if (!file) {
      try { const found = readdirSync(root, { recursive: true }).map(String).find(n => n.endsWith(`${sessionId}.jsonl`)); file = found ? join(root, found) : null; } catch { return; }
      if (!file) return;
    }
    const used = sessionUsedPercent(file);
    if (used !== null && used >= effectiveLine) { hit = new AccountAtLineError(name, used, effectiveLine); close(); stop(); }
  };
  const ensureWatch = (): void => {
    if (closed || hit || timer || effectiveLine === null || !name || !sessionId) return;
    // Poll the session file while a step runs so rate_limits updates stop the job even before item.completed
    timer = setInterval(check, STEP_POLL_MS);
    timer.unref?.();
  };
  if (sessionId) ensureWatch();
  return {
    get hit() { return hit; },
    close,
    line(text) {
      if (closed || hit || effectiveLine === null || !name || !text.startsWith('{')) return;
      let e: { type?: string; thread_id?: unknown };
      try { e = JSON.parse(text) as typeof e; } catch { return; }
      if (e.type === 'thread.started' && typeof e.thread_id === 'string') { sessionId = e.thread_id; ensureWatch(); }
      if (!sessionId) return;
      check();
    },
  };
}

/** What the next account is told: the folder already holds work. */
export const TAKEOVER_NOTE = 'Another worker began this task in this folder and had to stop in the middle. Look first at `git status`, `git diff` and the last commits, keep what is right, and go on from there.';
