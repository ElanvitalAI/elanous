import type { SimWorldScenario } from '../types.js';

const GRAPH = 'graphs/examples/hetero-union-m0.yaml';
const CELL = 'HETERO-M2-BODY-ADAPTER-7';

export type PlainFolderEvidenceEvent =
  | { kind: 'simulation.passed' }
  | { kind: 'graph.started'; graph: string; runId: string; goal: string; mode: 'live' | 'simulated' | 'dry-run'; git: boolean }
  | { kind: 'graph.completed'; runId: string; status: 'done' | 'failed' }
  | { kind: 'pr.recorded'; body: string };

export type EvidenceVerdict =
  | { ok: true; runId: string }
  | { ok: false; reason: string };

export function checkPlainFolderEvidence(events: readonly PlainFolderEvidenceEvent[]): EvidenceVerdict {
  const [simulation, start, run, pr] = events;
  if (events.length !== 4 || simulation?.kind !== 'simulation.passed' || start?.kind !== 'graph.started' || run?.kind !== 'graph.completed' || pr?.kind !== 'pr.recorded') {
    return { ok: false, reason: 'Expected a passed simulation, then a graph run, then a PR evidence record' };
  }
  if (start.graph !== GRAPH || start.mode !== 'live' || start.git || !start.goal.trim() || start.runId !== run.runId || run.status !== 'done') {
    return { ok: false, reason: 'Expected the requested graph to complete live in a plain folder' };
  }
  const lines = pr.body.trimEnd().split(/\r?\n/u);
  if (!run.runId.trim() || !lines.includes('Live run ID: `' + run.runId + '`')) {
    return { ok: false, reason: 'The PR body is missing the completed run ID' };
  }
  if (!/^지도 갱신 메모: §\d+(?:\.\d+)*\s+\S/u.test(lines.at(-1) ?? '')) {
    return { ok: false, reason: 'The map update note must be the last line of the PR body' };
  }
  return { ok: true, runId: run.runId };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'A PR records the plain-folder run completed after simulation',
  async run(ctx) {
    // The fixture models a live run. The recorder marks every event as synthetic.
    const runId = 'fixture-plain-folder-run';
    const events: readonly PlainFolderEvidenceEvent[] = [
      { kind: 'simulation.passed' },
      { kind: 'graph.started', graph: GRAPH, runId, goal: 'Write a two-line greeting in greeting.md.', mode: 'live', git: false },
      { kind: 'graph.completed', runId, status: 'done' },
      { kind: 'pr.recorded', body: 'Live run ID: `fixture-plain-folder-run`\n\n지도 갱신 메모: §4 Record the plain-folder run.' },
    ];
    for (const event of events) {
      ctx.recorder.event(event.kind, { ...event, synthetic: true });
    }
    const verdict = checkPlainFolderEvidence(events);
    ctx.recorder.event('evidence.checked', { ...verdict, synthetic: true });
    return verdict.ok ? { ok: true } : { ok: false, diff: verdict.reason };
  },
}];
