// ---------- KPI recorder (one per process · bound at TUI boot next to the port) ----------

/** Task id → the worker host a remote child runs on (set by the Agent tool's overflow, read by the KPI recorder). */
export const remoteTaskHosts = new Map<string, string>();

let kpiWatch: { dispose(): void } | null = null;
/** Append a start/end row per background subagent of this process to the KPI ledger (src/worker/subagent-kpi.ts). */
export async function watchSubagentKpi(): Promise<void> {
  if (kpiWatch) return;
  const { globalAgentRegistry } = await import('../agent/registry.js');
  const { appendSubagentKpi, subagentKpiPath } = await import('./subagent-kpi.js');
  const { loadSubagentScaleOutPolicy } = await import('./subagent-scale-out.js');
  const { effectiveInstanceRoot } = await import('../instance/resolve.js');
  const path = subagentKpiPath(effectiveInstanceRoot());
  const max = loadSubagentScaleOutPolicy().kpiLedgerMaxLines;
  const session = (t: { parentSessionId?: string }): string => t.parentSessionId ?? `pid-${process.pid}`;
  const started = new Set<string>();
  const a = globalAgentRegistry.onTaskStart((t) => {
    if (!t.background || started.has(t.id)) return;
    started.add(t.id);
    appendSubagentKpi(path, { at: Date.now(), ev: 'start', session: session(t), taskId: t.id, where: remoteTaskHosts.get(t.id) ?? 'local' }, max);
  });
  const b = globalAgentRegistry.onTaskDone((t) => {
    if (!started.delete(t.id)) return;
    appendSubagentKpi(path, { at: Date.now(), ev: 'end', session: session(t), taskId: t.id, where: remoteTaskHosts.get(t.id) ?? 'local', ok: t.state === 'done' }, max);
    remoteTaskHosts.delete(t.id);
  });
  kpiWatch = { dispose: () => { a.dispose(); b.dispose(); } };
}
