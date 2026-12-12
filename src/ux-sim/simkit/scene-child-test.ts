// SIM-HARNESS-CONFIG-ENV — how a sim scene runs a focused `bun test` as its child.
//
// S: some scenes prove a claim by running one focused test file as a child process (DESIGN-THEME-TOKENS-3 ·
//    DESIGN-THEME-TOKENS-UNIVERSE · CHILD-HARNESS-BG-SUBAGENT-WAIT · TURN-OUTCOME-TESTS).
// C: they spawned `bun` by PATH lookup with the run's isolation env. On the HQ the first `bun` on PATH is the
//    heavy-offload shim, so the child went to `eln offload run` (the installed CLI) instead of this universe:
//      · the CLI prints «ELANOUS_CONFIG_DIR 는 읽지 않습니다» — the isolation env still carries ELANOUS_CONFIG_DIR,
//        which no CLI reads since config-dir-unify (config follows ELANOUS_STATE_DIR · src/elanous-config-dir.ts §4d);
//      · the offload desk runs it on another host at a worktree snapshot, outside the sim's sandbox and ports, and
//        refuses the same command at the same snapshot after a few seeds (runaway inspector · rc 75).
//    The same test run directly passed — the scenes went 0/5 on the harness, not on the product.
// A: a scene child test runs with the bun that runs the scene (`process.execPath` — never the PATH shim), in the
//    run's own isolation, and its env drops ELANOUS_CONFIG_DIR so config resolves from the run's ELANOUS_STATE_DIR
//    exactly as every CLI child does. The config-dir guard is unchanged; nothing here sets `--config-dir`.
import { SIMKIT_ENV } from './isolation.js';

/** argv for a focused child test: the running bun + `test` + the caller's args. */
export function sceneChildTestCommand(args: readonly string[]): string[] {
  return [process.execPath, 'test', ...args];
}

/** Env for a focused child test: the scene's env (the run's isolation — state root · TMPDIR · ports) without ELANOUS_CONFIG_DIR. */
export function sceneChildTestEnv(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined || key === SIMKIT_ENV.configDir) continue;
    out[key] = value;
  }
  return out;
}
