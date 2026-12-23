// BARE-CODEX-NEVER-DEFAULT. S: on 12-23 two `codex exec` probes typed in an agent's shell on minim5 ran on the login of `default`, whose login
// stays on its owner host. Q: every elanous path picks an account by policy, but a bare `codex` reads ~/.codex. A: where `default` may not be
// used, an agent's shell gets a CODEX_HOME that does not exist and whose name says why. codex stops with that name in its error.
// Observation: the error itself. Decision: codexOwnerOnlyRefusal. Recovery: `eln mission run --agent codex` picks an account that may be used.
import { join } from 'node:path';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { codexOwnerOnlyRefusal } from '../kit/resource-facts/codex-account-refusal.js';

const NO_BARE_CODEX = 'bare-codex-is-off-here--use-eln-mission-run--agent-codex';

type Env = Record<string, string | undefined>;

/** The environment of a command an agent runs. A CODEX_HOME that somebody chose stays. */
export function withoutBareCodex<T extends Env>(env: T, refusal: () => string | null = () => codexOwnerOnlyRefusal('default')): T & { CODEX_HOME?: string } {
  if (env.CODEX_HOME) return env;
  let refused: string | null = null;
  try { refused = refusal(); } catch { /* the policy cannot be read: the shell stays as it was */ }
  return refused ? { ...env, CODEX_HOME: join(getElanousConfigDir(), NO_BARE_CODEX) } : env;
}

/** elanous started from such a shell picks its account itself, as if nobody had named a home. */
export function forgetBareCodexHome(env: Env): void {
  if (env.CODEX_HOME?.endsWith(NO_BARE_CODEX)) delete env.CODEX_HOME;
}
