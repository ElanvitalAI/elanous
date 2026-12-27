// CANVAS-HIRE-ELAN — the same five checks for an Elan draft (WORKFLOW-CANVAS §7a: schema · lint ⊕ policy · cap · scope
// lock · dry-run lowering) and the graph half of a hire through the CANVAS-EDIT-DIFF gate (diffGraphV2 ⊕ apply checks).
// Server side (fs): the draft bundle is written to a scratch dir and linted exactly as `eln loop agent lint` would.
//
// 세 얼굴: 관측 = HireCheckReport (check id · path · message per issue) — the wizard shows it under the preview ·
//          판단 근거 = lintAgentYaml ⊕ the template's own cap ⊕ the bundle's file set ⊕ lowerGraphV2 ·
//          수복과 인계 = a failed check keeps [고용] disabled with the reason; nothing is written outside the scratch dir.
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { DEFAULT_APPLY_CHECKS, diffGraphV2, type ApplyIssue, type V2Diff } from '../../graph-v2/author/apply-history.js';
import { AGENT_API_VERSION, lintAgentYaml } from './agent-yaml.js';
import { ELAN_TEMPLATES_DIR, type ElanDraftBundle, type ElanTemplateSource } from './agent-draft.js';

export interface HireIssue { readonly check: 'schema' | 'lint' | 'cap' | 'scope' | 'dry-run' | 'graph'; readonly path: string; readonly message: string }
export interface HireCheckReport { readonly ok: boolean; readonly issues: readonly HireIssue[]; readonly lintWarnings: readonly string[] }

const REPO_ROOT = join(import.meta.dir, '..', '..', '..');
const CAP_ORDER = ['L0', 'L1', 'L2', 'L3'];

/** Read a task template (agent.yaml ⊕ sibling files) from graphs/loop-agents/_templates/<name>/. */
export function readElanTemplate(name = 'mission', root = REPO_ROOT): ElanTemplateSource {
  const dir = join(root, ELAN_TEMPLATES_DIR, name);
  const files: Record<string, string> = {};
  for (const file of readdirSync(dir).sort()) {
    if (file === 'agent.yaml' || !statSync(join(dir, file)).isFile()) continue;
    files[file] = readFileSync(join(dir, file), 'utf8');
  }
  return { name, agentYaml: readFileSync(join(dir, 'agent.yaml'), 'utf8'), files };
}

const capOf = (yaml: string): string | null => {
  try { const v = (parse(yaml) as { task?: { cap?: unknown } } | null)?.task?.cap; return typeof v === 'string' ? v : null; } catch { return null; }
};

/** The five checks on an Elan draft bundle. `template` = what it was drafted from (cap ceiling · allowed sibling files). */
export function checkElanDraft(bundle: ElanDraftBundle, template: ElanTemplateSource): HireCheckReport {
  const issues: HireIssue[] = [];
  const agentYaml = bundle.files['agent.yaml'] ?? '';
  // ① schema — one YAML map · loop-agent@3 · task mode
  let doc: Record<string, unknown> | null = null;
  try { const v = parse(agentYaml); doc = v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null; }
  catch (error) { issues.push({ check: 'schema', path: 'agent.yaml', message: error instanceof Error ? error.message : String(error) }); }
  if (doc && doc.apiVersion !== AGENT_API_VERSION) issues.push({ check: 'schema', path: 'apiVersion', message: `must be ${AGENT_API_VERSION}` });
  if (doc && doc.mode !== 'task') issues.push({ check: 'schema', path: 'mode', message: 'a hired Elan is a task Elan (mode: task) — resident is a coordinator decision' });
  // ④ scope lock — only the bundle's own dir, only the template's file set ⊕ soul.md
  const allowed = new Set(['agent.yaml', 'soul.md', ...Object.keys(template.files)]);
  for (const name of Object.keys(bundle.files)) {
    if (!allowed.has(name) || name.includes('/') || name.startsWith('.')) issues.push({ check: 'scope', path: name, message: 'not a file of the template bundle' });
  }
  if (!bundle.dir.startsWith(`${ELAN_TEMPLATES_DIR}/`) || bundle.dir.split('/').length !== ELAN_TEMPLATES_DIR.split('/').length + 1) {
    issues.push({ check: 'scope', path: bundle.dir, message: `a draft lands only in ${ELAN_TEMPLATES_DIR}/<id>` });
  }
  // ③ cap — never above the template it was drafted from
  const baseCap = capOf(template.agentYaml); const cap = capOf(agentYaml);
  if (baseCap && cap && CAP_ORDER.indexOf(cap) > CAP_ORDER.indexOf(baseCap)) issues.push({ check: 'cap', path: 'task.cap', message: `${cap} is above the template's ${baseCap}` });
  // ② lint ⊕ ⑤ dry-run (compile) — in a scratch dir holding exactly the bundle
  const scratch = mkdtempSync(join(tmpdir(), 'elan-draft-'));
  let lintWarnings: string[] = [];
  try {
    for (const [name, text] of Object.entries(bundle.files)) if (!name.includes('/')) writeFileSync(join(scratch, name), text);
    const lint = lintAgentYaml(agentYaml, scratch, { overlayPath: false });
    lintWarnings = lint.warnings;
    for (const message of lint.errors) issues.push({ check: 'lint', path: 'agent.yaml', message });
    for (const message of lint.warnings) if (/unknown top-level key/u.test(message)) issues.push({ check: 'lint', path: 'agent.yaml', message });
    if (lint.errors.length === 0 && (!lint.compiled || lint.compiled.mode !== 'task')) issues.push({ check: 'dry-run', path: 'agent.yaml', message: 'did not compile to a task Elan' });
  } finally { rmSync(scratch, { recursive: true, force: true }); }
  return { ok: issues.length === 0, issues, lintWarnings };
}

export interface HireGraphReport { readonly ok: boolean; readonly diff: V2Diff; readonly issues: readonly ApplyIssue[] }

/** The weave half: the v2 diff the hire makes and the CANVAS-EDIT-DIFF apply gate (schema ⊕ lowering) on it — no apply. */
export function checkHireGraph(graphId: string, baseYaml: string, nextYaml: string): HireGraphReport {
  const diff = diffGraphV2(parse(baseYaml), parse(nextYaml));
  const ctx = { graphId, baseYaml, nextYaml, diff };
  const issues = DEFAULT_APPLY_CHECKS.flatMap((check) => check.run(ctx));
  // scope lock: a hire touches only nodes · edges · supervisors
  for (const op of diff.ops) {
    const head = typeof op.path[0] === 'string' ? op.path[0] : '';
    if (!['nodes', 'edges', 'supervisors'].includes(head)) issues.push({ check: 'scope', path: String(head), message: 'a hire changes only nodes · edges · supervisors' });
  }
  return { ok: issues.length === 0, diff, issues };
}
