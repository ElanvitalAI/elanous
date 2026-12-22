import type { CopilotPart } from './events.js';

const instructions = {
  'map-reduce': 'Combine every worker artifact into the final deliverable; preserve each shard result.',
  competition: 'Compare every candidate artifact against the goal criteria. Publish the winner and the evidence for selecting it; arrival order is not a criterion.',
  validator: 'Independently validate the producer artifact against the done-when criteria. Write the evidence and reject unsupported success claims.',
} as const;

/** Compile the planner's fleet declaration into the existing dependency/receipt execution path.
 * No parallel writes in the shared folder: the existing policy keeps per-part diffs attributable.
 * Invalid declarations go through the normal plan rejection/replan/human handoff path.
 */
export function compileFleetPattern(parts: readonly CopilotPart[], fleet: unknown): readonly CopilotPart[] | { error: string } {
  if (fleet === undefined) return parts;
  const bad = (detail: string): { error: string } => ({ error: `fleet: ${detail}` });
  if (!fleet || typeof fleet !== 'object' || Array.isArray(fleet)) return bad('expected a declaration');
  const f = fleet as Record<string, unknown>;
  if (typeof f.pattern !== 'string' || !Object.hasOwn(instructions, f.pattern)) return bad('unknown pattern');
  const pattern = f.pattern as keyof typeof instructions;
  const finalizer = parts.find((p) => p.id === f.finalizer);
  if (!finalizer) return bad('finalizer must name a part');
  const workers = parts.filter((p) => p !== finalizer);
  if (pattern === 'validator' ? workers.length !== 1 : workers.length < 2) return bad('wrong worker count for pattern');
  if (new Set(parts.map((p) => p.id)).size !== parts.length) return bad('duplicate part ids');
  if (workers.some((p) => p.dependsOn.length)) return bad('workers must be independent');
  if (finalizer.dependsOn.some((id) => !workers.some((p) => p.id === id))) return bad('invalid finalizer dependency');
  if (!finalizer.checks.length) return bad('finalizer needs an artifact check');
  return parts.map((p) => p === finalizer ? {
    ...p, dependsOn: workers.map((w) => w.id), brief: `${p.brief}\nFleet ${pattern}: ${instructions[pattern]}`,
  } : p);
}
