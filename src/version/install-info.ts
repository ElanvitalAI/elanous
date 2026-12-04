import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

// CLI-LAZY-IMPORT — leaf (was in src/tui/chat/self-health-status.ts): loop trigger facts read it on every `work hq-tool`
// call, which must not load TUI modules. self-health-status re-exports it for the TUI.
/** Installed commit + install time (install.json mtime fallback) of the current install; undefined fields when unreadable. */
export function currentInstallInfo(): { commit?: string; installedAt?: string } {
  const path = join(homedir(), '.local', 'share', 'elanous', 'current', 'install.json');
  const out: { commit?: string; installedAt?: string } = {};
  try {
    const raw: unknown = JSON.parse(readFileSync(path, 'utf8'));
    const parsed = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
    if (typeof parsed.commit === 'string' && /^[0-9a-f]{7,40}$/i.test(parsed.commit)) out.commit = parsed.commit;
    out.installedAt = typeof parsed.installedAt === 'string' ? parsed.installedAt : statSync(path).mtime.toISOString();
  } catch { /* unknown */ }
  return out;
}
