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

/** The line of an account · null = it has none, or nobody says. */
export function codexAccountLine(account: string): number | null {
  const { loadLlmAccountPack } = require('../kit/resource-facts/llm-accounts.js') as typeof import('../kit/resource-facts/llm-accounts.js');
  return loadLlmAccountPack().pack?.providers['openai-codex']?.accounts[account]?.capPercent ?? null;
}

export interface LineWatch { line(text: string): void; readonly hit: AccountAtLineError | null }

/** `resumed` = the session a continued job goes on in, known before the CLI names it. Reads the session after every finished step; `stop` is called once, when the account reaches its line. */
export function watchCodexLine(account: string | null | undefined, home: string | null, line: number | null, resumed: string | null, stop: () => void): LineWatch {
  let hit: AccountAtLineError | null = null, sessionId = resumed, file: string | null = null;
  const root = join(home ?? join(homedir(), '.codex'), 'sessions');
  return {
    get hit() { return hit; },
    line(text) {
      if (hit || line === null || !account || !text.startsWith('{')) return;
      let e: { type?: string; thread_id?: unknown };
      try { e = JSON.parse(text) as typeof e; } catch { return; }
      if (e.type === 'thread.started' && typeof e.thread_id === 'string') sessionId = e.thread_id;
      if (!sessionId || e.type !== 'item.completed') return;
      if (!file) {
        try { const found = readdirSync(root, { recursive: true }).map(String).find(n => n.endsWith(`${sessionId}.jsonl`)); file = found ? join(root, found) : null; } catch { return; }
        if (!file) return;
      }
      const used = sessionUsedPercent(file);
      if (used !== null && used >= line) { hit = new AccountAtLineError(account, used, line); stop(); }
    },
  };
}

/** What the next account is told: the folder already holds work. */
export const TAKEOVER_NOTE = 'Another worker began this task in this folder and had to stop in the middle. Look first at `git status`, `git diff` and the last commits, keep what is right, and go on from there.';
