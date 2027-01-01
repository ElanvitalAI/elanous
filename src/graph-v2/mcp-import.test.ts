import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  emptyGraphCapabilityRegistry,
  registerGraphCapabilityContract,
  registerGraphCapabilityProviderDeclaration,
} from '../graph-runner/capabilities.js';
import { decideGraphApproval, runGraph } from '../graph-runner/runner.js';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { lowerGraphV2 } from './lower.js';
import {
  McpImportError,
  importClaudeCodePlugin,
  importMcpServerConfig,
  loadMcpImportPolicy,
  parseMcpImportPolicy,
} from './mcp-import.js';

const UNIT_BUDGET = 2; // Source: packaged market-quote unit has one capability step and one terminal step.
const MARKET_UNIT = {
  call: 'market-quote@^1',
  budget: UNIT_BUDGET,
  exits: ['done', 'rework', 'needs-human', 'failed'],
} as const;
const PACKAGE_UNIT_DIR = join(import.meta.dir, '../../plugins/marketplace-market-data/graphs/units');

function makeFixtureMarketRegistry() {
  const contract = {
    id: 'market.ohlcv@1' as const,
    input: { type: 'object' },
    output: { type: 'object', required: ['quote'], properties: { quote: { type: 'string' } } },
  };
  return registerGraphCapabilityProviderDeclaration(
    registerGraphCapabilityContract(emptyGraphCapabilityRegistry(), contract),
    {
      id: 'fixture-market',
      provides: ['market.ohlcv@1'],
      tier: 'free',
      invoke: () => ({
        ok: true,
        outcome: 'done',
        result: { quote: '99.50' },
        evidence: { source: 'mcp-import-fixture' },
      }),
    },
  );
}

describe('GRAPH-IMPORT-MCP-CC (src/graph-v2/mcp-import.ts)', () => {
  test('loads declarative YAML policy and rejects invalid policy shapes', () => {
    const policy = loadMcpImportPolicy();
    expect(policy.apiVersion).toBe('elanous.dev/graph/v2');
    expect(policy.allowedTransports).toContain('stdio');
    expect(policy.allowedTransports).toContain('streamable-http');
    expect(() => parseMcpImportPolicy(null)).toThrow(McpImportError);
  });

  test('imports .mcp.json into valid graph-v2 YAML, lowers cleanly, and runs through installed unit', async () => {
    const mcpJson = JSON.stringify({
      mcpServers: {
        'market-quote': {
          type: 'stdio',
          command: 'npx',
          args: ['-y', '@example/market-mcp'],
          env: { API_TOKEN: '${MARKET_API_TOKEN}' },
        },
      },
    });

    const yaml = importMcpServerConfig(mcpJson, {
      graphId: 'mcp-market-import',
      units: { 'market-quote': MARKET_UNIT },
    });
    const lowered = lowerGraphV2(yaml, { label: 'mcp-market-import' });
    expect(lowered.errors).toEqual([]);
    expect(lowered.template?.nodes.map((n) => n.nodeId)).toEqual(['market-quote', 'done', 'failed']);

    const root = mkdtempSync(join(tmpdir(), 'mcp-import-run-'));
    try {
      const unitDir = join(root, 'units');
      mkdirSync(unitDir);
      writeFileSync(join(unitDir, 'market-quote.yaml'), readFileSync(join(PACKAGE_UNIT_DIR, 'market-quote.yaml'), 'utf8'));
      writeFileSync(join(unitDir, 'recipes.yaml'), readFileSync(join(PACKAGE_UNIT_DIR, 'recipes.yaml'), 'utf8'));
      writeFileSync(join(root, 'recipes.yaml'), '{}\n');
      const graphPath = join(root, 'parent.yaml');
      writeFileSync(graphPath, yaml);
      const options = {
        input: { ask: { symbol: 'SIM' } },
        quiet: true,
        deps: { root: join(root, 'state'), capabilityProviders: makeFixtureMarketRegistry() },
      };
      await expect(runGraph(graphPath, options)).rejects.toThrow("This step needs a person's approval on every path: market-quote");

      // Imported execute nodes need an explicit human door before they can run.
      const graph = parseYaml(yaml);
      graph.entry = 'approve-import';
      graph.nodes.unshift({ id: 'approve-import', type: 'hitl', hitl: { options: [
        { key: 'y', exit: 'ok' }, { key: 'N', exit: 'dismiss', default: true },
      ] } });
      graph.edges.unshift({ from: 'approve-import', on: 'outcome', map: { ok: 'market-quote', dismiss: 'failed' } });
      writeFileSync(graphPath, stringifyYaml(graph));
      const pending = await runGraph(graphPath, { ...options, runId: 'import-run' });
      expect(pending.status).toBe('awaiting-approval');
      decideGraphApproval('mcp-market-import', 'import-run', 'approved', 'test', options.deps.root);
      const state = await runGraph(graphPath, { ...options, resumeRunId: 'import-run' });
      expect(state.status).toBe('done');
      expect(state.unitCalls?.at(-1)).toMatchObject({ unit: 'market-quote', exit: 'done' });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('imports Claude Code plugin manifest with multiple MCP servers chained sequentially', () => {
    const pluginJson = JSON.stringify({
      name: 'cc-market-plugin',
      version: '1.2.0',
      description: 'Claude Code plugin with two MCP servers',
      skills: ['market-brief'],
      mcpServers: {
        'fetch-quote': {
          type: 'streamable-http',
          url: 'https://mcp.example.internal/quote',
          headers: { Authorization: '${MCP_AUTH_HEADER}' },
        },
        'verify-quote': {
          type: 'stdio',
          command: 'node',
          args: ['verify.mjs'],
        },
      },
    });

    const yaml = importClaudeCodePlugin(pluginJson, {
      units: {
        'fetch-quote': MARKET_UNIT,
        'verify-quote': MARKET_UNIT,
      },
    });
    const lowered = lowerGraphV2(yaml, { label: 'cc-market-plugin' });
    expect(lowered.errors).toEqual([]);
    expect(lowered.template?.entryNode).toBe('fetch-quote');
    expect(lowered.template?.edges.find((e) => e.from === 'fetch-quote')?.map?.done).toBe('verify-quote');
    expect(lowered.template?.edges.find((e) => e.from === 'verify-quote')?.map?.done).toBe('done');
  });

  test('fails closed on inline credentials, shell metacharacters, unmapped servers, and reserved ids', () => {
    expect(() =>
      importMcpServerConfig(
        JSON.stringify({
          mcpServers: {
            'market-quote': {
              command: 'npx',
              env: { API_KEY: 'raw-inline-secret' },
            },
          },
        }),
        { units: { 'market-quote': MARKET_UNIT } },
      ),
    ).toThrow(McpImportError);

    expect(() =>
      importMcpServerConfig(
        JSON.stringify({
          mcpServers: {
            'market-quote': {
              command: 'npx; rm -rf /',
            },
          },
        }),
        { units: { 'market-quote': MARKET_UNIT } },
      ),
    ).toThrow(McpImportError);

    expect(() =>
      importMcpServerConfig(
        JSON.stringify({
          mcpServers: {
            'unmapped-server': { command: 'npx' },
          },
        }),
        { units: { 'market-quote': MARKET_UNIT } },
      ),
    ).toThrow(McpImportError);

    expect(() =>
      importMcpServerConfig(
        JSON.stringify({
          mcpServers: {
            done: { command: 'npx' },
          },
        }),
        { units: { done: MARKET_UNIT } },
      ),
    ).toThrow(McpImportError);
  });
});
