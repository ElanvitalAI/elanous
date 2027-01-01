import { readFileSync } from 'node:fs';
import { recoverStuckVerbRuns, type StuckRunDeps } from '../../../src/graph-runner/verb-stuck-runs.js';
import { invokeResearch } from '../../../src/research-bridge/invoke.js';
import type { ExternalResearchResult } from '../../../src/research-bridge/types.js';

type GraphContext = { graphId: string; input: { ask?: unknown } };
type ResearchInvoker = (topic: string) => Promise<ExternalResearchResult>;

export type ResearchGroundingReason =
  | 'grounded'
  | 'missing-citations'
  | 'empty-output'
  | 'search-failed'
  | 'search-unavailable';

export interface GroundedCitation {
  readonly url: string;
  readonly host: string;
}

export interface ResearchUnitEvidence {
  readonly source: string;
  readonly method: string;
  readonly query: string;
  readonly observedAt: string;
  readonly sources: readonly string[];
  readonly citations: readonly GroundedCitation[];
  readonly citationCount: number;
  readonly grounded: boolean;
  readonly reason: ResearchGroundingReason;
  readonly outcome: 'complete' | 'failed';
  readonly limitations?: string;
}

export interface ResearchUnitOutput {
  outcome: 'done' | 'failed';
  result: {
    result: {
      title: string;
      collectedAt: string;
      facts: string[];
      sources: string[];
      citations: GroundedCitation[];
    };
    evidence: ResearchUnitEvidence;
  };
  evidence: ResearchUnitEvidence;
}

/**
 * Extract verifiable HTTP(S) citations from research output.
 * Non-HTTP(S) schemes, malformed URLs, and hostless strings are rejected.
 */
export function extractGroundedCitations(output: string): GroundedCitation[] {
  const matches = output.match(/https?:\/\/[^\s<>"'`\]]+/g) ?? [];
  const seen = new Set<string>();
  const citations: GroundedCitation[] = [];
  for (const raw of matches) {
    const cleaned = raw.replace(/[),.;!?]+$/, '');
    try {
      const parsed = new URL(cleaned);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
      if (!parsed.hostname || !parsed.hostname.includes('.')) continue;
      const url = cleaned;
      if (seen.has(url)) continue;
      seen.add(url);
      citations.push({ url, host: parsed.hostname.toLowerCase() });
    } catch {
      // Ignore malformed URLs — never fabricate citations.
    }
  }
  return citations;
}

/**
 * VERB-RESEARCH-GROUNDED (0.4.12 P1):
 * Keeps the independent search result and its grounded citation envelope together.
 * - Requires at least one verifiable HTTP(S) citation (`grounded === true`) to exit `done`.
 * - Fails honestly (`outcome: 'failed'`) when search is unavailable (throws), returns `ok: false`,
 *   returns empty output, or produces ungrounded prose without verifiable citations.
 */
export async function researchUnitOutput(
  topic: string,
  search: ResearchInvoker = invokeResearch,
): Promise<ResearchUnitOutput> {
  const query = topic.trim();
  if (!query) throw new Error('verb-research input missing: ask');

  let response: ExternalResearchResult;
  try {
    response = await search(query);
  } catch (error) {
    const observedAt = new Date().toISOString();
    const message = error instanceof Error ? error.message : String(error);
    const evidence: ResearchUnitEvidence = {
      source: 'omni-crawl',
      method: 'independent omni-crawl search',
      query,
      observedAt,
      sources: [],
      citations: [],
      citationCount: 0,
      grounded: false,
      reason: 'search-unavailable',
      outcome: 'failed',
      limitations: `search unavailable: ${message}`,
    };
    return {
      outcome: 'failed',
      result: {
        result: { title: query, collectedAt: observedAt, facts: [], sources: [], citations: [] },
        evidence,
      },
      evidence,
    };
  }

  const trimmedOutput = response.output.trim();
  const citations = extractGroundedCitations(response.output);
  const sources = citations.map((citation) => citation.url);

  let reason: ResearchGroundingReason;
  let limitations: string | undefined = response.error;
  if (!response.ok) {
    reason = 'search-failed';
    limitations = response.error || 'search provider returned ok=false';
  } else if (!trimmedOutput) {
    reason = 'empty-output';
    limitations = response.error || 'search returned empty output';
  } else if (citations.length === 0) {
    reason = 'missing-citations';
    limitations = response.error || 'grounding citation required: no verifiable http(s) source URL found';
  } else {
    reason = 'grounded';
  }

  const complete = reason === 'grounded';
  const evidence: ResearchUnitEvidence = {
    source: response.skill,
    method: `independent ${response.skill} search`,
    query,
    observedAt: response.finishedAt,
    sources,
    citations,
    citationCount: citations.length,
    grounded: complete,
    reason,
    outcome: complete ? 'complete' : 'failed',
    ...(limitations ? { limitations } : {}),
  };
  return {
    outcome: complete ? 'done' : 'failed',
    result: {
      result: {
        title: query,
        collectedAt: response.finishedAt,
        facts: trimmedOutput ? [trimmedOutput] : [],
        sources,
        citations,
      },
      evidence,
    },
    evidence,
  };
}

export async function runResearchContext(
  context: GraphContext,
  recovery: Pick<StuckRunDeps, 'root' | 'processStartMs' | 'resume'> = {},
  search: ResearchInvoker = invokeResearch,
): Promise<ResearchUnitOutput> {
  if (context.graphId !== 'verb-research') throw new Error('invalid verb-research graph context');
  // VERB-RESEARCH-STUCK-RUN: stop + resume earlier verb-research runs whose runner died, and record their final states.
  // The sweep never blocks this run's own research: a failed sweep is reported on stderr and in its recovery record.
  try {
    const report = await recoverStuckVerbRuns({ ...recovery, repair: true });
    if (report.found.length > 0 || report.failures.length > 0) console.error(`verb-research stuck-run recovery: ${JSON.stringify(report)}`);
  } catch (error) {
    console.error(`verb-research stuck-run recovery failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  return researchUnitOutput(typeof context.input?.ask === 'string' ? context.input.ask : '', search);
}

async function run(): Promise<void> {
  const contextPath = process.env.ELANOUS_GRAPH_CONTEXT;
  if (!contextPath) throw new Error('ELANOUS_GRAPH_CONTEXT is required');
  const context = JSON.parse(readFileSync(contextPath, 'utf8')) as GraphContext;
  process.stdout.write(`${JSON.stringify(await runResearchContext(context))}\n`);
}

if (import.meta.main) {
  run().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
