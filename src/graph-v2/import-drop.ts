// CANVAS-IMPORT-DROP (WORKFLOW-CANVAS §7b · SYNTHESIS §4) — a file dropped on the canvas goes through the EXISTING import
// doors once and comes back as a graph.yaml v2 ⊕ a mapping report whose «manual» items the canvas shows as badges.
//
// Doors (no new converter here — this file only routes a dropped file to them and gathers their verdicts):
//   n8n JSON      → src/graph-v2/n8n-import.ts `importN8nExecuteWorkflow` (the graph) ⊕ code-node-import.ts `importN8nCodeNode`
//                   (each Code node: inline JS/Python is refused → a manual item, the inline body is never carried over)
//   wf YAML       → src/graph-unify/wf-data-bind.ts `lowerWorkflowDataToGraphV2`
//   plugin.json   → src/graph-v2/mcp-import.ts `importClaudeCodePlugin`
//   graph.yaml v2 → as is (already canon)
// The doors read the file system (policy · code sandbox), so they are injected: the daemon passes the real ones
// (src/graph-v2/import-doors.ts · POST /v1/graphs/import), tests pass the real functions too. The dropped file is input only: nothing here keeps it — the result holds the v2 text and
// the report, never the source text, credentials or inline code.
// Pure: no React, no window (static export).

import { parse as parseYaml } from 'yaml';

export type DropFormat = 'n8n' | 'wf-yaml' | 'plugin' | 'graph-v2' | 'unknown';

export interface ImportManualItem {
  /** The source node the item is about (null = the whole file). */
  node: string | null;
  reason: string;
}

/** SYNTHESIS §4 `origin.mapping_report` — what was mapped, what was left to a person, what was dropped, why it was refused. */
export interface MappingReport {
  format: DropFormat;
  mapped: string[];
  manual: ImportManualItem[];
  dropped: string[];
  rejected: string | null;
}

export type CodeDoorVerdict = { ok: true } | { ok: false; outcome: string; reason: string };

export interface ImportDoors {
  /** n8n Execute Workflow → v2 YAML (throws on refusal). */
  n8nExecuteWorkflow(source: string): string;
  /** n8n Code node → tool-node verdict (inline code = refused-inline). */
  n8nCodeNode(source: string): CodeDoorVerdict;
  /** wf DAG YAML → v2 YAML. */
  wfYaml(source: string): { ok: true; yaml: string } | { ok: false; reason: string };
  /** Plugin manifest → v2 YAML (throws on refusal). */
  plugin(source: string): string;
}

export interface CanvasBadge { nodeId: string | null; text: string }

export interface ImportDropResult {
  format: DropFormat;
  /** The v2 text the canvas draws (null = the doors produced no graph — the report says why). */
  graphYaml: string | null;
  /** Node ids of the drawn graph, in graph order. */
  nodes: string[];
  report: MappingReport;
  /** One badge per manual item — on its node when that node is drawn, else on the graph. */
  badges: CanvasBadge[];
}

const N8N_EXECUTE = 'n8n-nodes-base.executeWorkflow';
const N8N_CODE = 'n8n-nodes-base.code';
/** Workflow keys the Execute Workflow door decides on itself (the rest is reported as dropped, not smuggled through). */
const N8N_PASS_KEYS = ['id', 'name', 'active', 'versionId', 'meta', 'tags'];

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function tryJson(text: string): unknown {
  try { return JSON.parse(text); } catch { return undefined; }
}

function tryYaml(text: string): unknown {
  try { return parseYaml(text); } catch { return undefined; }
}

/** What a dropped file is, by name and shape. */
export function classifyDrop(name: string, text: string): DropFormat {
  const lower = name.toLowerCase();
  if (lower.endsWith('.json')) {
    const doc = record(tryJson(text));
    if (!doc) return 'unknown';
    const nodes = Array.isArray(doc.nodes) ? doc.nodes : null;
    // n8n core and community node types («n8n-nodes-base.*» · «@scope/n8n-nodes-*.*» · «n8n-nodes-<pkg>.*»), or the export's connections map.
    const n8nType = (node: unknown) => typeof record(node)?.type === 'string' && /(^|\/)n8n-nodes-[\w-]+\./u.test(String(record(node)!.type));
    if (nodes && (nodes.some(n8nType) || (record(doc.connections) !== null && nodes.every((node) => typeof record(node)?.type === 'string')))) return 'n8n';
    if (record(doc.mcpServers) && typeof doc.name === 'string') return 'plugin';
    return 'unknown';
  }
  if (lower.endsWith('.yaml') || lower.endsWith('.yml')) {
    const doc = record(tryYaml(text));
    if (!doc) return 'unknown';
    if (doc.apiVersion === 'elanous.dev/graph/v2') return 'graph-v2';
    if (Array.isArray(doc.nodes) && doc.nodes.every((node) => typeof record(node)?.id === 'string')) return 'wf-yaml';
  }
  return 'unknown';
}

function graphNodes(yamlText: string | null): string[] {
  if (!yamlText) return [];
  const doc = record(tryYaml(yamlText));
  return (Array.isArray(doc?.nodes) ? doc!.nodes : []).flatMap((node) => {
    const id = record(node)?.id;
    return typeof id === 'string' ? [id] : [];
  });
}

function nodeName(node: Record<string, unknown>): string {
  return typeof node.id === 'string' && node.id ? node.id : typeof node.name === 'string' ? node.name : '(unnamed)';
}

function importN8n(text: string, doors: ImportDoors, report: MappingReport): string | null {
  const workflow = record(tryJson(text));
  if (!workflow) { report.rejected = 'invalid n8n workflow JSON'; return null; }
  const nodes = (Array.isArray(workflow.nodes) ? workflow.nodes : []).map(record).filter((node): node is Record<string, unknown> => node !== null);
  const executes = nodes.filter((node) => node.type === N8N_EXECUTE);
  for (const key of ['connections', 'settings', 'pinData', 'staticData']) {
    const value = workflow[key];
    const empty = value === undefined || value === null || (record(value) !== null && Object.keys(record(value)!).length === 0);
    if (!empty) report.dropped.push(key);
  }
  for (const node of nodes) {
    if (node.type === N8N_EXECUTE) continue;
    const name = nodeName(node);
    if (node.type === N8N_CODE) {
      const verdict = doors.n8nCodeNode(JSON.stringify({ id: workflow.id, nodes: [node] }));
      if (verdict.ok) {
        // The code door accepted a file-backed node, but the graph door draws only the Execute Workflow — say so, not vanish.
        report.manual.push({ node: name, reason: 'file-backed code accepted by the code door — add it to the graph as a tool node (run.code.file)' });
      } else if (verdict.outcome === 'refused-inline') {
        report.manual.push({ node: name, reason: 'inline code not imported — move the body into a file and reference it (run.code.file)' });
      } else report.manual.push({ node: name, reason: verdict.reason });
      continue;
    }
    report.manual.push({ node: name, reason: `no import door for ${String(node.type)} yet` });
  }
  if (executes.length !== 1) {
    report.manual.push({ node: null, reason: executes.length === 0
      ? 'no Execute Workflow node — nothing for the n8n door to turn into a graph'
      : `${executes.length} Execute Workflow nodes — the n8n door takes one per graph; split the export` });
    return null;
  }
  const single: Record<string, unknown> = { nodes: [executes[0]] };
  for (const key of N8N_PASS_KEYS) if (workflow[key] !== undefined) single[key] = workflow[key];
  try {
    const yamlText = doors.n8nExecuteWorkflow(JSON.stringify(single));
    report.mapped.unshift(nodeName(executes[0]!));
    return yamlText;
  } catch (error) {
    report.rejected = message(error);
    return null;
  }
}

/** Run the door for one dropped file — once — and gather the graph, the report and the badges. */
export function importDrop(file: { name: string; text: string }, doors: ImportDoors): ImportDropResult {
  const format = classifyDrop(file.name, file.text);
  const report: MappingReport = { format, mapped: [], manual: [], dropped: [], rejected: null };
  let graphYaml: string | null = null;
  if (format === 'n8n') graphYaml = importN8n(file.text, doors, report);
  else if (format === 'wf-yaml') {
    try {
      const lowered = doors.wfYaml(file.text);
      if (lowered.ok) graphYaml = lowered.yaml;
      else report.rejected = lowered.reason;
    } catch (error) { report.rejected = message(error); }
  } else if (format === 'plugin') {
    try { graphYaml = doors.plugin(file.text); } catch (error) { report.rejected = message(error); }
  } else if (format === 'graph-v2') graphYaml = file.text;
  else report.rejected = 'not an n8n export, a wf YAML, a plugin manifest or a graph.yaml v2';
  const nodes = graphNodes(graphYaml);
  if (format !== 'n8n') report.mapped.push(...nodes);
  if (report.rejected) report.manual.push({ node: null, reason: `import refused: ${report.rejected}` });
  const drawn = new Set(nodes);
  const badges = report.manual.map((item) => ({
    nodeId: item.node !== null && drawn.has(item.node) ? item.node : null,
    text: item.node !== null ? `${item.node}: ${item.reason}` : item.reason,
  }));
  return { format, graphYaml, nodes, report, badges };
}
