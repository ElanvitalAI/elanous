import { debug } from '../debug/log.js';
import { needsFirstRun, needsOnboarding } from '../onboarding.js';
import type { UserConfig } from '../user-config/types.js';
import type { FirstRunDeps, runFirstRun } from './first-run.js';
import { isTestUniverseFakeProviderName } from '../ux-sim/fake-llm.js';
import { UNATTENDED_SETUP_COMMAND } from './entry-hints.js';

export interface FirstChatGateDeps {
  isTTY: boolean;
  runFirstRun: (deps: FirstRunDeps) => ReturnType<typeof runFirstRun>;
  runInteractive: () => Promise<boolean>;
  print: (line: string) => void;
}

/** Use the same resolver as a CLI turn before asking the user to set up a provider. */
export async function cliChatProviderAvailable(cfg: UserConfig): Promise<boolean> {
  const { getProviderForConfigAsync, NoLlmProviderAvailableError } = await import('../llm.js');
  try {
    const provider = await getProviderForConfigAsync(cfg);
    return !isTestUniverseFakeProviderName(provider.name) && provider.available();
  } catch (error) {
    if (error instanceof NoLlmProviderAvailableError) return false;
    debug.log('onboarding.first-chat', 'provider-unavailable', { provider: cfg.llm.provider });
    return false;
  }
}

export async function firstChatGate(cfg: UserConfig, deps: FirstChatGateDeps): Promise<'continue' | 'stop'> {
  const decide = (decision: 'continue' | 'stop', outcome: string): 'continue' | 'stop' => {
    debug.log('onboarding.first-chat', decision, { isTTY: deps.isTTY, outcome });
    return decision;
  };
  if (!needsOnboarding(cfg)) return decide('continue', 'completed');
  if (await cliChatProviderAvailable(cfg)) return decide('continue', 'provider-available');
  if (deps.isTTY) {
    return decide(await deps.runInteractive() ? 'continue' : 'stop', 'interactive');
  }
  // This gate decides whether the chat can run without an LLM. `needsFirstRun`
  // also keeps the CLI's web-first setup available until detailed onboarding
  // completes, so a ready provider must bypass this chat-only gate.
  if (cfg.onboarding.ready === true || !needsFirstRun(cfg)) return decide('continue', 'already-ready');
  const result = await deps.runFirstRun({ config: cfg, isTTY: false, print: () => {} });
  if (result.outcome === 'ready') return decide('continue', result.outcome);
  deps.print(`Set up a provider with elanous setup llm (or ${UNATTENDED_SETUP_COMMAND}).`);
  process.exitCode = 2;
  return decide('stop', result.outcome);
}
