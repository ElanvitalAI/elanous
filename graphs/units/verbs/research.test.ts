import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { ExternalResearchResult } from '../../../src/research-bridge/types.js';
import { runGraph } from '../../../src/graph-runner/runner.js';
import { parseGraphTemplateYaml } from '../../../src/self-implement/graph-yaml.js';
import { extractGroundedCitations, researchUnitOutput } from '../../../scripts/graph-units/verbs/research.js';

const RESEARCH_UNIT_PATH = resolve(import.meta.dir, 'research.yaml');

function graphContext(options: { env?: NodeJS.ProcessEnv }): Record<string, unknown> {
  const path = options.env?.ELANOUS_GRAPH_CONTEXT;
  if (!path) throw new Error('missing ELANOUS_GRAPH_CONTEXT');
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
}

function makeBashRunner(search: (topic: string) => Promise<ExternalResearchResult>) {
  return async (command: string, options: { env?: NodeJS.ProcessEnv }) => {
    const normalized = command.replaceAll('"', '').replaceAll("'", '');
    if (!normalized.includes('scripts/graph-units/verbs/research.ts')) {
      throw new Error(`unexpected command: ${command}`);
    }
    const ctx = graphContext(options);
    const input = ctx.input as { ask?: string };
    const result = await researchUnitOutput(input.ask ?? '', search);
    return { stdout: `${JSON.stringify(result)}\n`, stderr: '', exitCode: 0 };
  };
}

function parseNodeOutput(raw: unknown): { evidence?: Record<string, unknown> } | undefined {
  if (typeof raw === 'string') {
    return JSON.parse(raw) as { evidence?: Record<string, unknown> };
  }
  if (raw && typeof raw === 'object') {
    return raw as { evidence?: Record<string, unknown> };
  }
  return undefined;
}

describe('VERB-RESEARCH-GROUNDED (0.4.12 P1)', () => {
  test('research.yaml parses cleanly with grounded citation contract and done/failed exits', () => {
    const parsed = parseGraphTemplateYaml(readFileSync(RESEARCH_UNIT_PATH, 'utf8'), RESEARCH_UNIT_PATH);
    expect(parsed.errors).toEqual([]);
    expect(parsed.template?.graphId).toBe('verb-research');
    expect(parsed.template?.unit?.exits).toEqual(['done', 'failed']);
    const node = parsed.template?.nodes.find((n) => n.nodeId === 'research');
    expect(node?.recipe).toBe('cmd:research');
    expect(node?.contract?.outputs).toEqual(['outcome', 'result', 'evidence']);
  });

  test('extractGroundedCitations deduplicates valid http(s) URLs and ignores malformed/non-http links', () => {
    const text = [
      'See https://bun.sh/blog/bun-v1.4.3, and duplicate https://bun.sh/blog/bun-v1.4.3.',
      'Also http://example.org/docs/guide?a=1).',
      'Ignore ftp://files.example.org/a and javascript:alert(1) and https://localhost/local.',
    ].join('\n');
    const citations = extractGroundedCitations(text);
    expect(citations).toEqual([
      { url: 'https://bun.sh/blog/bun-v1.4.3', host: 'bun.sh' },
      { url: 'http://example.org/docs/guide?a=1', host: 'example.org' },
    ]);
  });

  test('success exit: grounded search with verifiable citation URLs exits done', async () => {
    const root = mkdtempSync(join(tmpdir(), 'verb-research-done-'));
    try {
      const state = await runGraph(RESEARCH_UNIT_PATH, {
        input: { ask: 'Bun 1.4.3 release notes' },
        quiet: true,
        routeGraphEvents: false,
        deps: {
          root,
          runBash: makeBashRunner(async (topic) => ({
            topic,
            skill: 'omni-crawl',
            startedAt: '2026-12-02T00:00:00.000Z',
            finishedAt: '2026-12-02T00:00:01.000Z',
            durationMs: 1000,
            ok: true,
            output: 'Verified release notes at https://bun.sh/blog/bun-v1.4.3 and https://github.com/oven-sh/bun/releases.',
          })),
        },
      });
      expect(state.status).toBe('done');
      expect(state.path).toEqual(['research', 'done']);
      const nodeOutput = parseNodeOutput(state.nodes.find((n) => n.nodeId === 'research')?.output);
      expect(nodeOutput?.evidence).toMatchObject({
        grounded: true,
        reason: 'grounded',
        citationCount: 2,
        outcome: 'complete',
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('honest failure exit: ungrounded output without citation URLs exits failed with missing-citations', async () => {
    const root = mkdtempSync(join(tmpdir(), 'verb-research-ungrounded-'));
    try {
      const state = await runGraph(RESEARCH_UNIT_PATH, {
        input: { ask: 'Uncited claims topic' },
        quiet: true,
        routeGraphEvents: false,
        deps: {
          root,
          runBash: makeBashRunner(async (topic) => ({
            topic,
            skill: 'omni-crawl',
            startedAt: '2026-12-02T00:00:00.000Z',
            finishedAt: '2026-12-02T00:00:01.000Z',
            durationMs: 500,
            ok: true,
            output: 'This prose claims many things without providing a single verifiable source link.',
          })),
        },
      });
      expect(state.path).toEqual(['research', 'failed']);
      const nodeOutput = parseNodeOutput(state.nodes.find((n) => n.nodeId === 'research')?.output);
      expect(nodeOutput?.evidence).toMatchObject({
        grounded: false,
        reason: 'missing-citations',
        citationCount: 0,
        outcome: 'failed',
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('honest failure exit: search unavailability (thrown error) exits failed without crashing', async () => {
    const root = mkdtempSync(join(tmpdir(), 'verb-research-unavailable-'));
    try {
      const state = await runGraph(RESEARCH_UNIT_PATH, {
        input: { ask: 'Offline query' },
        quiet: true,
        routeGraphEvents: false,
        deps: {
          root,
          runBash: makeBashRunner(async () => {
            throw new Error('ECONNREFUSED omni-crawl search endpoint unreachable');
          }),
        },
      });
      expect(state.path).toEqual(['research', 'failed']);
      const nodeOutput = parseNodeOutput(state.nodes.find((n) => n.nodeId === 'research')?.output);
      expect(nodeOutput?.evidence).toMatchObject({
        grounded: false,
        reason: 'search-unavailable',
        citationCount: 0,
        outcome: 'failed',
      });
      expect(String(nodeOutput?.evidence?.limitations ?? '')).toContain('ECONNREFUSED');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('honest failure exit: search ok=false returns search-failed', async () => {
    const out = await researchUnitOutput('rate-limited topic', async (topic) => ({
      topic,
      skill: 'omni-crawl',
      startedAt: '2026-12-02T00:00:00.000Z',
      finishedAt: '2026-12-02T00:00:01.000Z',
      durationMs: 100,
      ok: false,
      output: '',
      error: '429 rate limited',
    }));
    expect(out.outcome).toBe('failed');
    expect(out.evidence).toMatchObject({
      grounded: false,
      reason: 'search-failed',
      outcome: 'failed',
      limitations: '429 rate limited',
    });
  });
});
