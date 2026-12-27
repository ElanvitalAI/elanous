import type { LLMProvider } from '../llm.js';
import { basename, join } from 'node:path';
import { PAID_FALLBACK_ENV } from '../kit/resource-facts/paid-fallback-env.js';
import { normRoot, sameInstanceRoot, prodInstanceRoot } from '../instance/resolve.js';

/** The brain names a batch brain receipt sets on a capsule child (workdir env.keep) · the HQ relay pin's two more (WORKER-UNIFY §20). */
export const BRAIN_NAMES = ['ELANOUS_LLM_MODEL', 'ELANOUS_LLM_PROVIDER'] as const;
export const RELAY_PIN_NAMES = ['ELANOUS_BRAIN_RELAY_URL', 'ELANOUS_BRAIN_RELAY_FALLBACK_MODEL'] as const;

// The brain receipt carries the subscription route in the model ref. Use the
// router's installation probe without loading backend policy on ordinary CLI boots.
export function hasLiveCapsuleBrain(env: Record<string, string | undefined>, home?: string): boolean {
  const { parseAcpModelRef, acpBackendInstalled, ACP_LLM_BACKENDS } =
    require('../llm/acp-llm/backends.js') as typeof import('../llm/acp-llm/backends.js');
  const ref = parseAcpModelRef(env.ELANOUS_LLM_MODEL);
  if (ref !== null && acpBackendInstalled(ACP_LLM_BACKENDS[ref.backend])) return true;
  const { parseHqRelayRef } = require('../llm/brain-relay/policy.js') as typeof import('../llm/brain-relay/policy.js');
  if (parseHqRelayRef(env.ELANOUS_LLM_MODEL) !== null) return Boolean(env.ELANOUS_BRAIN_RELAY_URL?.trim());
  if (env.ELANOUS_LLM_PROVIDER === 'grok' && env.ELANOUS_LLM_MODEL?.trim()) {
    const { peekGrokCredential } = require('../grok/credential.js') as typeof import('../grok/credential.js');
    return peekGrokCredential({ home, model: env.ELANOUS_LLM_MODEL })?.kind === 'subscription';
  }
  try {
    if (env.ELANOUS_LLM_PROVIDER === 'openai-codex' && env.ELANOUS_REMOTE_CODEX_ACCESS_ONLY === '1') {
      const { readCodexOwnerMirrorForRun } = require('../oauth/codex.js') as typeof import('../oauth/codex.js');
      const { CODEX_OWNER_MIRROR_RELATIVE_PATH, codexOwnerMirrorAuthPath } =
        require('../oauth/codex-owner-mirror.js') as typeof import('../oauth/codex-owner-mirror.js');
      // Implement checks before restoring its derived stamp. Validate the host mirror itself,
      // never treat the access-only policy flag as proof of a credential.
      readCodexOwnerMirrorForRun(env.CODEX_HOME || env.ELANOUS_REMOTE_CODEX_MIRROR_PATH
        ? codexOwnerMirrorAuthPath() : join(prodInstanceRoot(), CODEX_OWNER_MIRROR_RELATIVE_PATH));
      return true;
    }
  } catch { return false; }
  // Catalog API brains use the same host lease/cache as the supply ping. A
  // model/provider stamp alone is insufficient: missing or expired keys fail closed.
  const { loadLlmCatalog } = require('../kit/resource-facts/llm-catalog.js') as typeof import('../kit/resource-facts/llm-catalog.js');
  const apiRoute = loadLlmCatalog().models.flatMap(model => model.routes).some(route =>
    route.channel === 'api' && route.provider === env.ELANOUS_LLM_PROVIDER
    && (route.model === env.ELANOUS_LLM_MODEL || route.modelId === env.ELANOUS_LLM_MODEL));
  if (apiRoute && env.ELANOUS_LLM_PROVIDER === 'glm') {
    // GLM's running provider uses the Z.ai coding-plan key, not the catalog's ZHIPU key.
    const { zaiStandsBy } = require('../llm/zai-coding-plan.js') as typeof import('../llm/zai-coding-plan.js');
    return zaiStandsBy();
  }
  if (apiRoute) {
    const { providerEnvKey } = require('../llm/provider-credentials.js') as typeof import('../llm/provider-credentials.js');
    const key = providerEnvKey(env.ELANOUS_LLM_PROVIDER);
    if (key) {
      const { keyFromCacheOrEnv } = require('../config.js') as typeof import('../config.js');
      // GLM's Z.ai coding-plan client reads ZAI_API_KEY, while the catalog also
      // identifies the legacy Zhipu API key. Either credential can boot the route.
      return Boolean(keyFromCacheOrEnv(key) || (env.ELANOUS_LLM_PROVIDER === 'glm' && keyFromCacheOrEnv('ZAI_API_KEY')));
    }
  }
  try {
    const { loadMix } = require('../kit/resource-facts/llm-mix.js') as typeof import('../kit/resource-facts/llm-mix.js');
    const { resolveBrain } = require('../kit/brain-supply/live.js') as typeof import('../kit/brain-supply/live.js');
    const { getUserConfig } = require('../user-config.js') as typeof import('../user-config.js');
    const { getProviderForConfig } = require('../llm.js') as typeof import('../llm.js');
    const mix = loadMix().policy;
    const names = new Set(Object.values(mix?.mix ?? {}).flatMap(row =>
      Object.values(row).flatMap(weights => Object.keys(weights ?? {}))));
    const { loadLlmAccountPack } = require('../kit/resource-facts/llm-accounts.js') as typeof import('../kit/resource-facts/llm-accounts.js');
    const accounts = Object.values(loadLlmAccountPack().pack?.handModels?.models ?? {});
    const brain = [...[...names].map(name => resolveBrain(name)), ...accounts].find(b => b
      && b.model === env.ELANOUS_LLM_MODEL && b.provider === env.ELANOUS_LLM_PROVIDER);
    if (!brain?.provider) return false;
    const cfg = getUserConfig();
    const provider = getProviderForConfig({ ...cfg, llm: { ...cfg.llm,
      provider: brain.provider as typeof cfg.llm.provider, model: brain.model,
      ...(cfg.llm.provider !== brain.provider ? { apiKey: undefined, baseUrl: undefined } : {}),
    } }, brain.model);
    return provider.name === brain.provider && provider.available();
  } catch { return false; }
}

/** The batch's brain receipt rides the body's env. FLEET-CHILD-RELAY-PIN-LOST: a receipt that IS the HQ relay pin (hq:<backend>) carries
 *  its relay URL and fallback brain down whole (an address and a model id, never a credential — the token is the key-cache lease) · any
 *  other receipt keeps the two brain names only (a relay URL the body inherited is left as it was).
 *  GIVEN-BRAIN-NEVER-PAYS: the brain on the receipt is the one this body may use. It never moves to a paid one by itself, whichever door sent it. */
export function rideBrain(env: Record<string, string>, brainEnv: Record<string, unknown>): void {
  const { parseHqRelayRef } = require('../llm/brain-relay/policy.js') as typeof import('../llm/brain-relay/policy.js');
  const relayed = typeof brainEnv.ELANOUS_LLM_MODEL === 'string' && parseHqRelayRef(brainEnv.ELANOUS_LLM_MODEL.trim()) !== null;
  for (const k of relayed ? [...BRAIN_NAMES, ...RELAY_PIN_NAMES] : BRAIN_NAMES) {
    const v = brainEnv[k];
    if (typeof v === 'string' && v.trim()) env[k] = v; else delete env[k];
  }
  if (relayed && typeof brainEnv.ELANOUS_BRAIN_RELAY_TOKEN === 'string' && brainEnv.ELANOUS_BRAIN_RELAY_TOKEN.startsWith('ebp_'))
    env.ELANOUS_BRAIN_RELAY_TOKEN = brainEnv.ELANOUS_BRAIN_RELAY_TOKEN;
  env[PAID_FALLBACK_ENV] = '0';
}

/** Why this model and this provider cannot be one brain, or null. A route ref (hq:claude, agy:...) names its own provider, so a second name
 *  beside it is left over from another brain; any other model must be one the named provider serves. Asked before every body starts. */
export function brainPairRefusal(env: Readonly<Record<string, string | undefined>>): string | null {
  const model = env.ELANOUS_LLM_MODEL?.trim(), name = env.ELANOUS_LLM_PROVIDER?.trim();
  if (!model || !name) return null;
  const { parseAcpModelRef } = require('../llm/acp-llm/backends.js') as typeof import('../llm/acp-llm/backends.js');
  const { parseHqRelayRef } = require('../llm/brain-relay/policy.js') as typeof import('../llm/brain-relay/policy.js');
  if (parseHqRelayRef(model) || parseAcpModelRef(model)) return null; // a route of its own: askedBrain leaves the provider beside it unused
  const { PROVIDERS, isModelCompatible } = require('../llm.js') as typeof import('../llm.js');
  const provider = PROVIDERS[name];
  if (!provider) return `${model} asked for the unknown provider ${name}`;
  return isModelCompatible(provider.name, model) ? null : `${model} cannot run on ${name}`;
}

/** The model AND the provider a subagent body must think with. A child process reads both names from its own env; a subagent shares this
 *  process, whose own provider would win: 12-22 on a spot, two goals asked for grok, passed the grok ping and then ran on codex. The
 *  provider follows the same rule as that ping. A brain this process cannot run is refused — never swapped for the one it has. */
export function askedBrain(env: Readonly<Record<string, string | undefined>>): { model?: string; provider?: LLMProvider } {
  const model = env.ELANOUS_LLM_MODEL?.trim();
  if (!model) return {};
  const { parseHqRelayRef } = require('../llm/brain-relay/policy.js') as typeof import('../llm/brain-relay/policy.js');
  const ref = parseHqRelayRef(model), token = env.ELANOUS_BRAIN_RELAY_TOKEN;
  if (ref && token?.startsWith('ebp_')) {
    const url = env.ELANOUS_BRAIN_RELAY_URL;
    if (!url) throw new Error('brain: paid relay address is missing');
    const { makeHqRelayProvider } = require('../llm/brain-relay/client.js') as typeof import('../llm/brain-relay/client.js');
    const capsule = `paid:${crypto.randomUUID()}`;
    return { model, provider: makeHqRelayProvider(ref.backend, { url: () => url, token: () => token, capsuleBase: () => capsule, paidOnly: true }) };
  }
  // `hq:…` and `agy:…` are routes of their own: the provider named beside a relay pin is its fallback's, and must not take the turn over.
  const { acpLlmProviderForModel } = require('../llm/acp-llm/route.js') as typeof import('../llm/acp-llm/route.js');
  if (acpLlmProviderForModel(model)) return { model };
  const refusal = brainPairRefusal(env);
  if (refusal) throw new Error(`brain: ${refusal}`);
  const { resolveBrain } = require('../kit/brain-supply/live.js') as typeof import('../kit/brain-supply/live.js');
  const { PROVIDERS } = require('../llm.js') as typeof import('../llm.js');
  const { resolveAgentModel } = require('../agent/runner.js') as typeof import('../agent/runner.js');
  const name = env.ELANOUS_LLM_PROVIDER?.trim() || resolveBrain(model)?.provider, provider = name ? PROVIDERS[name] : undefined;
  if (name && !provider) throw new Error(`brain: ${model} asked for the unknown provider ${name}`);
  const { reason } = resolveAgentModel(model, provider ? { currentProviderName: () => provider.name } : {});
  if (reason === 'incompatible-provider' || reason === 'provider-unknown') throw new Error(`brain: ${model} cannot run on ${name ?? 'this host'} (${reason})`);
  return { model, ...(provider ? { provider } : {}) };
}

/** A production dispatch may isolate its state, but must never execute a simulated brain. */
export function requireLiveCapsuleBrain(env: Record<string, string | undefined>): void {
  if (env.ELANOUS_CAPSULE_PROD_DISPATCH !== '1') return;
  // CAPSULE-DEATH-REASON: a relay brain without its address is the supply's fault, not a missing login — say which.
  const { parseHqRelayRef } = require('../llm/brain-relay/policy.js') as typeof import('../llm/brain-relay/policy.js');
  if (parseHqRelayRef(env.ELANOUS_LLM_MODEL) !== null && !env.ELANOUS_BRAIN_RELAY_URL?.trim())
    throw Object.assign(new Error(`brain: relay URL missing for ${env.ELANOUS_LLM_MODEL}`), { class: 'brain' });
  if (env.ELANOUS_LLM_MODE === 'fake' || env.ELANOUS_TEST_FAKE_LLM === '1'
    || env.ELANOUS_SIM_UNIVERSE === '1' || env.ELANOUS_UX_SIM_RUN_ID?.trim()
    || !hasLiveCapsuleBrain(env)) {
    const { LIVE_CAPSULE_BRAIN_REFUSAL } = require('../self-implement/implement-budget.js') as typeof import('../self-implement/implement-budget.js');
    throw Object.assign(new Error(`brain: ${LIVE_CAPSULE_BRAIN_REFUSAL}`), { class: 'brain' });
  }
}

/** The refusal a dispatched subagent batch reports when its process would think with the fake brain: nothing was measured. */
export const FAKE_BRAIN_REFUSAL = 'no-measure: fake brain in a test universe';
export function fakeBrainBatch(kind: string, env: Readonly<Record<string, string | undefined>>): boolean {
  return kind === 'subagent' && env.ELANOUS_REMOTE_UNIVERSE === 'test' && env.ELANOUS_LLM_MODE === 'fake';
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
  if (env.ELANOUS_SIM_UNIVERSE === '1' || env.ELANOUS_UX_SIM_RUN_ID?.trim()) return;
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
