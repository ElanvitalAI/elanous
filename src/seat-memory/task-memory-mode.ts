// Leaf module (no imports) — the per-task memory mode (MEMORY-CONTRACT E-9), moved verbatim from seat-memory-layers.ts (which
// re-exports it). harness/harness-space.ts imports it from here: the harness hub no longer reaches seat-boot-preamble (CHAIN-CUT-HARNESS-SPACE).

export type TaskMemoryMode = 'on' | 'off';

/** Env marker propagated into harness child / subprocess runs when a task opts out of memory recall. */
export const TASK_MEMORY_ENV = 'ELANOUS_TASK_MEMORY';

/** Parse an untrusted wire/JSON value into a structured TaskMemoryMode (never inferred from prose). */
export function parseTaskMemoryMode(value: unknown): TaskMemoryMode | undefined {
  if (value === 'off' || value === false) return 'off';
  if (value === 'on' || value === true) return 'on';
  return undefined;
}

/** Resolve effective per-task memory mode: explicit structured flag wins over env (`ELANOUS_TASK_MEMORY=off`); default is `'on'`. */
export function resolveTaskMemoryMode(
  explicit?: TaskMemoryMode | boolean | null,
  env: NodeJS.ProcessEnv = process.env,
): TaskMemoryMode {
  const parsed = parseTaskMemoryMode(explicit);
  if (parsed !== undefined) return parsed;
  const raw = env[TASK_MEMORY_ENV]?.trim().toLowerCase();
  if (raw === 'off' || raw === '0' || raw === 'false') return 'off';
  return 'on';
}
