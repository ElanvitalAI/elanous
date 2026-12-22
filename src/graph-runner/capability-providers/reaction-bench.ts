import type { ReactionRow } from './computer-use-recipe.js';

/** Wrong-target counts require an independent oracle; absence never means zero. */
export function renderReactionBench(rows: readonly (ReactionRow & { wrongTargets?: number })[]): string {
  const cell = (value: unknown) => String(value).replace(/[|\r\n]/g, ' ');
  return [
    'Reaction benchmark (one sample per row; latency in ms)',
    '',
    '| Scenario | Round | Path | Plan | Observe | Perform | Total | LLM calls | Mismatches | Wrong targets | Completion | Screen fallback | API promotion receipt |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...rows.map(r => `| ${[
      r.scenario, r.attempt, r.path, r.stages?.plan ?? 'unmeasured', r.stages?.observe ?? 'unmeasured',
      r.stages?.perform ?? 'unmeasured', r.ms, r.modelCalls, r.mismatches ?? 'unmeasured',
      r.wrongTargets ?? 'unmeasured', r.outcome === 'done' ? '100% (1/1)' : '0% (0/1)', r.screenFallback ?? '—',
      r.apiReceipt ? `${r.apiReceipt.badge} · step ${r.apiReceipt.step} · ${r.apiReceipt.method} · ${r.apiReceipt.verification} · run ${r.apiReceipt.runId} · command ${r.apiReceipt.cmdId} · recipe ${r.apiReceipt.recipeId}` : '—',
    ].map(cell).join(' | ')} |`),
    '',
  ].join('\n');
}
