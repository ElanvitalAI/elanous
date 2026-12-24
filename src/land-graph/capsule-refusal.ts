import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const statement = 'workspace-requires-child-harness: subagent result not exported';
const ledger = (root: string) => join(root, 'land-graph', 'capsule-refusal-overrides.jsonl');

/** This separate ledger is never populated by automatic review waivers. */
export function recordCapsuleOverride(root: string, pr: number, head: string, reason: string, by: string, now = new Date()): void {
  if (!Number.isSafeInteger(pr) || pr <= 0 || !/^[0-9a-f]{40}$/.test(head) || !reason.trim() || by !== 'CROWN')
    throw new Error('capsule override requires a PR, full head, human reason and CROWN');
  mkdirSync(join(root, 'land-graph'), { recursive: true });
  appendFileSync(ledger(root), JSON.stringify({ pr, head, reason: reason.trim(), by, at: now.toISOString() }) + '\n');
}

export function capsuleRefusal(root: string | undefined, pr: { number: number; head: string; body?: string | null }): string | null {
  if (!pr.body?.includes(statement)) return null;
  if (root && /^[0-9a-f]{40}$/.test(pr.head)) {
    try {
      const lines = readFileSync(ledger(root), 'utf8').split('\n');
      for (const line of lines) {
        try {
          const row = JSON.parse(line);
          if (row.pr === pr.number && row.head === pr.head && row.by === 'CROWN' && typeof row.reason === 'string' && row.reason.trim() && typeof row.at === 'string' && Number.isFinite(Date.parse(row.at))) return null;
        } catch { /* incomplete or malformed record never authorizes */ }
      }
    } catch { /* absent or unreadable ledger never authorizes */ }
  }
  return `Capsule security refusal: ${statement}`;
}
