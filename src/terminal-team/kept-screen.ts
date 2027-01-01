// TERMINAL-TEAM — the last text of a member's terminal, for the tile that comes back after Elanous was started again: the program is gone
// and nothing starts by itself, so the person sees what stood there and opens it again if he wants. Only for terminals of a team. It goes when
// the terminal is closed, and after `keep_screen_days` in any case: a terminal that nobody ever closes keeps no text for ever.
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { redactSecretText } from '../debug/secret-redaction.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { TEAM_POLICY } from './policy.js';

/** Not in the folder of the team: that one is read by its members. */
const file = (terminalId: string, root: string): string | null => (/^split-[a-z0-9]+$/u.test(terminalId) ? join(root, 'terminal-team-screens', `${terminalId}.txt`) : null);

const looked = new Map<string, number>();
/** Removes the texts that are too old; at most once an hour. A terminal that still works writes its text again and stays young. */
function endOld(root: string, now: number): void {
  if (now - (looked.get(root) ?? 0) < 3_600_000) return; // not-policy: how often it looks; the age itself is the policy
  looked.set(root, now);
  const dir = join(root, 'terminal-team-screens');
  let names: string[] = [];
  try { names = readdirSync(dir); } catch { return; } // nothing was ever kept
  for (const name of names.filter((one) => one.endsWith('.txt'))) {
    try { if (now - statSync(join(dir, name)).mtimeMs > TEAM_POLICY.keep_screen_days * 86_400_000) rmSync(join(dir, name), { force: true }); } catch { /* it has just gone */ }
  }
}

export function keepScreen(terminalId: string, rows: readonly string[], root = effectiveInstanceRoot()): void {
  const at = file(terminalId, root);
  if (!at) return;
  try {
    endOld(root, Date.now());
    mkdirSync(join(root, 'terminal-team-screens'), { recursive: true, mode: 0o700 });
    writeFileSync(at, redactSecretText(rows.map((row) => row.trimEnd()).join('\n').trim()), { mode: 0o600 });
  } catch { /* the text is a help to look; the team goes on */ }
}
/** '' = nothing was kept. */
export function keptScreen(terminalId: string, root = effectiveInstanceRoot(), now = Date.now()): string {
  endOld(root, now);
  const at = file(terminalId, root);
  try { return at ? readFileSync(at, 'utf8') : ''; } catch { return ''; }
}
export function forgetScreen(terminalId: string, root = effectiveInstanceRoot()): void {
  const at = file(terminalId, root);
  if (at) rmSync(at, { force: true });
}
