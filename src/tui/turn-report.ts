// TERMINAL-TEAM — eln as a member of a team: at the end of each turn its last words go as one file into the folder its starter named,
// as the hooks of Codex and Claude Code do it. Without that folder nothing is written.
import { lstatSync, renameSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

export const ENV_TURN_REPORT = 'ELANOUS_TURN_REPORT';
interface Row { readonly role: string; readonly content?: unknown }
export interface TurnReport { began(): void; ended(messages: readonly Row[]): void }

/** Takes the folder out of the environment: a program that this eln starts must not report in its name. */
export function takeTurnReport(env: NodeJS.ProcessEnv = process.env): TurnReport | null {
  const dir = env[ENV_TURN_REPORT];
  delete env[ENV_TURN_REPORT];
  try { if (!dir || !isAbsolute(dir) || !lstatSync(dir).isDirectory()) return null; } catch { return null; }
  let count = 0;
  const write = (row: Record<string, string>): void => {
    // Names sort in the order of time; the file is put in its place in one step.
    const file = join(dir, `${Math.floor(Date.now() / 1000)}-${process.pid}-${String(count += 1).padStart(6, '0')}`); // not-policy: enough digits for one talk
    try { writeFileSync(`${file}.tmp`, JSON.stringify(row), { mode: 0o600, flag: 'wx' }); renameSync(`${file}.tmp`, `${file}.json`); } catch { /* the team is over and its folder gone */ }
  };
  return {
    began: () => write({ hook_event_name: 'UserPromptSubmit', prompt: '' }),
    ended(messages) {
      // Only words of this turn: after the last message that came in.
      const from = messages.map((row) => row.role).lastIndexOf('user');
      const words = messages.slice(from + 1).filter((row) => row.role === 'assistant' && typeof row.content === 'string' && row.content.trim() !== '').at(-1)?.content;
      write({ hook_event_name: 'Stop', last_assistant_message: typeof words === 'string' ? words : '' });
    },
  };
}
