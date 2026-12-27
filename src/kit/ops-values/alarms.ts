// Observation only: failed writes never change the value returned to the caller. A failed
// append leaves the last observation in place so a later read retries the transition.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { OpsValueStore } from './store.js';
import { getPath, ruleFor, splitKey, type OpsRegistry, type OpsValueRow } from './index.js';

interface Observation { value: unknown; by: string | null; rev: number | null; until: string | null; warned?: string }
type Alarm = { key: string; cause: string; before: unknown; after: unknown; beforeBy: string | null; afterBy: string | null; until?: string | null; id: string; at?: string };

export function observeOpsValues(root: string, reg: OpsRegistry, file: string, doc: unknown, rows: readonly OpsValueRow[], applied: readonly { key: string; rev: number; value: unknown }[], now: number): void {
  if (!reg.alarmFile) return;
  const alarm = isAbsolute(reg.alarmFile) ? reg.alarmFile : join(root, reg.alarmFile);
  const dir = join(root, 'ops-values', 'observations');
  const state = join(dir, `${Buffer.from(file).toString('base64url')}.json`);
  const lock = `${state}.lock`;
  const load = (): Record<string, Observation> => {
    try { return JSON.parse(readFileSync(state, 'utf8')); }
    catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {}; throw e; }
  };
  const calculate = (previous: Record<string, Observation>) => {
    const next = { ...previous };
    const pending: Alarm[] = [];
    for (const row of rows) {
      const sp = splitKey(row.key);
      if (!sp || sp.file !== file) continue;
      const fallback = getPath(doc, sp.path);
      const actual = applied.find(a => a.key === row.key);
      let currentRow: OpsValueRow | null | undefined = row;
      while (currentRow && currentRow.rev !== actual?.rev) currentRow = currentRow.previous;
      const current: Observation = { value: actual ? actual.value : fallback, by: currentRow?.by ?? null, rev: currentRow?.rev ?? null, until: currentRow?.until ?? null };
      const old = previous[row.key];
      if (old && typeof old.value === 'number' && typeof current.value === 'number' && current.value < old.value) {
        const cause = !ruleFor(reg, row.key) ? 'removed' : old.until && Date.parse(old.until) <= now ? 'expired' : 'replaced';
        pending.push({ id: JSON.stringify([row.key, cause, old.rev, current.rev, old.until]), key: row.key, cause, before: old.value, after: current.value, beforeBy: old.by, afterBy: current.by });
      }
      const warningId = JSON.stringify([row.key, 'ending-soon', current.rev]);
      if (old?.warned === warningId) current.warned = warningId;
      if (currentRow?.until && reg.expiryNoticeHours && Date.parse(currentRow.until) > now && Date.parse(currentRow.until) - now < reg.expiryNoticeHours * 3_600_000 && current.warned !== warningId) {
        pending.push({ id: warningId, key: row.key, cause: 'ending-soon', before: current.value, after: fallback, beforeBy: current.by, afterBy: null, until: current.until });
        current.warned = warningId;
      }
      next[row.key] = current;
    }
    // An unset removes the ledger row entirely; compare those observations to the default too.
    for (const [key, old] of Object.entries(previous)) {
      const sp = splitKey(key);
      if (!sp || sp.file !== file || rows.some(row => row.key === key)) continue;
      const fallback = getPath(doc, sp.path);
      if (typeof old.value === 'number' && typeof fallback === 'number' && fallback < old.value) {
        const store = OpsValueStore.open(root, { readonly: true });
        let by: string | null = null;
        try { const last = store?.history(key, 1)[0]; if (last?.type === 'unset') by = last.by; } finally { store?.close(); }
        pending.push({ id: JSON.stringify([key, 'removed', old.rev, null, old.until]), key, cause: 'removed', before: old.value, after: fallback, beforeBy: old.by, afterBy: by });
      }
      delete next[key];
    }
    return { next, pending, changed: JSON.stringify(next) !== JSON.stringify(previous) };
  };
  try {
    const initial = calculate(load());
    if (!initial.changed && !initial.pending.length) return;
    mkdirSync(dir, { recursive: true });
    try { mkdirSync(lock); } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST' || Date.now() - statSync(lock).mtimeMs <= 60_000) return;
      // Rename first: only one contender can claim the abandoned directory.
      const abandoned = `${lock}.${process.pid}.${Math.random().toString(36).slice(2)}.stale`;
      try { renameSync(lock, abandoned); } catch { return; }
      rmSync(abandoned, { recursive: true, force: true });
      try { mkdirSync(lock); } catch { return; }
    }
    try {
      const { next, pending, changed } = calculate(load());
      if (!changed && !pending.length) return;
      if (pending.length) {
        const lines = existsSync(alarm) ? readFileSync(alarm, 'utf8').split('\n').filter(Boolean) : [];
        const seen = new Set(lines.flatMap(line => { try { return [JSON.parse(line).id]; } catch { return []; } }));
        for (const event of pending) {
          if (seen.has(event.id)) continue;
          mkdirSync(dirname(alarm), { recursive: true });
          appendFileSync(alarm, JSON.stringify({ ...event, at: new Date(now).toISOString() }) + '\n');
          seen.add(event.id);
        }
      }
      if (changed) {
        const tmp = `${state}.${process.pid}.tmp`;
        writeFileSync(tmp, JSON.stringify(next)); renameSync(tmp, state);
      }
    } finally { rmSync(lock, { recursive: true, force: true }); }
  } catch { /* observation failure must not interrupt the reader; retry next round */ }
}
