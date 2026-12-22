// Observation: durable stage timings and skipped work. Judgment: the policy wall.
// Recovery: resume the first deferred enrichment; repeated overruns name their slowest stage.
import { join } from 'node:path';
import { readJson, writeJsonAtomic } from '../../kit/homeostasis/ledger.js';
import { loadTickBudgetPolicy } from '../../kit/loop-tick-budget/index.js';
import { budget, tickTimeoutMs, withTickBudget } from '../../kit/tick-clock/index.js';

type Progress = { timings: Record<string, number>; skipped: string[]; overruns: number; slowest?: string; decision?: unknown };
export function leadTick(root: string, now = Date.now) {
  const file = join(root, 'loop-agents/train-manager/last-tick.json');
  const progressFile = join(root, 'loop-agents/train-manager/lead-progress.json');
  const saved = readJson<Progress>(progressFile);
  const prior = saved && Array.isArray(saved.skipped) && Number.isFinite(saved.overruns) ? saved : null;
  const policy = loadTickBudgetPolicy('train-manager');
  const wall = budget('wall', { wall: tickTimeoutMs(policy.budgetMs) / 1000 }, { clock: now });
  const start = now();
  const p: Progress = { timings: {}, skipped: [], overruns: prior?.overruns ?? 0 };
  let resume = prior?.skipped.find(s => !['snapshot', 'ledger', 'judge-act'].includes(s));
  const save = () => {
    writeJsonAtomic(progressFile, p);
    if (p.decision !== undefined) writeJsonAtomic(file, { at: new Date(now()).toISOString(), lead: p });
  };
  return {
    async stage<T>(name: string, work: () => T | Promise<T>, required = false): Promise<T | undefined> {
      if (!required && (!wall.hasTime() || (resume && resume !== name))) {
        p.skipped.push(name); save(); return;
      }
      if (resume === name) resume = undefined;
      const at = now();
      // Persist the in-flight stage as pending: a killed process retries it.
      p.skipped.unshift(name); save();
      try {
        const result = await withTickBudget(wall, work);
        if (required || result != null || wall.hasTime()) p.skipped = p.skipped.filter(s => s !== name);
        return result;
      } finally { p.timings[name] = now() - at; save(); }
    },
    decision(value: unknown) { p.decision = value; save(); },
    finish() {
      p.overruns = !wall.hasTime() ? (prior?.overruns ?? 0) + 1 : 0;
      p.slowest = Object.keys(p.timings).sort((a, b) => p.timings[b]! - p.timings[a]!)[0];
      save();
      return p.overruns >= policy.backPressureAfterTicks
        ? `Train tick over budget (${now() - start} ms); slowest stage: ${p.slowest}; deferred: ${p.skipped.join(', ')}` : null;
    },
  };
}
