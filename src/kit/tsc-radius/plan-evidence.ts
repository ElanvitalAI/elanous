// CHANGED-TSC-FULL-FALLBACK-IMPORT (0.4.18 P0 · OP 12-17 05:0x) — the pregate receipt says WHY changed-tsc ran the whole program.
// S: from #46982 (12-16) every PR's changed-tsc fell back to the full program (~27 GB → 30 GB spot pregate hosts could not run it ·
//    the hidden cause of the pregate host shortage) — the reason sat only inside changed-tsc.raw (`[tsc-gate] root-plan {…}`); no
//    receipt field and no ledger reader showed «every PR ran full for the same file».
// A: (pure) read the root-plan line out of the raw → { mode, reason, file } on the receipt (`changedTscPlan`). A fallback then names
//    its reason and the file that caused it where the desk, the land graph and an autopsy already read.
export interface ChangedTscPlan {
  /** affected · full · skip (as the gate printed it) */
  readonly mode: string;
  /** the plan's reason · null = the line carried none */
  readonly reason: string | null;
  /** the source file the reason names (a root-failure's file) · null = none named */
  readonly file: string | null;
  /** affected roots · null = whole program / not printed */
  readonly roots: number | null;
}

const REASON_CHARS = 300;

/** Pure: the last `[tsc-gate] root-plan {json}` line of a changed-tsc output · null = the gate printed none. */
export function changedTscPlanOf(raw: string): ChangedTscPlan | null {
  const line = raw.split(/\r?\n/u).reverse().find((l) => l.startsWith('[tsc-gate] root-plan '));
  if (!line) return null;
  let parsed: Record<string, unknown>;
  try { parsed = JSON.parse(line.slice('[tsc-gate] root-plan '.length)) as Record<string, unknown>; } catch { return null; }
  if (!parsed || typeof parsed !== 'object' || typeof parsed.mode !== 'string') return null;
  const reason = typeof parsed.reason === 'string' && parsed.reason.trim() ? Array.from(parsed.reason).slice(0, REASON_CHARS).join('') : null;
  const file = reason ? /(?:^|\s|:)((?:src|scripts|test|apps)\/[\w./@-]+\.(?:[cm]?tsx?|[cm]?js))\b/u.exec(reason)?.[1] ?? null : null;
  const roots = Array.isArray(parsed.roots) ? parsed.roots.length : typeof parsed.roots === 'number' ? parsed.roots : null;
  return { mode: parsed.mode, reason, file, roots };
}
