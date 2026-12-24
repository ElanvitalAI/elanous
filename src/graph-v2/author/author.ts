import { parse, stringify } from 'yaml';
import { debug } from '../../debug/log.js';
import { graphRunCap, parseCapLevel } from '../../graph-runner/cap-inherit.js';
import { dryRunWizardGraph, generateGraphFromPrompt, type GraphWizardDeps, type GraphWizardRequest, type GraphWizardResult } from '../../graph-wizard/generate.js';
import { lintGraphShape, loadGraphShapePolicy } from '../../graph-wizard/graph-shape.js';
import { lintFailureReasons, loadFailureReasonPolicy } from '../../graph-wizard/failure-reason-lint.js';
import { lowerGraphV2 } from '../lower.js';
import { lintWeaveHumanDoors, validateGraphV2AgainstSchema } from '../schema.js';
import { checkScope, diffGraph, scopeReason } from './scope-lock.js';

export interface AuthorInput {
  request: string;
  currentYaml?: string;
  scope?: { nodeIds: string[] };
  attachments?: { kind: 'image-summary' | 'file-summary' | 'n8n-json' | 'url-summary'; text: string }[];
}
type Check = { pass: boolean; reason?: string };
type Checks = Record<'schema' | 'lint' | 'cap' | 'scope' | 'dryRun', Check>;
export interface AuthorResult {
  ok: boolean;
  draftYaml: string;
  diff: ReturnType<typeof diffGraph>;
  checks: Checks;
  applicable: boolean;
  reasons: string[];
}
const fail = (reason: string): Check => ({ pass: false, reason });

function runtimeInputIssues(nodes: Array<Record<string, unknown>>): string[] {
  const issues: string[] = [];
  const contextRefs = (value: unknown): string[] => {
    if (typeof value === 'string') return /^\$context(?:\.|$)/.test(value) ? [value] : [];
    if (Array.isArray(value)) return value.flatMap(contextRefs);
    if (value && typeof value === 'object') return Object.values(value).flatMap(contextRefs);
    return [];
  };
  for (const node of nodes) {
    const id = String(node.id);
    const input = node.with && typeof node.with === 'object' && !Array.isArray(node.with)
      ? node.with as Record<string, unknown> : {};
    for (const ref of contextRefs(input)) issues.push(`node ${id}: unbound graph input reference ${ref}`);
    if (node.type === 'store' && (['create', 'upsert', 'append', 'write'].includes(String(input.op)) || node.requires === 'store.write@1')
      && (typeof input.owner !== 'string' || !input.owner || input.ownerScoped !== true))
      issues.push(`node ${id}: store write requires an owner and ownerScoped: true`);
    if (node.type === 'classify') issues.push(`node ${id}: classify requires run input.arguments and input.classify`);
  }
  return issues;
}

export function authorGraph(input: AuthorInput, deps?: GraphWizardDeps): Promise<AuthorResult>;
export function authorGraph(input: GraphWizardRequest & { legacyWizard: true }, deps?: GraphWizardDeps): Promise<GraphWizardResult>;
export async function authorGraph(input: AuthorInput | (GraphWizardRequest & { legacyWizard: true }), deps: GraphWizardDeps = {}): Promise<AuthorResult | GraphWizardResult> {
  if ('legacyWizard' in input) {
    const { legacyWizard: _legacyWizard, ...request } = input;
    return generateGraphFromPrompt(request, deps);
  }
  let reasons: string[] = [];
  let result!: AuthorResult;
  for (let attempt = 0; attempt < 2; attempt++) {
    let yaml = '';
    let engineError = '';
    try {
      const prompt = [input.request, ...(!input.currentYaml ? [
        'Choose the lightest formation that fits the purpose: solo for work one Elan can do, coalition for complementary collaborators, captain-led fleet for coordinated delegation, voting for independent decisions, or relay for sequential handoffs. Explain the choice in the graph purpose. Never use a fleet when one Elan can do the work.',
      ] : []), 'A person approves before anything leaves: put a hitl node with the exits approved and rejected on every path to an execute, app-publish or notify node; a notify that the current graph already sends `to: owner` stays as it is. Quote every text that holds a comma or a colon.',
        'Each agent node — an Elan — names the account it uses (account:) and its per-run cost estimate (costUsd:), so the person can see the cost and the accounts before the draft goes live.',
        ...(input.attachments ?? []).map(a => `${a.kind}:\n${a.text}`),
        ...(input.scope ? [`Only change nodes: ${input.scope.nodeIds.join(', ')}; preserve all boundary exits and outside elements.`] : []),
        ...(reasons.length ? ['Fix these validation failures:', ...reasons] : [])].join('\n');
      yaml = (await generateGraphFromPrompt({ prompt, format: 'graph-v2', ...(input.currentYaml ? { currentYaml: input.currentYaml } : {}) }, deps)).yaml;
    } catch (error) { engineError = error instanceof Error ? error.message : String(error); }
    result = await validateAuthorDraft(yaml, input, engineError);
    reasons = result.reasons;
    if (result.applicable) break;
  }
  const failed = Object.entries(result.checks).filter(([, check]) => !check.pass).map(([name]) => name);
  const attachments = input.attachments ?? [];
  debug.log('canvas.author', 'result', {
    input: attachments.some(a => a.kind === 'n8n-json' || a.kind === 'url-summary') ? 'import'
      : attachments.some(a => a.kind === 'image-summary') ? 'image' : 'text',
    scope_nodes: input.scope?.nodeIds ?? [],
    accepted: result.applicable,
    rejected_reason: failed,
  }, { registeredSinks: true });
  return result;
}

/** Run the authoring checks against a draft from an LLM or a packaged template. */
export async function validateAuthorDraft(yaml: string, input: Pick<AuthorInput, 'currentYaml' | 'scope'> = {}, engineError = ''): Promise<AuthorResult> {
  const schema = validateGraphV2AgainstSchema(yaml);
  const checks: Checks = {
    schema: schema.ok && !engineError ? { pass: true } : fail(engineError || schema.issues.map(i => `${i.path}: ${i.message}`).join('; ')),
    lint: fail('schema validation required'), cap: fail('schema validation required'),
    scope: input.scope ? fail('scope validation requires valid YAML') : { pass: true },
    dryRun: fail('schema validation required'),
  };
  let diff: AuthorResult['diff'] = { added: [], removed: [], changed: [] };
  try { diff = diffGraph(input.currentYaml, yaml); }
  catch (error) { checks.schema = fail(`diff: ${error instanceof Error ? error.message : String(error)}`); }
  if (schema.ok && checks.schema.pass) {
    const lowered = lowerGraphV2(yaml);
    try {
      const raw = parse(yaml) as { nodes: Array<Record<string, unknown>>; edges: unknown[]; terminal?: string[] };
      const legacy = lowered.template
        ? { nodes: lowered.template.nodes.map(n => ({ ...raw.nodes.find(source => source.id === n.nodeId), ...n, node_id: n.nodeId })), edges: lowered.template.edges, terminal_nodes: lowered.template.terminalNodes }
        : { nodes: raw.nodes.map(n => ({ ...n, node_id: n.id, kind: n.type })), edges: raw.edges, terminal_nodes: raw.terminal };
      const shape = loadGraphShapePolicy();
      const failure = loadFailureReasonPolicy();
      const humanDoorIssues = lintWeaveHumanDoors(yaml);
      if (!shape.policy || !failure.policy) checks.lint = fail([...shape.errors, ...failure.errors].join('; '));
      else {
        const warnings = lintGraphShape(stringify(legacy), shape.policy).warnings;
        const findings = [...lintFailureReasons(legacy, failure.policy), ...humanDoorIssues];
        checks.lint = findings.length ? fail(findings.map(f => f.message).join('; ')) :
          warnings.length ? { pass: true, reason: warnings.map(w => w.message).join('; ') } : { pass: true };
      }
      if (lowered.template) {
        const parent = input.currentYaml ? lowerGraphV2(input.currentYaml).template : undefined;
        if (input.currentYaml && !parent) throw new Error('current graph cannot be lowered for cap validation');
        const v2 = lowered.template.v2;
        const defaultCap = v2 ? graphRunCap({ ...lowered.template, v2: { ...v2, cap: undefined } })?.effective : undefined;
        const parentCap = parent ? graphRunCap(parent)?.effective : defaultCap;
        const effective = graphRunCap(lowered.template, parentCap)?.effective;
        const declared = lowered.template.v2?.cap;
        const cap = declared === undefined ? undefined : parseCapLevel(declared);
        const over = cap !== undefined && effective !== undefined && cap > effective;
        const badNode = lowered.template.nodes.find(n => n.cap !== undefined && (parseCapLevel(String(n.cap)) ?? Infinity) > (effective ?? -1));
        checks.cap = over || badNode ? fail('declared cap exceeds inherited ceiling') : { pass: true };
      } else checks.cap = fail(lowered.errors.map(e => e.message).join('; '));
      if (!input.scope) checks.scope = { pass: true };
      else if (!input.currentYaml) checks.scope = fail('scope requires currentYaml');
      else {
        const scope = checkScope(input.currentYaml, yaml, input.scope.nodeIds);
        checks.scope = scope.pass ? { pass: true } : fail(scopeReason(scope)!);
      }
      if (!lowered.template || lowered.errors.length) checks.dryRun = fail(lowered.errors.map(e => `${e.path}: ${e.message}`).join('; '));
      else if (humanDoorIssues.length) checks.dryRun = fail('human approval paths must pass lint before dry-run');
      else {
        const runtimeIssues = runtimeInputIssues(raw.nodes);
        if (runtimeIssues.length) checks.dryRun = fail(runtimeIssues.join('; '));
        else {
          const run = await dryRunWizardGraph(yaml, '{}\n');
          checks.dryRun = run.status === 'done' ? { pass: true } : fail(`dry-run: ${run.status}${run.error ? ` — ${run.error}` : ''}`);
        }
      }
    } catch (error) { checks.dryRun = fail(String(error)); }
  }
  const reasons = Object.entries(checks).filter(([, value]) => !value.pass).map(([name, value]) => `${name}: ${value.reason ?? 'failed'}`);
  const applicable = reasons.length === 0;
  return { ok: applicable, draftYaml: yaml, diff, checks, applicable, reasons };
}
