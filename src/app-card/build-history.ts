import { findGraphRuns } from '../graph-runner/runner.js';
import { redactSecretText } from '../debug/secret-redaction.js';
import type { AppLifecycleStore } from '../nexus/apps/app-db.js';

/** Project only runs bound to a version by a lifecycle event. Never guess a run from its date. */
export function appBuildHistory(root: string, appId: string, lifecycle: Pick<AppLifecycleStore, 'events'>) {
  const events = lifecycle.events(appId);
  const bindings = new Map<string, { version: string; runId: string }>();
  for (const event of events) {
    if (event.appVersion && event.runId) bindings.set(`${event.appVersion}\0${event.runId}`, { version: event.appVersion, runId: event.runId });
  }
  return [...bindings.values()].map(({ version, runId }) => {
    const found = findGraphRuns({ runId }, root);
    if (found.runs.length !== 1 || found.unreadable) return { version, runId, outcome: 'unknown', steps: [], failureLine: null };
    const run = found.runs[0]!;
    const input = run.input && typeof run.input === 'object' ? run.input as Record<string, unknown> : {};
    if (input.appSlug !== appId) return { version, runId, outcome: 'unknown', steps: [], failureLine: null };
    const steps = run.nodes.filter(node => node.executed).map(node => {
      let output: unknown = node.output;
      try { if (typeof output === 'string') output = JSON.parse(output); } catch { output = undefined; }
      const envelope = output && typeof output === 'object' ? output as Record<string, unknown> : {};
      const result = envelope.result && typeof envelope.result === 'object' ? envelope.result as Record<string, unknown> : {};
      return { name: node.nodeId, startedAt: node.startedAt ?? null, endedAt: node.endedAt ?? null,
        outcome: !node.ok || result.failed === true ? 'failed' : 'passed' };
    });
    let failureLine: string | null = null;
    if (run.status === 'failed' || run.status === 'budget-exceeded') {
      for (const node of [...run.nodes].reverse()) {
        let output: unknown = node.output;
        try { if (typeof output === 'string') output = JSON.parse(output); } catch { output = undefined; }
        const obj = output && typeof output === 'object' ? output as Record<string, unknown> : {};
        const result = obj.result && typeof obj.result === 'object' ? obj.result as Record<string, unknown> : {};
        const excerpt = typeof result.diagnosticExcerpt === 'string' ? result.diagnosticExcerpt : '';
        const line = excerpt.split(/\r?\n/u).find(value => /(?:\bFAIL\b|\berror:)/iu.test(value));
        if (line) { failureLine = redactSecretText(line).slice(0, 1000); break; }
      }
    }
    return { version, runId, outcome: run.status, steps, failureLine };
  });
}
