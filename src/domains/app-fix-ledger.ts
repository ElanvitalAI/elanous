// FIX-IT-FROM-THE-CHAT — the repairs the owner ordered in the own chat, one file per headquarters. Only `dispatchAppFix` writes a row, inside a
// turn of the owner's own chat after the yes to one question, so a row here is the mark «he asked for this himself»: the fleet reads it (OWN-REPAIR-FIRST)
// instead of a seat's name or a word in the goal.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface AppFix {
  readonly n: number; readonly sessionId: string; readonly runId: string; readonly cause: string; readonly files: readonly string[]; readonly at: string;
  /** What the chat was told last. `installed` and `failed` end it. */
  told?: 'waiting' | 'running' | 'landed' | 'installed' | 'failed'; pr?: number;
}
export const appFixesDir = (stateRoot: string): string => join(stateRoot, 'app-fixes');
export function readFixes(dir: string): AppFix[] {
  const file = join(dir, 'fixes.json');
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as AppFix[] : [];
}
