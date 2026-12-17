// CANVAS-IMPORT-DROP (daemon side) — the real import doors for `importDrop` (src/graph-v2/import-drop.ts), wired once here
// so POST /v1/graphs/import runs the same doors the tests run. No converter lives here: each door is the existing function.
// A call target (n8n Execute Workflow `workflowId` · a plugin's MCP server name) maps to the installed graph unit of the
// same id (`<id>@^1` through the runner's unit resolver); an id with no installed unit stays unmapped and the door refuses it
// (→ a manual badge), never a guess.
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { lowerWorkflowDataToGraphV2 } from '../graph-unify/wf-data-bind.js';
import { resolveGraphUnit } from '../self-implement/graph-unit-resolver.js';
import type { WorkflowDefinition } from '../workflow-runtime/types.js';
import { importN8nCodeNode } from './code-node-import.js';
import type { ImportDoors } from './import-drop.js';
import { lowerUnitResolver } from './lower.js';
import { importClaudeCodePlugin } from './mcp-import.js';
import { importN8nExecuteWorkflow } from './n8n-import.js';

export interface InstalledUnitTarget { readonly call: string; readonly budget: number; readonly exits: readonly string[] }

/** The installed unit an import target names, or undefined (no unit of that id · unreadable · no exits). */
export function installedUnitTarget(id: string, callerDir?: string): InstalledUnitTarget | undefined {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(id)) return undefined;
  const call = `${id}@^1`;
  try {
    const unit = callerDir === undefined ? lowerUnitResolver()(call) : resolveGraphUnit(call, join(callerDir, 'graph-import.yaml'));
    const exits = unit.template.unit?.exits ?? [];
    const budget = unit.template.allowance?.innerSteps
      ?? unit.template.nodes.reduce((sum, node) => sum + node.maxVisits * (node.kind === 'subgraph' ? (node.budget?.innerSteps ?? 1) : 1), 0);
    return exits.length && Number.isSafeInteger(budget) && budget > 0 ? { call, budget, exits } : undefined;
  } catch {
    return undefined;
  }
}

/** Units for every call target a source names: n8n Execute Workflow ids · plugin MCP server names. */
function unitsFor(ids: readonly string[], callerDir?: string): Record<string, InstalledUnitTarget> {
  const units: Record<string, InstalledUnitTarget> = {};
  for (const id of ids) {
    const target = installedUnitTarget(id, callerDir);
    if (target) units[id] = target;
  }
  return units;
}

function jsonRecord(source: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(source);
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  } catch { return undefined; }
}

/** The daemon's doors. `callerDir` = an explicit fixture root. By default use the same roots as lowering. */
export function serverImportDoors(callerDir?: string): ImportDoors {
  return {
    n8nExecuteWorkflow: (source) => {
      const nodes = jsonRecord(source)?.nodes;
      const ids = (Array.isArray(nodes) ? nodes : []).flatMap((node) => {
        const id = (node as { parameters?: { workflowId?: unknown } } | null)?.parameters?.workflowId;
        return typeof id === 'string' ? [id] : [];
      });
      return importN8nExecuteWorkflow(source, { units: unitsFor(ids, callerDir) });
    },
    n8nCodeNode: (source) => importN8nCodeNode(source),
    wfYaml: (source) => lowerWorkflowDataToGraphV2(parseYaml(source) as WorkflowDefinition),
    plugin: (source) => {
      const servers = jsonRecord(source)?.mcpServers;
      const ids = servers && typeof servers === 'object' ? Object.keys(servers) : [];
      return importClaudeCodePlugin(source, { units: unitsFor(ids, callerDir) });
    },
  };
}
