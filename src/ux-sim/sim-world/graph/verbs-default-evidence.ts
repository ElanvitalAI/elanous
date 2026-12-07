import { loadVerbCatalog } from '../../../graph-runner/verb-catalog.js';
import { COMPOSITION_ROOT, DEFAULT_HANDS, type CompletionKind } from '../../../task-agent/task-hand.js';
import { loadHeteroBodyContract } from '../../../kit/hetero-body/contract.js';
import { pickWorkGraph } from '../../../worker/child-work-graph.js';
import { readVerbCompositions, resolvedComposition } from './verbs-by-default.js';

export interface VerbRunEvidence {
  readonly verb: string;
  readonly completion: CompletionKind;
  readonly composition: string;
  readonly runId: string;
  readonly status: string;
  readonly unitCalls: readonly { node: string; unit: string; version: number; exit: string }[];
}

export interface VerbEvidenceManifest {
  readonly source: 'synthetic' | 'live';
  readonly simulation: { verdict: string; digest: string };
  readonly runs: readonly VerbRunEvidence[];
}

export function verbEvidenceBlock(manifest: VerbEvidenceManifest): string {
  return [
    '<!-- HETERO-M1-VERBS-DEFAULT-8 evidence -->',
    `Simulation: ${manifest.simulation.verdict.toUpperCase()} (${manifest.simulation.digest})`,
    `Child-harness evidence: ${manifest.source}`,
    '',
    ...manifest.runs.map(run => {
      const calls = run.unitCalls.map(call => `${call.node}=${call.unit}@${call.version}:${call.exit}`).join(', ');
      return `- ${run.verb}: ${run.runId} | ${run.completion} | ${run.composition} | ${run.status} | ${calls}`;
    }),
    '<!-- end HETERO-M1-VERBS-DEFAULT-8 evidence -->',
  ].join('\n');
}

export function checkVerbEvidence(manifest: VerbEvidenceManifest, prBody: string): string[] {
  const { catalog, errors } = loadVerbCatalog();
  if (!catalog) return errors;
  const contract = loadHeteroBodyContract();
  const compositions = readVerbCompositions();
  const issues: string[] = [];
  if (manifest.simulation.verdict !== 'green' || !manifest.simulation.digest.trim()) {
    issues.push('Expected a GREEN simulation receipt with a digest');
  }
  const runs = manifest.runs;
  const runIds = new Set(runs.map(run => run.runId));
  if (runs.length !== catalog.verbs.length || runIds.size !== runs.length || runs.some(run => !run.runId.trim())) {
    issues.push('Expected one child run per catalog verb with distinct run IDs');
  }
  for (const verb of catalog.verbs) {
    const matches = runs.filter(run => run.verb === verb.verb);
    const run = matches[0];
    if (matches.length !== 1 || !run || run.status !== 'done') {
      issues.push(`${verb.verb}: expected one successful child run`);
      continue;
    }
    const row = compositions[run.completion];
    const picked = pickWorkGraph(contract, { completion: run.completion }, COMPOSITION_ROOT,
      completion => DEFAULT_HANDS[completion as CompletionKind]?.composition ?? null);
    if (!row?.verbs.includes(verb.verb) || !picked.ok || picked.path !== run.composition || row.file !== run.composition) {
      issues.push(`${verb.verb}: expected the selected default composition`);
      continue;
    }
    const { units } = resolvedComposition(run.completion, row);
    const calls = [verb, ...verb.variants].map(unit => unit.call);
    if (!run.unitCalls.some(call => {
      const template = units.get(call.node)?.template;
      const ref = `${call.unit}@${call.version}`;
      return call.exit === 'done' && calls.includes(ref) && template && ref === `${template.graphId}@${template.version}`;
    })) {
      issues.push(`${verb.verb}: successful verb execution was not observed`);
    }
  }
  const blocks = prBody.match(/<!-- HETERO-M1-VERBS-DEFAULT-8 evidence -->[\s\S]*?<!-- end HETERO-M1-VERBS-DEFAULT-8 evidence -->/g);
  if (blocks?.length !== 1 || blocks[0] !== verbEvidenceBlock(manifest)) {
    issues.push('PR evidence block differs from the manifest');
  }
  return issues;
}
