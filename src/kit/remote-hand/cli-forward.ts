// REMOTE-HAND-HQ-STATE (H3) — the installed `eln` itself hands federation commands of a remote hand to its HQ wrapper.
//
// Live 11-30 (a remote host): `~/.zshenv` puts ~/.local/share/elanous/bin first on PATH for EVERY zsh (`zsh -c` · `zsh -lc` ·
// a codex shell), so behind the tab's `PATH=<seat>/.hq-bin:…` a nested zsh resolved `eln` to the real binary — `eln work next`,
// `eln msg post` ran on the remote host's own stores. Only `bash -c` kept the wrapper. Here the real binary checks the hand's
// mark (ELANOUS_HQ_ELN · set by the remote tab command) and execs the wrapper for the same four words the wrapper forwards.
// No loop: the wrapper ssh-es to HQ (no ELANOUS_HQ_ELN there · ELANOUS_REMOTE_HOST set) and its other words exec the real eln
// with ELANOUS_HQ_FORWARDED=1. An isolated universe (a leading --test/--config-dir flag · a state/config stamp) stays local.
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { RemoteHandEnv } from './hq-ledger.js';

/** The words a remote hand's wrapper sends to HQ (src/kit/remote-hand remoteHandWrapper). */
export const HQ_FEDERATION_WORDS: ReadonlySet<string> = new Set(['msg', 'work', 'release', 'checklist']);

/** A state/config stamp that names another universe than this HOME's `~/.elanous` (pure). */
function isolatedStamp(env: RemoteHandEnv, home: string): boolean {
  const prod = resolve(join(home, '.elanous'));
  return [env.ELANOUS_CONFIG_DIR, env.ELANOUS_STATE_DIR].some((v) => v?.trim() && resolve(v.trim().replace(/\/+$/, '')) !== prod);
}

/** argv (after the script) → the wrapper argv to exec, or null to run here (pure · home = this process's HOME). */
export function remoteHandCliForward(args: readonly string[], env: RemoteHandEnv, home: string = env.HOME?.trim() || homedir()): string[] | null {
  const hq = env.ELANOUS_HQ_ELN?.trim();
  if (!hq || env.ELANOUS_REMOTE_HOST?.trim() || env.ELANOUS_HQ_FORWARDED === '1') return null;
  if (isolatedStamp(env, home)) return null;
  if (!HQ_FEDERATION_WORDS.has(args[0] ?? '')) return null;
  return [hq, ...args];
}

/** Exec the wrapper in place of this process (stdio shared) → its exit code. */
export function runRemoteHandCliForward(argv: readonly string[]): number {
  const { spawnSync } = require('node:child_process') as typeof import('node:child_process');
  const r = spawnSync(argv[0]!, argv.slice(1), { stdio: 'inherit', env: { ...process.env, ELANOUS_HQ_FORWARDED: '1' } });
  if (r.error) { process.stderr.write(`eln: remote hand HQ wrapper ${argv[0]} failed: ${r.error.message} — nothing ran on this host\n`); return 1; }
  return r.status ?? 1;
}
