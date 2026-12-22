// Generation harvest is a projection of retained live events, not another mutable ledger.
// Observe: generation rows and result provenance. Judge: only explicit result PRs count.
// Recover: missing recordings stay unknown; replay the retained events after restart.
import { existsSync, readdirSync } from 'node:fs';
import { organDir, organEventsPath, readOrganEvents, readOrganMemory, readOrganState } from './store.js';

export interface GenerationHarvest {
  readonly generation: number;
  readonly prCount: number | null;
  readonly results: readonly { pr: number; head: string | null; commits: number | null }[];
}
const object = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

/** Result events use node.done.pr or artifact.produced.envelope.facts.{pr,head,commits}.
 * Input PRs on organ.formed are not harvested results. Missing commit counts are not zero. */
export function readGenerationHarvest(root: string, organ: string): GenerationHarvest[] {
  const dir = organDir(root, organ);
  if (!existsSync(dir)) return [];
  const generations = new Set(readOrganMemory(root, organ).map(n => n.generation));
  const current = readOrganState(root, organ)?.generation;
  if (current) generations.add(current);
  for (const file of readdirSync(dir)) {
    const match = /^events-g([1-9]\d*)\.jsonl$/.exec(file);
    if (match) generations.add(Number(match[1]));
  }
  return [...generations].sort((a, b) => a - b).map(generation => {
    const results = new Map<number, { pr: number; head: string | null; commits: number | null }>();
    for (const event of readOrganEvents(root, organ, generation)) {
      if (event.organ !== organ || event.gen !== generation) continue;
      const fact = event.type === 'node.done' ? event
        : event.type === 'artifact.produced' ? object(object(event.envelope).facts) : {};
      const pr = typeof fact.pr === 'string' && /^[1-9]\d*$/.test(fact.pr) ? Number(fact.pr) : fact.pr;
      if (typeof pr !== 'number' || !Number.isSafeInteger(pr) || pr <= 0) continue;
      // The latest result for a PR replaces its head and count together; never mix two heads.
      results.set(pr, { pr, head: typeof fact.head === 'string' && fact.head.trim() ? fact.head : null,
        commits: typeof fact.commits === 'number' && Number.isSafeInteger(fact.commits) && fact.commits >= 0 ? fact.commits : null });
    }
    return { generation, prCount: existsSync(organEventsPath(root, organ, generation)) ? results.size : null,
      results: [...results.values()].sort((a, b) => a.pr - b.pr) };
  });
}

export function generationHarvestLines(rows: readonly GenerationHarvest[]): string[] {
  return rows.flatMap(g => [
    `  generation g${g.generation} · PRs ${g.prCount ?? 'not recorded'}`,
    ...g.results.map(r => `    PR #${r.pr} · head ${r.head ?? 'not recorded'} · commits ${r.commits ?? 'not recorded'}`),
  ]);
}
