// TERMINAL-TEAM — a member whose program cannot sign in. It looked like a question («Codex 인증 실패 …», seen 01-01) while everybody else
// waited for it; no answer in that terminal could have helped. Only the program's own words count, and only when its turn gave no result.
import type { TeamAgent } from './start-line.js';

const WORDS: Readonly<Record<TeamAgent, RegExp>> = {
  claude: /Please run \/login|Select login method|Invalid API key|OAuth token (?:has expired|revoked)|Not logged in/iu,
  codex: /Sign in with ChatGPT|access token could not be refreshed|log out and sign in again|401 Unauthorized|Not logged in/iu,
  eln: /인증 실패|인증에 실패|account refused|eln login |authentication failed/iu,
};
/** Longer words are an answer that speaks about signing in, not the notice of a program. */
const NOTICE_MAX = 600; // not-policy: the longest notice seen has 240 letters

export const signInNotice = (agent: TeamAgent, said: string): boolean => said.length <= NOTICE_MAX && WORDS[agent].test(said);
/** The same on a screen whose program has not taken its order: the last rows, joined where the terminal broke them. */
export const signInScreen = (agent: TeamAgent, rows: readonly string[]): boolean => {
  const last = rows.map((row) => row.trim()).filter(Boolean).slice(-14); // not-policy: one notice and the box under it
  return WORDS[agent].test(last.join('\n')) || WORDS[agent].test(last.join(' '));
};
