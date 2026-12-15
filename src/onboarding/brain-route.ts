// DESKTOP-CODE-BRAIN-PROVIDER (P0 · 12-11 01:4x Windows 11 integration build): a code / key reached the vault (hub ✓ via code ·
// OpenRouter ✓ vault) but Continue fell back to needs-brain — `llm.provider=openai-codex` (the first-run default) stayed selected,
// with no Codex login on this PC, so the decision never looked at the OpenRouter key. A key is a brain only when the configured
// provider can use it.
//
// Rule (both writers below): the configured provider keeps the brain while it has a usable route (a person's own choice is never
// overridden); when it has none, the brain points at the provider the key / code gave — `llm.provider` set to it, the old
// provider's model ⊕ config key ⊕ role pins dropped so that provider's own default model (llm catalog) is used.
//   · `pointBrainAt` — right after `eln ai key` / a code stores the key (brain-setup.ts · ai-connect-cli.ts)
//   · `healBrainRoute` — at daemon boot, after the vault keys are loaded: the first ai-connect.yaml key row (policy order) whose
//     key is present now — so a PC that already holds the key (today's Windows box) heals with one restart.
//
// 세 얼굴: 관측 = the returned detail (never a key · debug `nexus.boot brain-route`) · 판단 근거 = resolveUsableLlm on the current
// config (the runtime's own selector) ⊕ ai-connect.yaml row order / 수복과 인계 = a person's usable route is left as it is · a
// provider with no usable route anywhere stays in setup mode (setup says what is missing).
import type { UserConfig } from '../user-config/types.js';
import type { UsableLlm } from '../llm/usable-llm.js';

export interface BrainRouteDeps {
  config(): UserConfig;
  usable(config: UserConfig): UsableLlm;
  save(config: UserConfig): void;
  /** Does this model belong to this provider (llm.ts isModelCompatible)? A model that fits is kept (a person's pick). Absent = never. */
  modelFits?(provider: string, model: string): boolean;
}
export interface BrainRouteResult { changed: boolean; provider: string; detail: string }

const usableSafe = (deps: BrainRouteDeps, cfg: UserConfig): boolean => { try { return deps.usable(cfg).usable; } catch { return false; } };

/** Point the brain at `provider` unless the configured provider already has a usable route. A config `llm.apiKey` is the person's
 *  own choice and is never removed here (a key cannot be told dead without calling the provider — review #45172 r3 data-loss). */
export function pointBrainAt(provider: string, deps: BrainRouteDeps, _opts: { newKey?: boolean } = {}): BrainRouteResult {
  const cfg = deps.config();
  const current = String(cfg.llm.provider ?? 'auto');
  if (usableSafe(deps, cfg)) {
    return current === provider ? { changed: false, provider, detail: `Elanous brain uses ${provider}` }
      : { changed: false, provider: current, detail: `Elanous brain keeps ${current} (it works) — ${provider} is ready too` };
  }
  const { model, apiKey: _apiKey, ...llmRest } = cfg.llm as UserConfig['llm'] & { model?: string; apiKey?: string };
  const keepModel = !!model && !!deps.modelFits?.(provider, model);
  if (current === provider) {
    // already this provider but no route (review #45172): a model of another provider (which would route the call elsewhere) is
    // taken off — a model that fits this provider (the person's pick) and the role pins stay
    if (!model || keepModel) return { changed: false, provider, detail: `Elanous brain uses ${provider} — no key for it here yet` };
    const next = { ...cfg, llm: { ...llmRest, provider: provider as UserConfig['llm']['provider'] } };
    deps.save(next);
    return { changed: true, provider, detail: `Elanous brain uses ${provider} — a model of another provider was cleared${usableSafe(deps, next) ? '' : ' · no key for it here yet'}` };
  }
  // another provider with no route here: its model ⊕ config key ⊕ role pins to it are taken off
  const roleLlm = cfg.roleLlm
    ? Object.fromEntries(Object.entries(cfg.roleLlm).filter(([, v]) => !v || (v as { provider?: string }).provider !== current)) as UserConfig['roleLlm']
    : cfg.roleLlm;
  const next: UserConfig = { ...cfg, llm: { ...llmRest, provider: provider as UserConfig['llm']['provider'], ...(keepModel ? { model } : {}) }, ...(roleLlm !== undefined ? { roleLlm } : {}) };
  deps.save(next);
  // checked after the change (the runtime's own decision): «usable» now, or after the restart that loads the vault key
  return { changed: true, provider, detail: `Elanous brain now uses ${provider} (${current} had no sign-in or key here)${usableSafe(deps, next) ? '' : ' — ready after the next restart'}` };
}

/** At boot: no usable route for the configured provider ⊕ a key row's key present → point the brain at that row's provider. */
export function healBrainRoute(rows: ReadonlyArray<{ keyEnv: string; keyProvider: string }>, env: NodeJS.ProcessEnv, deps: BrainRouteDeps): BrainRouteResult | null {
  const cfg = deps.config();
  if (usableSafe(deps, cfg)) return null;
  // policy order: the first row whose key is present AND whose provider is usable with it (the runtime's own decision — no second rule)
  const row = rows.find((r) => !!env[r.keyEnv]?.trim()
    && usableSafe(deps, { ...cfg, llm: { ...cfg.llm, provider: r.keyProvider as UserConfig['llm']['provider'], model: undefined, apiKey: undefined } }));
  if (!row) return null;
  return pointBrainAt(row.keyProvider, deps);
}

/** The live config: the runtime's selector ⊕ the config file (save ⊕ reload, like `eln llm detect --apply`). */
export async function liveBrainRouteDeps(): Promise<BrainRouteDeps> {
  const { getUserConfig, reloadUserConfig, saveUserConfig, userConfigPath } = await import('../user-config.js');
  const { resolveUsableLlm } = await import('../llm/usable-llm.js');
  const { isModelCompatible } = await import('../llm.js');
  return {
    modelFits: (provider, model) => isModelCompatible(provider, model),
    config: () => getUserConfig(),
    usable: (config) => resolveUsableLlm({ config }),
    save: (config) => { const path = userConfigPath(); saveUserConfig(config, path); reloadUserConfig(path); },
  };
}

/** ONE brain judgment for every process that asks «is there a brain?» — the daemon at boot and the CLI commands that judge it
 *  (`eln setup` · `eln doctor` · `eln ai`): the vault keys of the ai-connect.yaml rows into this process's environment (the same
 *  source the list's ✓ reads), then the route healed. Never logs a value. */
export async function loadBrainKeys(env: NodeJS.ProcessEnv = process.env, deps?: { vault: import('../nexus/boot-vault-keys.js').VaultKeyDeps; route: BrainRouteDeps }): Promise<{ filled: string[]; healed: BrainRouteResult | null }> {
  const { hydrateEnvFromVault, liveVaultKeyDeps } = await import('../nexus/boot-vault-keys.js');
  const { loadAiConnectPolicy } = await import('./ai-connect.js');
  const filled = await hydrateEnvFromVault(deps?.vault ?? await liveVaultKeyDeps(), env);
  let healed: BrainRouteResult | null = null;
  try { healed = healBrainRoute(loadAiConnectPolicy().providers, env, deps?.route ?? await liveBrainRouteDeps()); } catch { healed = null; }
  return { filled, healed };
}
