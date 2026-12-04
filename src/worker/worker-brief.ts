import { normalizeWorkerFleetPolicy, type FleetSpawnInput, type WorkerFleetPolicy } from './fleet.js';

/** Direct driver callers use the default policy (or the child driver's explicit policy path). */
export function resolveBriefPolicy(policy?: WorkerFleetPolicy, path?: string): WorkerFleetPolicy {
  return normalizeWorkerFleetPolicy(policy, path);
}

/** Assemble the policy block once and keep unverified cause lines verbatim. */
export function buildWorkerBrief(job: FleetSpawnInput, policy: WorkerFleetPolicy): string {
  const verifyHow = policy.brief?.verifyHow;
  if (!verifyHow?.trim()) throw new Error('brief.verify_how: a non-empty string is required');
  const block = `<!-- verify_how -->\n${verifyHow}\n<!-- /verify_how -->`;
  const original = job.goal ?? '';
  const goal = original.endsWith(`\n\n${block}`) ? original.slice(0, -block.length - 2) : original === block ? '' : original;
  const hypotheses: string[] = [];
  let inHypotheses = false;
  let heading = -1;
  let removed = 0;
  let fence: { char: string; length: number } | undefined;
  const lines = goal.split('\n').filter((line, index) => {
    if (fence) {
      const closing = /^ {0,3}(`+|~+)[ \t\r]*$/.exec(line);
      if (closing && closing[1]![0] === fence.char && closing[1]!.length >= fence.length) fence = undefined;
      return true;
    }
    const opening = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (opening) { fence = { char: opening[1]![0]!, length: opening[1]!.length }; return true; }
    if (/^##\s+unverified hypothesis\s*$/i.test(line)) { inHypotheses = true; if (heading < 0) heading = index - removed; return true; }
    if (/^#{1,6}\s/.test(line)) inHypotheses = false;
    if (inHypotheses || !/^[ \t]*(?:cause|원인)[ \t]*:/i.test(line)) return true;
    hypotheses.push(line);
    removed++;
    return false;
  });
  if (heading >= 0 && hypotheses.length) lines.splice(heading + 1, 0, ...hypotheses);
  return [lines.join('\n'), heading < 0 && hypotheses.length ? `## unverified hypothesis\n${hypotheses.join('\n')}` : '', block].filter(Boolean).join('\n\n');
}
