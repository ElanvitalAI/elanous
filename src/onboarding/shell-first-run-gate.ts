/**
 * HAND-SHELL-NONINTERACTIVE — bare shell & REPL first-run gate.
 *
 * Guarantees:
 *   1. Launching with an explicit provider (`--provider` / `ELANOUS_PROVIDER` / `ELANOUS_LLM_PROVIDER`)
 *      or explicit session (`--resume [id]` / `--continue` / `--session <id>` / resolved `resumeSessionId`)
 *      never drops into first-run web/terminal setup menus (menu count = 0).
 *   2. Inside a seat pane (`ELANOUS_ELS_PANE` / `ELANOUS_TRACK` / `ELANOUS_SEAT`) without a
 *      configured provider or explicit launch arg, fail fast with ONE actionable stderr line
 *      (exit code 2) instead of blocking on an interactive menu.
 *   3. In a non-TTY invocation without a configured provider or explicit launch arg, never show
 *      an interactive menu: fail with ONE line (exit code 2) when `webFirst === false`, or fail
 *      closed with exit code 2 after headless web-first fallback when no provider becomes ready.
 */

export interface LaunchProviderChoice {
  readonly provider?: string;
  readonly model?: string;
}

export interface ShellFirstRunGateInput {
  readonly needsFirstRun: boolean;
  readonly alreadyChats: boolean;
  readonly explicitProvider?: string;
  readonly explicitSession: boolean;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly isTTY: boolean;
  readonly webFirst: boolean;
  readonly locale?: 'ko' | 'en';
}

export type ShellFirstRunGateDecision =
  | {
    readonly action: 'skip';
    readonly reason: 'already-ready' | 'explicit-provider' | 'explicit-session';
  }
  | {
    readonly action: 'fail-one-line';
    readonly reason: 'seat-pane-unconfigured' | 'non-tty-unconfigured';
    readonly exitCode: 2;
    readonly line: string;
  }
  | {
    readonly action: 'run-first-run';
    readonly reason: 'interactive-first-run' | 'non-tty-web-first';
    readonly failExitCodeOnUnready?: 2;
  };

/** Resolve an explicit launch provider from CLI flags first, then env (`ELANOUS_PROVIDER` / `ELANOUS_LLM_PROVIDER`). */
export function resolveLaunchProvider(
  flagProvider: string | undefined,
  flagModel: string | undefined,
  env: Readonly<Record<string, string | undefined>>,
): LaunchProviderChoice {
  const cliProvider = flagProvider?.trim();
  if (cliProvider) {
    const cliModel = flagModel?.trim();
    return { provider: cliProvider, ...(cliModel ? { model: cliModel } : {}) };
  }
  const envProvider = env.ELANOUS_PROVIDER?.trim() || env.ELANOUS_LLM_PROVIDER?.trim();
  if (envProvider && envProvider.toLowerCase() !== 'auto') {
    const envModel = env.ELANOUS_MODEL?.trim() || env.ELANOUS_LLM_MODEL?.trim();
    return { provider: envProvider, ...(envModel ? { model: envModel } : {}) };
  }
  return {};
}

/** True when this process runs inside a managed seat pane (els pane or seat track/identity env). */
export function isSeatPaneEnv(env: Readonly<Record<string, string | undefined>>): boolean {
  return Boolean(
    env.ELANOUS_ELS_PANE?.trim()
    || env.ELANOUS_TRACK?.trim()
    || env.ELANOUS_SEAT?.trim(),
  );
}

/** Single-line non-interactive failure diagnostic (never multi-line, never an interactive menu). */
export function shellUnconfiguredOneLine(reason: 'seat-pane-unconfigured' | 'non-tty-unconfigured', locale: 'ko' | 'en' = 'en'): string {
  if (locale === 'ko') {
    return reason === 'seat-pane-unconfigured'
      ? 'elanous: 자리 pane 에 설정된 LLM 이 없습니다 — --provider <name> 으로 기동하거나 `elanous setup llm` 을 실행하세요.'
      : 'elanous: 비TTY 기동에 설정된 LLM 이 없습니다 — --provider <name> 으로 기동하거나 `elanous setup llm` 을 실행하세요.';
  }
  return reason === 'seat-pane-unconfigured'
    ? 'elanous: seat pane has no configured LLM — launch with --provider <name> or run `elanous setup llm`.'
    : 'elanous: non-TTY launch has no configured LLM — launch with --provider <name> or run `elanous setup llm`.';
}

/** Pure decision table for the bare shell and REPL first-run gate. */
export function decideShellFirstRunGate(input: ShellFirstRunGateInput): ShellFirstRunGateDecision {
  if (!input.needsFirstRun) return { action: 'skip', reason: 'already-ready' };
  if (input.explicitProvider?.trim()) return { action: 'skip', reason: 'explicit-provider' };
  if (input.explicitSession) return { action: 'skip', reason: 'explicit-session' };

  const locale = input.locale ?? 'en';
  if (isSeatPaneEnv(input.env) && !input.alreadyChats) {
    return {
      action: 'fail-one-line',
      reason: 'seat-pane-unconfigured',
      exitCode: 2,
      line: shellUnconfiguredOneLine('seat-pane-unconfigured', locale),
    };
  }
  if (!input.isTTY && !input.alreadyChats) {
    if (!input.webFirst) {
      return {
        action: 'fail-one-line',
        reason: 'non-tty-unconfigured',
        exitCode: 2,
        line: shellUnconfiguredOneLine('non-tty-unconfigured', locale),
      };
    }
    return { action: 'run-first-run', reason: 'non-tty-web-first', failExitCodeOnUnready: 2 };
  }
  return { action: 'run-first-run', reason: 'interactive-first-run' };
}
