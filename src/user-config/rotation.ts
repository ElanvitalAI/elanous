import type { RotationEntry, UserConfig } from './types.js';

/** Build the default display label for a rotation entry. Used when
 *  the user didn't supply one — keeps the list readable. */
export function rotationEntryLabel(e: RotationEntry): string {
  return e.label ?? (e.model ? `${e.provider}:${e.model}` : e.provider);
}

/** Find the rotation index that matches the current active top-level
 *  (provider, model). Returns -1 when no entry matches — typical when
 *  the user set the active provider manually without adding it to
 *  the rotation. Callers should treat -1 as "start from the top on
 *  next rotate". */
export function currentRotationIndex(cfg: UserConfig): number {
  const rot = cfg.llm.rotation;
  if (!rot || rot.length === 0) return -1;
  for (let i = 0; i < rot.length; i++) {
    const e = rot[i]!;
    if (e.provider !== cfg.llm.provider) continue;
    // When the entry has an explicit model, require match; otherwise
    // any model of the same provider is considered "current".
    if (e.model && cfg.llm.model && e.model !== cfg.llm.model) continue;
    return i;
  }
  return -1;
}

/** Apply a rotation entry to the active LLMConfig fields. Pure
 *  function — returns a new cfg without mutating the input. The
 *  apiKey / baseUrl fall back to the previous active values when
 *  the entry doesn't provide them, so partial entries (provider +
 *  model only, relying on env-var API keys) keep working. */
export function applyRotationEntry(cfg: UserConfig, entry: RotationEntry): UserConfig {
  return {
    ...cfg,
    llm: {
      ...cfg.llm,
      provider: entry.provider,
      // Explicit undefined ERASES the field; only copy when present
      // OR when the previous cfg had no corresponding top-level.
      ...(entry.model   !== undefined ? { model:   entry.model }   : {}),
      ...(entry.apiKey  !== undefined ? { apiKey:  entry.apiKey }  : {}),
      ...(entry.baseUrl !== undefined ? { baseUrl: entry.baseUrl } : {}),
    },
  };
}

/** Advance the rotation by one step (wraps to index 0 after the last
 *  entry). Returns { cfg, entry } — the new cfg and the freshly-
 *  activated entry, or { cfg: original, entry: null } if rotation is
 *  empty. Caller is responsible for saveUserConfig + reloadUserConfig. */
export function rotateNextProvider(cfg: UserConfig): { cfg: UserConfig; entry: RotationEntry | null } {
  const rot = cfg.llm.rotation;
  if (!rot || rot.length === 0) return { cfg, entry: null };
  const cur = currentRotationIndex(cfg);
  const next = cur < 0 ? 0 : (cur + 1) % rot.length;
  const entry = rot[next]!;
  return { cfg: applyRotationEntry(cfg, entry), entry };
}

/** Jump to the first rotation entry matching `needle` — checked
 *  against (in priority order): label exact match, provider exact
 *  match, model substring match, provider substring match. Returns
 *  { cfg, entry } on success or { cfg: original, entry: null } on
 *  no-match. Case-insensitive. */
export function jumpToRotationEntry(
  cfg: UserConfig,
  needle: string,
): { cfg: UserConfig; entry: RotationEntry | null } {
  const rot = cfg.llm.rotation;
  if (!rot || rot.length === 0) return { cfg, entry: null };
  const q = needle.toLowerCase();
  // Priority scan: label exact > provider exact > model contains > provider contains.
  const byLabel = rot.findIndex(e => (e.label ?? '').toLowerCase() === q);
  const byProv  = rot.findIndex(e => e.provider.toLowerCase() === q);
  const byMdlSub = rot.findIndex(e => (e.model ?? '').toLowerCase().includes(q));
  const byProvSub = rot.findIndex(e => e.provider.toLowerCase().includes(q));
  const idx = [byLabel, byProv, byMdlSub, byProvSub].find(i => i >= 0) ?? -1;
  if (idx < 0) return { cfg, entry: null };
  const entry = rot[idx]!;
  return { cfg: applyRotationEntry(cfg, entry), entry };
}

/** Append an entry to the rotation (dedup by label-or-provider:model
 *  so repeated adds are idempotent). Does NOT modify the active
 *  top-level llm fields — use rotateNextProvider / jumpToRotationEntry
 *  for that. */
export function addRotationEntry(cfg: UserConfig, entry: RotationEntry): UserConfig {
  const key = rotationEntryLabel(entry);
  const existing = cfg.llm.rotation ?? [];
  const filtered = existing.filter(e => rotationEntryLabel(e) !== key);
  return {
    ...cfg,
    llm: { ...cfg.llm, rotation: [...filtered, entry] },
  };
}

/** Remove rotation entry by label / provider / model (same matching
 *  rules as jumpToRotationEntry). Returns new cfg + the removed
 *  entry, or {cfg, removed: null} when no match. */
export function removeRotationEntry(
  cfg: UserConfig,
  needle: string,
): { cfg: UserConfig; removed: RotationEntry | null } {
  const rot = cfg.llm.rotation;
  if (!rot || rot.length === 0) return { cfg, removed: null };
  const q = needle.toLowerCase();
  const idx = rot.findIndex(e =>
    (e.label ?? '').toLowerCase() === q
    || e.provider.toLowerCase() === q
    || (e.model ?? '').toLowerCase() === q,
  );
  if (idx < 0) return { cfg, removed: null };
  const removed = rot[idx]!;
  const next = rot.slice(0, idx).concat(rot.slice(idx + 1));
  return {
    cfg: { ...cfg, llm: { ...cfg.llm, rotation: next.length > 0 ? next : undefined } },
    removed,
  };
}
