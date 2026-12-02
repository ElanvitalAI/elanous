// SIM-WORLD supervisors · GRAPH-IMPORT-MCP-CC (0.4.12 P2 · GAP row 39):
// Verifies across seeds 1-5 & both engines (legacy + graph):
//   1) Claude Code plugin manifest & .mcp.json import produce valid elanous.dev/graph/v2 YAML that lowers with 0 errors
//   2) Multi-server manifests chain sequentially into done/failed terminals
//   3) Inline secret env literals and shell metacharacters fail closed with McpImportError
import { lowerGraphV2 } from '../../../graph-v2/lower.js';
import {
  McpImportError,
  importClaudeCodePlugin,
  importMcpServerConfig,
  loadMcpImportPolicy,
} from '../../../graph-v2/mcp-import.js';
import type {
  SimWorldScenario,
  SimWorldScenarioContext,
  SimWorldScenarioOutcome,
} from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function runGraphImportMcpCc(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const policy = loadMcpImportPolicy();
  const unitDecl = {
    call: 'market-quote@^1',
    budget: 2, // Source: packaged market-quote unit has one capability step and one terminal step.
    exits: ['done', 'rework', 'needs-human', 'failed'] as const,
  };
  const s1 = `srv-a-${ctx.seed}`;
  const s2 = `srv-b-${ctx.seed}`;

  const pluginYaml = importClaudeCodePlugin(
    JSON.stringify({
      name: `cc-plugin-s${ctx.seed}`,
      version: '1.0.0',
      description: `Seed ${ctx.seed} Claude Code plugin`,
      skills: [`skill-${ctx.seed}`],
      mcpServers: {
        [s1]: {
          type: 'stdio',
          command: 'npx',
          args: ['-y', '@example/server-a'],
          env: { TOKEN: '${EXAMPLE_TOKEN}' },
        },
        [s2]: {
          type: 'streamable-http',
          url: `https://mcp.example.internal/s${ctx.seed}`,
        },
      },
    }),
    {
      policy,
      units: { [s1]: unitDecl, [s2]: unitDecl },
    },
  );

  const lowered = lowerGraphV2(pluginYaml, { label: `cc-plugin-s${ctx.seed}` });
  if (lowered.errors.length > 0 || !lowered.template) {
    return fail('plugin-lower-failed', lowered.errors);
  }
  const edge1 = lowered.template.edges.find((e) => e.from === s1);
  const edge2 = lowered.template.edges.find((e) => e.from === s2);
  if (edge1?.map?.done !== s2 || edge2?.map?.done !== 'done') {
    return fail('unexpected-chain-edges', lowered.template.edges);
  }

  let secretBlocked = false;
  try {
    importMcpServerConfig(
      JSON.stringify({
        mcpServers: {
          [s1]: {
            command: 'npx',
            env: { SECRET: `literal-secret-${ctx.seed}` },
          },
        },
      }),
      { policy, units: { [s1]: unitDecl } },
    );
  } catch (err) {
    secretBlocked = err instanceof McpImportError;
  }
  if (!secretBlocked) {
    return fail('inline-secret-not-blocked', { seed: ctx.seed });
  }

  let shellBlocked = false;
  try {
    importMcpServerConfig(
      JSON.stringify({
        mcpServers: {
          [s1]: {
            command: 'npx && echo pwn',
          },
        },
      }),
      { policy, units: { [s1]: unitDecl } },
    );
  } catch (err) {
    shellBlocked = err instanceof McpImportError;
  }
  if (!shellBlocked) {
    return fail('shell-injection-not-blocked', { seed: ctx.seed });
  }

  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-GRAPH-IMPORT-MCP-CC',
    title: 'Claude Code plugin and .mcp.json importer produces valid graph-v2 YAML, lowers cleanly, and fails closed on inline secrets or unsafe commands',
    run: runGraphImportMcpCc,
  },
];
