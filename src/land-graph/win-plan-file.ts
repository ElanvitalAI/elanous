// WIN-PLAN-ONCE — what a pull request measures on Windows follows from its commit, its file list, the two policies and this code, and from nothing else.
// S: a pull request that waits for a free or an x64 machine is planned again on every run of the receipt runner.
// C (12-29): 75 waiting ones cost 340 git starts a run at HQ, and every run came to the same 75 plans.
// A: a plan is kept under the hash of everything it follows from. Another commit, list, policy or build is another name, so no old plan is ever given.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const KEPT = 400;   // not-policy: plans in the file, the last used stay · more than ever waited at once
const read = (file: string): Record<string, unknown> => {
  try { const v = JSON.parse(readFileSync(file, 'utf8')) as unknown; return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {}; } catch { return {}; }
};

export function cachedPlan<T extends object>(root: string, facts: readonly unknown[], valid: (plan: unknown) => plan is T): T | undefined {
  const key = createHash('sha256').update(JSON.stringify(facts)).digest('hex');
  const kept = read(join(root, 'cache', 'win-plans.json'))[key];
  return valid(kept) ? kept : undefined;
}

/** The plan for these facts: the kept one, or a new one, which is then kept. A plan that fails is not kept, and a file that cannot be read or written only costs the work again. */
export function planOnce<T extends object>(root: string, facts: readonly unknown[], valid: (plan: unknown) => plan is T, make: () => T): T {
  const file = join(root, 'cache', 'win-plans.json'), key = createHash('sha256').update(JSON.stringify(facts)).digest('hex'), kept = read(file)[key];
  if (valid(kept)) return kept;
  const plan = make();
  try {
    const rows = read(file); delete rows[key]; rows[key] = plan;
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    try { writeFileSync(tmp, JSON.stringify(Object.fromEntries(Object.entries(rows).slice(-KEPT))), { mode: 0o600 }); renameSync(tmp, file); } finally { rmSync(tmp, { force: true }); }
  } catch { /* the next run plans it again */ }
  return plan;
}
