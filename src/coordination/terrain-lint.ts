// COORD-COUNCIL-TERRAIN-SIM E4 — the terrain lint: a signal, a door or an organ the map names must be registered where the map reads
// it from. Pure over the same TerrainInputs the map folds (loadTerrainInputs) — no second reader of the policies.
// S: 12-16 the terrain's first live read found signals with no liaison domain, a doctor word mapped to one stage while the council
//    read the same signal at another, and owners nobody could find — each grew in its own file with nothing refusing it.
// C: pipeline-council.yaml · cos-capacity.yaml · liaison-map.yaml reference each other by name and no check ties the names.
// Q: when a policy names a domain, an owner, a stage or a door that is not registered, is it refused before it lands?
// A: lintTerrain → errors (unregistered: domain · actor · council stage · door shape) ⊕ notes (registered but off the pipeline
//    order — a capacity word the council does not seat). terrain-lint.test.ts runs it over the shipped policies (zero errors) and
//    over one broken copy per rule (each refused by name).
import type { TerrainInputs } from './terrain.js';

export interface TerrainLint { errors: string[]; notes: string[] }
// a later word may carry a dot (a trigger name: «eln loop trigger emit rail.now»)
const DOOR = /^eln [a-z][a-z0-9-]*( [a-z][a-z0-9.-]*)*$/u;

export function lintTerrain(inp: Pick<TerrainInputs, 'council' | 'domains' | 'actors' | 'doctorChecks'>): TerrainLint {
  const errors: string[] = []; const notes: string[] = [];
  const { council, domains, actors } = inp;
  const stages = new Set(council.stages.map(s => s.id));
  const usedDomains = new Set<string>();
  for (const s of council.signals) {
    if (!stages.has(s.stage)) errors.push(`council signal ${s.id}: stage ${s.stage} is not a council stage`);
    if (!domains[s.domain]) errors.push(`council signal ${s.id}: domain ${s.domain} is not a liaison-map rnr domain`);
    else usedDomains.add(s.domain);
  }
  for (const [word, stage] of Object.entries(council.doctor_stage_map)) {
    if (!stages.has(stage)) errors.push(`doctor_stage_map ${word} → ${stage}: not a council stage`);
  }
  for (const [id, c] of Object.entries(inp.doctorChecks)) {
    if (c.liaison && !domains[c.liaison]) errors.push(`doctor check ${id}: liaison ${c.liaison} is not a liaison-map rnr domain`);
    else if (c.liaison) usedDomains.add(c.liaison);
    const mapped = council.doctor_stage_map[c.stage] ?? c.stage;
    if (!stages.has(mapped)) notes.push(`doctor check ${id}: stage ${c.stage} is off the pipeline order (no council stage)`);
  }
  for (const d of [...usedDomains].sort()) {
    const dom = domains[d]!;
    if (!dom.A) errors.push(`rnr domain ${d}: no A (owner)`);
    else if (!actors.has(dom.A)) errors.push(`rnr domain ${d}: owner ${dom.A} is not a liaison-map actor`);
    for (const cmd of dom.action_rights?.commands ?? []) if (!DOOR.test(cmd)) errors.push(`rnr domain ${d}: door «${cmd}» is not an eln command`);
  }
  return { errors, notes };
}
