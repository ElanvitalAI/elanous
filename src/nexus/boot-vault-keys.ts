// DESKTOP-HUB-KEY-NOT-BRAIN (P0 · 12-10 22:5x Windows 11 zero-base): «Connect your AI › Enter key» (`eln ai key`) and a special
// code (brain-setup.ts) save the provider key in the vault — but the daemon read provider keys only from its environment and the
// key cache (`hydrateEnvFromKeyCache`), so its brain never saw them: /v1/health stayed setupMode with «LLM provider» missing and
// the first chat never came. At boot the daemon now also loads the vault value of each key row of ai-connect.yaml (`key_env` —
// the same rows the hub writes; no name list here) when neither the environment nor the key cache has one.
//
// 세 얼굴: 관측 = the names filled (never a value · debug `nexus.boot env-keys-from-vault`) · 판단 근거 = ai-connect.yaml key rows ⊕
// what env/cache already hold (they win) / 수복과 인계 = a vault that cannot be read leaves the boot as before (setup mode says what
// is missing) — the boot never dies on it.

export interface VaultKeyDeps {
  /** ai-connect.yaml key rows' `key_env` names. */
  names(): readonly string[];
  vaultGet(id: string): Promise<string | undefined>;
  /** Vault ids (names only) — a key saved as `<KEY_ENV>_2` (a second account · `eln ai key`) counts as that row, the same match the
   *  «Connect your AI» list uses (ai-connect.ts keyIdMatches). Absent = the exact name only. */
  vaultIds?(): Promise<string[]>;
  /** Same-row match (ai-connect.ts keyIdMatches). */
  matches?(id: string, keyEnv: string): boolean;
}

/** The names each environment got from the vault, noted when they are put there: a vault key is not the person's own variable.
 *  Only names are kept, in this process: no value and no fingerprint of a value leaves it. */
const filledFromVault = new WeakMap<object, Set<string>>();

/** This environment without what Elanous put there from the vault — what the person set. By the note, never by comparing values. */
export function withoutVaultKeys(env: Readonly<Record<string, string | undefined>> = process.env): Record<string, string | undefined> {
  const ours = filledFromVault.get(env);
  return Object.fromEntries(Object.entries(env).filter(([name]) => !ours?.has(name)));
}

/** A copy of the environment made elsewhere (a login shell's printenv inherits this process's vault keys) without the keys this
 *  process loaded from the vault: a name is dropped only while the copy still holds the very value loaded here (compared in
 *  memory), so a person's own export of the same name stays. */
export function withoutInheritedVaultKeys(copy: Readonly<Record<string, string>>, source: Readonly<Record<string, string | undefined>> = process.env): Record<string, string> {
  const ours = filledFromVault.get(source);
  if (!ours?.size) return { ...copy };
  return Object.fromEntries(Object.entries(copy).filter(([name, value]) => !(ours.has(name) && source[name] === value)));
}

/** Fill `env[name]` from the vault for each key row the environment (already hydrated from the key cache) lacks. */
export async function hydrateEnvFromVault(deps: VaultKeyDeps, env: NodeJS.ProcessEnv = process.env): Promise<string[]> {
  const filled: string[] = [];
  let names: readonly string[];
  try { names = deps.names(); } catch { return filled; }
  // one read per missing row, in parallel (a slow vault costs one read's time, not rows × reads — review #45155)
  const missing = names.filter((name) => !env[name]?.trim());
  const ids = deps.vaultIds ? await deps.vaultIds().catch(() => [] as string[]) : [];
  // the exact name first, then the row's other accounts (`<KEY_ENV>_2` …) — the first with a value (an empty / unreadable one is
  // skipped): what the list showed ✓ is what the brain loads
  const candidatesFor = (name: string) => [name, ...(deps.matches ? ids.filter((id) => id !== name && deps.matches!(id, name)) : [])];
  const firstValue = async (name: string): Promise<string | undefined> => {
    for (const id of candidatesFor(name)) {
      const v = await deps.vaultGet(id).then((x) => x?.trim(), () => undefined);
      if (v) return v;
    }
    return undefined;
  };
  const values = await Promise.all(missing.map((name) => firstValue(name)));
  missing.forEach((name, i) => {
    const v = values[i];
    if (!v) return;
    env[name] = v; // like the key-cache hydrate: the daemon's children inherit it (same contract as hydrateEnvFromKeyCache)
    filled.push(name);
    filledFromVault.set(env, (filledFromVault.get(env) ?? new Set<string>()).add(name));
  });
  return filled;
}

/** The live sources: ai-connect.yaml key rows ⊕ this instance's vault. */
export async function liveVaultKeyDeps(): Promise<VaultKeyDeps> {
  const { loadAiConnectPolicy, keyIdMatches } = await import('../onboarding/ai-connect.js');
  const { getSecretAsync, listSecretIdsAsync } = await import('./config/secrets/index.js');
  return {
    vaultIds: () => listSecretIdsAsync(),
    matches: keyIdMatches,
    // an environment-variable name only (the YAML is data; a malformed row never becomes an env write)
    names: () => [...new Set(loadAiConnectPolicy().providers.map((p) => p.keyEnv).filter((n) => /^[A-Z][A-Z0-9_]*$/.test(n)))],
    vaultGet: (id) => getSecretAsync(id),
  };
}

/** The daemon's boot step for its brain (nexus/index.ts calls exactly this, before its setup check): provider keys from the key
 *  cache, then the vault keys of «Connect your AI» ⊕ the brain route — the same loadBrainKeys the CLI's `eln ai|setup|doctor` run. */
export async function nexusBrainBoot(env: NodeJS.ProcessEnv = process.env, deps?: { vault: VaultKeyDeps; route: import('../onboarding/brain-route.js').BrainRouteDeps }): Promise<{ cache: string[]; vault: string[]; healed: { changed: boolean; provider: string } | null }> {
  const { hydrateEnvFromKeyCache } = await import('../config.js');
  const cache = hydrateEnvFromKeyCache(undefined, env);
  let vault: string[] = [];
  let healed: { changed: boolean; provider: string } | null = null;
  try {
    const { loadBrainKeys } = await import('../onboarding/brain-route.js');
    const brain = await loadBrainKeys(env, deps);
    vault = brain.filled;
    healed = brain.healed ? { changed: brain.healed.changed, provider: brain.healed.provider } : null;
  } catch { /* the boot goes on — the setup check says what is missing */ }
  return { cache, vault, healed };
}
