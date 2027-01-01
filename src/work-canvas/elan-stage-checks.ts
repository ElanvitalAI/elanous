/** One check of the shared checklist (see StageEffect.items). */
export interface StageCheckItem { readonly id?: string; readonly label: string; readonly ok: boolean | null; readonly detail?: string | null }

/** The identity of a check on every checklist (stage · Work board): its id, else its label. */
export function checkKey(c: { readonly id?: string | null; readonly label: string }): string {
  return c.id ?? `label:${c.label}`;
}

/** Pure: the checks one organ line carries, in the ONE checklist shape — every line kind that speaks of checks folds here, so
 *  the stage and the Work board read them the same way: `consistency-check` (checks[] · the copilot bridge, the demo replay) ·
 *  `checks.declared` (ELAN-STAGE-LIVE-RUN mission folder: every check, not checked yet) · `check.result` (one check's result).
 *  null = the line is not about checks. */
export function checkItemsOf(line: { readonly type?: unknown; readonly [k: string]: unknown }): StageCheckItem[] | null {
  const s = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
  const item = (c: Record<string, unknown>, id: unknown, okRaw: unknown): StageCheckItem => {
    const label = s(c.label) ?? s(id) ?? 'check';
    const detail = s(c.detail);
    return { id: checkKey({ id: s(id), label }), label, ok: okRaw === true ? true : okRaw === null ? null : false, ...(detail ? { detail } : {}) };
  };
  const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((c): c is Record<string, unknown> => !!c && typeof c === 'object' && !Array.isArray(c)) : []);
  if (line.type === 'consistency-check') return list(line.checks).map((c) => item(c, c.id, c.ok));
  if (line.type === 'checks.declared') return list(line.checks).map((c) => item(c, c.id, null));
  if (line.type === 'check.result') return [item(line as Record<string, unknown>, line.check, line.ok)];
  return null;
}

/** Pure: the newest status per check (checkKey) — a later line replaces an earlier one, new checks join at the end. */
export function mergeChecks(prev: readonly StageCheckItem[], next: readonly StageCheckItem[]): StageCheckItem[] {
  const key = checkKey;
  const out = [...prev];
  for (const c of next) {
    const i = out.findIndex((p) => key(p) === key(c));
    if (i >= 0) out[i] = c; else out.push(c);
  }
  return out;
}
