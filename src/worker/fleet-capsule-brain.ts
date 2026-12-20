import { basename } from 'node:path';
import { normRoot, sameInstanceRoot } from '../instance/resolve.js';

/** The brain names a batch brain receipt sets on a capsule child (workdir env.keep) · the HQ relay pin's two more (WORKER-UNIFY §20). */
export const BRAIN_NAMES = ['ELANOUS_LLM_MODEL', 'ELANOUS_LLM_PROVIDER'] as const;
export const RELAY_PIN_NAMES = ['ELANOUS_BRAIN_RELAY_URL', 'ELANOUS_BRAIN_RELAY_FALLBACK_MODEL'] as const;

// The brain receipt carries the subscription route in the model ref. Use the
// router's installation probe without loading backend policy on ordinary CLI boots.
export function hasLiveCapsuleBrain(env: NodeJS.ProcessEnv, home?: string): boolean {
  if (env.ELANOUS_LLM_PROVIDER === 'grok' && env.ELANOUS_LLM_MODEL?.trim()) {
    const { peekGrokCredential } = require('../grok/credential.js') as typeof import('../grok/credential.js');
    return peekGrokCredential({ home, model: env.ELANOUS_LLM_MODEL })?.kind === 'subscription';
  }
  if (env.ELANOUS_REMOTE_CODEX_ACCESS_ONLY === '1') return true;
  const { parseAcpModelRef, acpBackendInstalled, ACP_LLM_BACKENDS } =
    require('../llm/acp-llm/backends.js') as typeof import('../llm/acp-llm/backends.js');
  const ref = parseAcpModelRef(env.ELANOUS_LLM_MODEL);
  if (ref !== null && acpBackendInstalled(ACP_LLM_BACKENDS[ref.backend])) return true;
  const { parseHqRelayRef } = require('../llm/brain-relay/policy.js') as typeof import('../llm/brain-relay/policy.js');
  return parseHqRelayRef(env.ELANOUS_LLM_MODEL) !== null && Boolean(env.ELANOUS_BRAIN_RELAY_URL?.trim());
}

type CapsuleStage =
  | { stage: 'launch'; env: Record<string, string> }
  | { stage: 'implement'; env: NodeJS.ProcessEnv; configDir: string | undefined; stateDir: string | undefined }
  | { stage: 'boot'; env: NodeJS.ProcessEnv; configDir: string };

/** HQ selects the brain. Only the worker knows its installation and filesystem.
 * Implement restores the derived stamp lost at --config-dir. Boot consumes it
 * and enforces simulation isolation even when the PTY carried a live brain. */
export function capsuleProvenance(input: Extract<CapsuleStage, { stage: 'launch' }>): { env: Record<string, string> };
export function capsuleProvenance(input: Exclude<CapsuleStage, { stage: 'launch' }>): { root: string } | undefined;
export function capsuleProvenance(input: CapsuleStage) {
  if (input.stage === 'launch') {
    const env = { ...input.env };
    delete env.ELANOUS_HARNESS_ENTRANCE;
    delete env.ELANOUS_STATE_DIR;
    delete env.ELANOUS_STATE_DIR_SOURCE;
    return { env };
  }
  const { env, configDir } = input;
  if (env.ELANOUS_HARNESS_ENTRANCE !== 'fleet-child-harness' || !configDir?.trim()) return;
  const root = normRoot(configDir);
  if (basename(root) !== '.elanous-test') return;
  const stamp = (input.stage === 'implement' ? input.stateDir : undefined) ?? env.ELANOUS_STATE_DIR;
  if (!stamp?.trim() || !sameInstanceRoot(normRoot(stamp), root)) return;
  if (input.stage === 'boot' && (env.ELANOUS_STATE_DIR_SOURCE !== 'derived'
    || env.ELANOUS_SIM_UNIVERSE === '1' || env.ELANOUS_UX_SIM_RUN_ID?.trim())) return;
  if (!hasLiveCapsuleBrain(env) && !(input.stage === 'boot' && env.ELANOUS_LLM_MODE === 'real'
    && (require('../oauth/codex-owner-mirror.js') as typeof import('../oauth/codex-owner-mirror.js'))
      .derivedCodexOwnerStorePath())) return;
  return { root };
}
