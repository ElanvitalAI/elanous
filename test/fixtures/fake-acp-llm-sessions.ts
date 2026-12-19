import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const STATE = process.env.FAKE_ACP_LLM_STATE;
export type McpEntry = { type?: string; name: string; url?: string; headers?: Array<{ name: string; value: string }>; command?: string; args?: string[]; env?: Array<{ name: string; value: string }> };
export type FakeSession = { meta: unknown; model: string; prompts: number; first?: string; mcp: McpEntry[]; history: string[]; how: string; goal?: string; effort?: string; steer?: (text: string) => void; cancel?: () => void; forkedFrom?: string; noMcp?: boolean; listedTools?: string[] };
export const sessions = new Map<string, FakeSession>();
export const persist = (sid: string, s: FakeSession): void => { if (STATE) writeFileSync(join(STATE, `session-${sid}.json`), JSON.stringify({ history: s.history, goal: s.goal ?? null })); };
export const restore = (sid: string): { history: string[]; goal: string | null } | null => {
  const file = STATE ? join(STATE, `session-${sid}.json`) : '';
  return file && existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
};
