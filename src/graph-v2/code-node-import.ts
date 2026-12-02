// GRAPH-CODE-NODE-SANDBOX (D6) — Dify & n8n Code node importers.
// Both external workflow formats map into the EXISTING tool node `run: { code: { lang, file, egress? } }`
// with ZERO new node kinds added to `HARNESS_CORE_KINDS` or `WORKFLOW_CORE_KINDS`.
// Inline code (`data.code` in Dify · `parameters.jsCode`/`parameters.pythonCode` in n8n) is strictly refused.
import { parse as parseYaml } from 'yaml';
import type { CodeNodeRunSpec, CodeRunLang } from '../graph-kinds/registry.js';
import { validateCodeRunSpec } from './code-node-sandbox.js';

export type ImportedCodeSourceFormat = 'dify' | 'n8n';

export interface ImportedCodeToolNode {
  readonly sourceFormat: ImportedCodeSourceFormat;
  readonly graphId: string;
  readonly nodeId: string;
  /** Always maps onto the existing tool node surface (`run:`), never a new node kind. */
  readonly targetSurface: 'tool-run';
  readonly addedNewKind: false;
  readonly run: { readonly code: CodeNodeRunSpec };
}

export type CodeNodeImportResult =
  | { readonly ok: true; readonly node: ImportedCodeToolNode }
  | { readonly ok: false; readonly reason: string; readonly outcome: 'refused-inline' | 'refused-invalid' };

function asRecord(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function normalizeLang(raw: unknown): CodeRunLang | null {
  if (typeof raw !== 'string') return null;
  const low = raw.trim().toLowerCase();
  if (low === 'javascript' || low === 'js' || low === 'node') return 'javascript';
  if (low === 'typescript' || low === 'ts') return 'typescript';
  if (low === 'python' || low === 'python3' || low === 'py') return 'python';
  return null;
}

/** Import a Dify workflow Code node (`data.type === 'code'`) into tool node `run: { code: { lang, file } }`. */
export function importDifyCodeNode(source: string): CodeNodeImportResult {
  let doc: unknown;
  try { doc = parseYaml(source); }
  catch (err) { return { ok: false, outcome: 'refused-invalid', reason: `invalid dify source: ${err instanceof Error ? err.message : String(err)}` }; }
  const root = asRecord(doc);
  const workflow = asRecord(root?.workflow) ?? root;
  const graph = asRecord(workflow?.graph) ?? workflow;
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const codeNode = nodes.map(asRecord).find((n) => {
    const data = asRecord(n?.data);
    return data?.type === 'code' || n?.type === 'code';
  });
  if (!codeNode) return { ok: false, outcome: 'refused-invalid', reason: 'dify workflow contains no code node' };
  const data = asRecord(codeNode.data) ?? codeNode;
  if (data.code !== undefined && data.code !== null && String(data.code).trim() !== '') {
    return { ok: false, outcome: 'refused-inline', reason: 'inline-code-forbidden: dify data.code inline source is forbidden; use data.code_file' };
  }
  const lang = normalizeLang(data.code_language ?? data.lang);
  if (!lang) return { ok: false, outcome: 'refused-invalid', reason: `unsupported dify code_language: ${String(data.code_language ?? data.lang)}` };
  const file = data.code_file ?? data.file;
  const egress = Array.isArray(data.egress) ? data.egress : undefined;
  const validated = validateCodeRunSpec({ code: { lang, file, ...(egress ? { egress } : {}) } });
  if (!validated.ok) {
    return {
      ok: false,
      outcome: validated.outcome === 'refused-inline' ? 'refused-inline' : 'refused-invalid',
      reason: validated.reason,
    };
  }
  const graphId = typeof root?.app === 'object' && root.app && typeof (root.app as Record<string, unknown>).name === 'string'
    ? String((root.app as Record<string, unknown>).name)
    : typeof workflow?.id === 'string' ? workflow.id : 'dify-code-import';
  const nodeId = typeof codeNode.id === 'string' && codeNode.id.trim() ? codeNode.id.trim() : 'dify-code';
  return {
    ok: true,
    node: {
      sourceFormat: 'dify',
      graphId,
      nodeId,
      targetSurface: 'tool-run',
      addedNewKind: false,
      run: { code: validated.spec },
    },
  };
}

/** Import an n8n workflow Code node (`type === 'n8n-nodes-base.code'`) into tool node `run: { code: { lang, file } }`. */
export function importN8nCodeNode(source: string): CodeNodeImportResult {
  let doc: unknown;
  try { doc = JSON.parse(source); }
  catch (err) { return { ok: false, outcome: 'refused-invalid', reason: `invalid n8n JSON: ${err instanceof Error ? err.message : String(err)}` }; }
  const workflow = asRecord(doc);
  const nodes = Array.isArray(workflow?.nodes) ? workflow.nodes : [];
  const codeNode = nodes.map(asRecord).find((n) => n?.type === 'n8n-nodes-base.code');
  if (!codeNode) return { ok: false, outcome: 'refused-invalid', reason: 'n8n workflow contains no n8n-nodes-base.code node' };
  const params = asRecord(codeNode.parameters) ?? {};
  if ((params.jsCode !== undefined && String(params.jsCode).trim() !== '') ||
      (params.pythonCode !== undefined && String(params.pythonCode).trim() !== '') ||
      (params.code !== undefined && String(params.code).trim() !== '')) {
    return { ok: false, outcome: 'refused-inline', reason: 'inline-code-forbidden: n8n inline jsCode/pythonCode is forbidden; use parameters.codeFile' };
  }
  const lang = normalizeLang(params.language ?? params.lang ?? 'javascript');
  if (!lang) return { ok: false, outcome: 'refused-invalid', reason: `unsupported n8n code language: ${String(params.language ?? params.lang)}` };
  const file = params.codeFile ?? params.file;
  const egress = Array.isArray(params.egress) ? params.egress : undefined;
  const validated = validateCodeRunSpec({ code: { lang, file, ...(egress ? { egress } : {}) } });
  if (!validated.ok) {
    return {
      ok: false,
      outcome: validated.outcome === 'refused-inline' ? 'refused-inline' : 'refused-invalid',
      reason: validated.reason,
    };
  }
  const graphId = typeof workflow?.id === 'string' && workflow.id.trim() ? workflow.id.trim() : 'n8n-code-import';
  const nodeId = typeof codeNode.id === 'string' && codeNode.id.trim() ? codeNode.id.trim() : 'n8n-code';
  return {
    ok: true,
    node: {
      sourceFormat: 'n8n',
      graphId,
      nodeId,
      targetSurface: 'tool-run',
      addedNewKind: false,
      run: { code: validated.spec },
    },
  };
}
