import { join } from 'node:path';
import { userConfigPath as nexusUserConfigPath } from '../nexus/config/paths.js';
import { getElanousConfigDirOverride } from '../elanous-config-dir.js';
import { getTestStateRoot } from '../nexus/paths.js';
import { migrateLegacyXdgUserConfig } from '../storage/legacy-elanous-config-migrate.js';

// Phase 1 (PLAN-config-unification-elanous-root-2026-05-10):
//   XDG_CONFIG_HOME explicit  → legacy XDG path (test isolation + Phase 6 deprecation)
//   else                      → NEXUS canonical helper (~/.elanous/config.json · honors ELANOUS_DAEMON_DIR)
//
// Phase 3 (same PLAN): on first call from a non-XDG environment, migrate
// any legacy ~/.config/elanous/config.json into ~/.elanous/config.json (top-
// level merge · idempotent · legacy → .bak). Subsequent calls short-
// circuit via the once-per-process flag inside the migrate helper.
//
// Phase 6 (same PLAN): emit a one-time stderr warning when the user is
// still relying on XDG_CONFIG_HOME so Linux-fleet / CI users discover
// the new canonical path before a future release drops the back-compat.
let xdgDeprecationWarned = false;
export function __resetXdgDeprecationWarningForTests(): void {
  xdgDeprecationWarned = false;
}
function isInsideBunTest(): boolean {
  return process.argv.some((a) => a.endsWith('.test.ts') || a.endsWith('.test.js'));
}

function emitXdgDeprecationWarningOnce(xdgPath: string): void {
  if (xdgDeprecationWarned) return;
  xdgDeprecationWarned = true;
  if (process.env.ELANOUS_SUPPRESS_XDG_WARNING === '1') return;
  // Test runtimes are silent by default to keep suite output clean. The
  // dedicated assertion test passes ELANOUS_TEST_FORCE_XDG_WARNING=1 to
  // bypass this gate.
  if (isInsideBunTest() && process.env.ELANOUS_TEST_FORCE_XDG_WARNING !== '1') return;
  process.stderr.write(
    `[elanous config] XDG_CONFIG_HOME is set; reading ${xdgPath} (legacy).\n`
    + `  Canonical path is now ~/.elanous/config.json (since 2026-05-10).\n`
    + `  Unset XDG_CONFIG_HOME to migrate · ELANOUS_SUPPRESS_XDG_WARNING=1 to silence.\n`,
  );
}

export function userConfigPath(): string {
  // An explicit CLI override or an isolated root selected by --test or a
  // parent stamp must not be shadowed by legacy XDG from a parent shell.
  // All state roots, including bun test's isolation root, outrank legacy XDG.
  // XDG-only callers have no selected state root (covered by a spawned CLI).
  if (getElanousConfigDirOverride() !== undefined || process.env.ELANOUS_STATE_DIR?.trim() || getTestStateRoot() !== undefined) {
    return nexusUserConfigPath();
  }
  const xdg = process.env.XDG_CONFIG_HOME?.trim();
  if (xdg) {
    const xdgPath = join(xdg, 'elanous', 'config.json');
    emitXdgDeprecationWarningOnce(xdgPath);
    return xdgPath;
  }
  migrateLegacyXdgUserConfig();
  return nexusUserConfigPath();
}
