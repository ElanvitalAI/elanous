// CANVAS-HIRE-ELAN ⊕ WEAVE-PROMOTE-TO-ELAN — one agent.yaml v3 draft writer (WORKFLOW-CANVAS §6 · WEAVE-DYNAMIC-ELAN §1 ⓑⓐⓔ).
//
// S: the canvas hires an Elan (wizard: name · title · soul · computer · brain · browser · skills · KPI) and a weave can be
//    promoted into an Elan template; both must end as an agent.yaml v3 the loop-agent linter accepts.
// C: a hand-written agent.yaml drifts from the template, and an «Auto» default written as a literal (a host, a model id)
//    pins a choice the router should make.
// Q: what is the one, pure (no fs) writer both doors share, so a draft is diffable, lintable and carries no literal?
// A: start from a task template (graphs/loop-agents/_templates/<t>/ · default `mission`) and overwrite only identity ·
//    manifest · soul · goal · ports · allow · (kpi); Auto = the key is omitted. The result is a file bundle
//    (agent.yaml ⊕ soul.md ⊕ the template's sibling files) and a new-file patch. Optional graph edit for «hire as node»
//    (`call: elan:<id>@^1`) or «hire as supervisor» (`supervisors:` · structural authority 0 by default).
//
// Pure: imports only `yaml` — the PWA wizard model uses it as is; checks (lint · five checks) run server side
// (src/loop-agent/v3/hire-checks.ts).
import { isMap, isScalar, isSeq, parseDocument, YAMLMap, YAMLSeq, type Document } from 'yaml';

export const ELAN_TEMPLATES_DIR = 'graphs/loop-agents/_templates';
const ID_RE = /^[a-z][a-z0-9-]{0,62}$/u;

export type BodyChoice = 'auto' | { readonly role: string };
export type BrainChoice = 'auto' | { readonly model?: string; readonly effort?: 'low' | 'medium' | 'high' };
export type BrowserChoice = 'none' | 'machine' | 'human';
export interface KpiChoice { readonly name: string; readonly direction: 'at_least' | 'at_most'; readonly target: number; readonly unit?: string }

export interface ElanDraftInput {
  readonly id: string;
  readonly title: string;
  /** One line of soul (purpose). */
  readonly soul: string;
  readonly goal?: string;
  readonly body?: BodyChoice;
  readonly brain?: BrainChoice;
  readonly browser?: BrowserChoice;
  readonly skills?: readonly string[];
  readonly kpi?: KpiChoice;
  /** Free text written into the description (promotion: «from weave <id>@<hash>»). */
  readonly description?: string;
  /** Weaves this Elan owns (promotion ⓔ · the weave points back with `supervisors:`). */
  readonly supervises?: readonly { readonly graph: string; readonly kpis: readonly string[] }[];
}

/** The task template a draft starts from: its agent.yaml and sibling files (soul.md · knowhow.md · pack.yaml …). */
export interface ElanTemplateSource {
  readonly name: string;
  readonly agentYaml: string;
  readonly files: Readonly<Record<string, string>>;
}

export interface ElanDraftBundle {
  /** Repo-relative directory of the new template. */
  readonly dir: string;
  /** File name → text (agent.yaml first). */
  readonly files: Readonly<Record<string, string>>;
  /** New-file unified patch of every file (what the preview shows). */
  readonly patch: string;
}

export function validDraftId(id: string): boolean { return ID_RE.test(id); }

function setIn(doc: Document, path: readonly string[], value: unknown): void { doc.setIn(path, doc.createNode(value)); }

/** agent.yaml v3 text for one hire/promotion — Auto choices omit their key. */
export function draftAgentYaml(input: ElanDraftInput, template: ElanTemplateSource): string {
  if (!validDraftId(input.id)) throw new Error(`elan id ${JSON.stringify(input.id)} must match ${ID_RE}`);
  const doc = parseDocument(template.agentYaml);
  if (!isMap(doc.contents)) throw new Error(`template ${template.name}: agent.yaml is not a map`);
  doc.commentBefore = ` Elan ${input.id} — ${input.title} · drafted from template «${template.name}» (CANVAS-HIRE-ELAN · agent-draft.ts).\n Auto choices are omitted keys: no host name, no model id unless the person picked one.`;
  setIn(doc, ['mode'], 'task');
  setIn(doc, ['manifest', 'name'], input.id);
  // Major 1 — what the weave refers to (`elan:<id>@^1` · `loop:<id>@1`).
  setIn(doc, ['manifest', 'version'], '1.0.0');
  setIn(doc, ['manifest', 'description'], input.description ?? `${input.title} — ${input.soul}`);
  setIn(doc, ['manifest', 'provides', 'agent'], input.id);
  setIn(doc, ['identity', 'id'], input.id);
  setIn(doc, ['identity', 'address'], input.id.toUpperCase());
  setIn(doc, ['identity', 'title'], input.title);
  setIn(doc, ['identity', 'soul'], 'soul.md');
  if (input.goal) setIn(doc, ['goal'], input.goal);
  if (doc.hasIn(['soul'])) setIn(doc, ['soul', 'purpose'], input.soul);

  // ── ports (Auto = omitted) ──
  const ports: Record<string, unknown> = {};
  if (input.body && input.body !== 'auto') ports.body = { role: input.body.role };
  if (input.brain && input.brain !== 'auto') {
    const brain = { ...(input.brain.model ? { model: input.brain.model } : {}), ...(input.brain.effort ? { effort: input.brain.effort } : {}) };
    if (Object.keys(brain).length) ports.brain = brain;
  }
  if (input.browser && input.browser !== 'none') ports.browser = { session: input.browser };
  doc.delete('ports');
  if (Object.keys(ports).length) setIn(doc, ['ports'], ports);
  if (input.supervises?.length) setIn(doc, ['supervises'], input.supervises.map((row) => ({ graph: row.graph, kpis: [...row.kpis] })));
  doc.delete('allow');
  if (input.skills?.length) setIn(doc, ['allow'], { skills: [...new Set(input.skills)] });

  // ── KPI (optional): a policy number ⊕ a kpis row ⊕ manifest.provides.kpis ──
  if (input.kpi) {
    const { name, direction, target, unit } = input.kpi;
    if (!/^[a-z][a-z0-9_]*$/u.test(name) || !Number.isFinite(target)) throw new Error(`kpi ${JSON.stringify(name)} must be snake_case with a finite target`);
    const policy = `${name}_target`;
    setIn(doc, ['policies', policy], target);
    const kpis = doc.get('kpis');
    const row = doc.createNode({ name, [direction]: `$policies.${policy}`, ...(unit ? { unit } : {}) });
    (row as YAMLMap).flow = true;
    if (isSeq(kpis)) {
      const at = kpis.items.findIndex((item) => isMap(item) && item.get('name') === name);
      if (at >= 0) kpis.items[at] = row; else kpis.items.push(row);
    } else setIn(doc, ['kpis'], [{ name, [direction]: `$policies.${policy}`, ...(unit ? { unit } : {}) }]);
    const provided = doc.getIn(['manifest', 'provides', 'kpis']);
    if (isSeq(provided)) { if (!provided.items.some((item) => String((item as { value?: unknown }).value ?? item) === name)) provided.add(name); }
    else setIn(doc, ['manifest', 'provides', 'kpis'], [name]);
  }
  return doc.toString({ lineWidth: 0 });
}

export function draftSoulMd(input: ElanDraftInput): string {
  return `# ${input.title} (${input.id})\n\n${input.soul}\n`;
}

/** New-file unified patch (`/dev/null` → path) for a bundle preview. */
export function newFilesPatch(dir: string, files: Readonly<Record<string, string>>): string {
  return Object.entries(files).map(([name, text]) => {
    const lines = text.endsWith('\n') ? text.slice(0, -1).split('\n') : text.split('\n');
    return [`--- /dev/null`, `+++ b/${dir}/${name}`, `@@ -0,0 +1,${lines.length} @@`, ...lines.map((line) => `+${line}`)].join('\n');
  }).join('\n') + '\n';
}

/** The full bundle: agent.yaml ⊕ soul.md ⊕ every other template sibling file (pack.yaml · knowhow.md …) copied as is. */
export function draftElanBundle(input: ElanDraftInput, template: ElanTemplateSource, baseDir = ELAN_TEMPLATES_DIR): ElanDraftBundle {
  const dir = `${baseDir}/${input.id}`;
  const files: Record<string, string> = { 'agent.yaml': draftAgentYaml(input, template), 'soul.md': draftSoulMd(input) };
  for (const [name, text] of Object.entries(template.files)) if (!(name in files)) files[name] = text;
  return { dir, files, patch: newFilesPatch(dir, files) };
}

// ── graph side: «hire as node» (ⓑ) / «hire as supervisor» (ⓐ) ──────────────────────────────────────────────────────

export type HirePlacement =
  | { readonly as: 'node'; readonly nodeId: string; readonly after: string; readonly goal: string; readonly innerSteps: number }
  /** Structural authority defaults to none: `hitl` only (escalate to a person) — add-node · reroute … are an explicit pick. */
  | { readonly as: 'supervisor'; readonly authority?: readonly string[] };

/**
 * The edited v2 weave for a hire. Node: a `subgraph` node `call: elan:<id>@^1` inserted after `after` (its one plain
 * successor edge is rewired through the new node · the cell leaves by outcome: done → the successor · failed → `failed`). Supervisor: one `supervisors:` row `loop:<id>@1`.
 * Comments and untouched keys survive (yaml Document edit, not a rebuild).
 */
export function hireGraphYaml(baseYaml: string, elanId: string, placement: HirePlacement): string {
  const doc = parseDocument(baseYaml);
  if (!isMap(doc.contents) || doc.get('apiVersion') !== 'elanous.dev/graph/v2') throw new Error('hire into a weave needs a graph/v2 document');
  if (placement.as === 'supervisor') {
    // The loader wants exactly one primary: the first supervisor of a weave is primary, a later one observes.
    const sups = doc.get('supervisors');
    const hasPrimary = isSeq(sups) && sups.items.some((item) => isMap(item) && item.get('role') === 'primary');
    const row = doc.createNode({ ref: `loop:${elanId}@1`, role: hasPrimary ? 'observer' : 'primary', scope: 'run', authority: placement.authority?.length ? [...placement.authority] : ['hitl'] });
    (row as YAMLMap).flow = true;
    if (isSeq(sups)) {
      if (sups.items.some((item) => isMap(item) && item.get('ref') === `loop:${elanId}@1`)) throw new Error(`loop:${elanId}@1 already supervises this weave`);
      sups.items.push(row);
    } else { const seq = new YAMLSeq(); seq.items.push(row); doc.set('supervisors', seq); }
    return doc.toString({ lineWidth: 0 });
  }
  const nodes = doc.get('nodes');
  const edges = doc.get('edges');
  if (!isSeq(nodes) || !isSeq(edges)) throw new Error('weave has no nodes/edges list');
  const ids = nodes.items.map((item) => (isMap(item) ? String(item.get('id')) : ''));
  if (!ids.includes(placement.after)) throw new Error(`no node ${placement.after} to hire after`);
  if (ids.includes(placement.nodeId)) throw new Error(`node id ${placement.nodeId} is taken`);
  const node = doc.createNode({ id: placement.nodeId, type: 'subgraph', call: `elan:${elanId}@^1`, with: { goal: placement.goal }, budget: { inner_steps: placement.innerSteps } });
  (node as YAMLMap).flow = true;
  nodes.items.splice(ids.indexOf(placement.after) + 1, 0, node);
  const outgoing = edges.items.filter((item) => isMap(item) && item.get('from') === placement.after && typeof item.get('to') === 'string' && !item.has('when') && !item.has('on'));
  if (outgoing.length !== 1) throw new Error(`hire after ${placement.after}: needs exactly one plain outgoing edge to rewire (found ${outgoing.length})`);
  const edge = outgoing[0] as YAMLMap;
  const target = edge.get('to') as string;
  edge.set('to', placement.nodeId);
  // the cell's exits (done · failed — graphs/loop-agents/_shared/elan-unit-frame.yaml) route by outcome: done → the old successor ·
  // failed → the weave's `failed` terminal — a dead Elan never looks like a success
  const terminals = doc.get('terminal');
  // a weave with no `failed` terminal would send a dead Elan down the success path — refuse the hire instead
  if (!(isSeq(terminals) && terminals.items.some((item) => (isScalar(item) ? item.value : item) === 'failed')))
    throw new Error('hire as node needs a `failed` terminal in the weave (the cell leaves by failed when its Elan dies or is refused)');
  const next = doc.createNode({ from: placement.nodeId, on: 'outcome', map: { done: target, failed: 'failed' } });
  (next as YAMLMap).flow = true;
  edges.items.splice(edges.items.indexOf(edge) + 1, 0, next);
  return doc.toString({ lineWidth: 0 });
}
