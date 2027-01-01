import type { UnionSpec } from './types.js';
import type { PatternRecord } from './run.js';

/** Name remaining work from the declared topology, without claiming an unseen part was examined. */
export function stoppedGaps(spec: UnionSpec, record: PatternRecord): string[] {
  const t = spec.spec.topology;
  if (t.pattern === 'blackboard') {
    const done = new Set(Object.keys(record.board?.results ?? {}));
    return t.tasks.map(task => typeof task === 'string' ? task : task.name).filter(name => !done.has(name)).map(name => record.board ? `Task not completed: ${name}` : `Task may not have been examined: ${name}`);
  }
  if (t.pattern === 'sequential' || t.pattern === 'pipeline') {
    const done = new Set(record.soFar?.map(word => word.member));
    return t.stages.filter(stage => !done.has(stage.name)).map(stage => `Stage not completed: ${stage.name}`);
  }
  if (t.pattern === 'generator-verifier') return [...t.verify.checks.map(check => `Not confirmed: ${check}`), 'Final independent verification was not completed.'];
  if (t.pattern === 'handoff') return [record.detail?.open ? `Open handoff: ${record.detail.open}` : 'Handoff was not completed.'];
  if (t.pattern === 'group-chat') return ['The debate stopped before a decision; remaining turns were not examined.'];
  if (t.pattern === 'map-reduce' || t.pattern === 'orchestrator-workers') return ['Some divided parts or their reduction may not have been examined.'];
  return ['The run stopped before completion.'];
}
