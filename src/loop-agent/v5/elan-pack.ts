// Elan pack — the expertise an Elan carries (대표 12-02 22:3x «스스로 도메인 팩도 가져야»). The template (agent.yaml) is the genome,
// the world guide is the environment, the Elan pack is the domain: knowledge · recipes · verb bindings · capability providers ·
// tool list · judges (done-when probes) · examples · the places it needs from the world.
//
// Form: the existing pack form (a `version: 1` vocabulary YAML next to the agent — like graphs/policies/<x>-queue.yaml for
// mail-queue.observe) inside the agent plugin package — no new package format. No pack = the minimal pack (empty vocabulary),
// which grows by use.
// Growth: a lesson verified by done-when in `pack_promote_areas` distinct areas becomes a new pack version (an append-only
// growth layer beside the Elan state · the base file is never rewritten). Rollback = one line; later versions keep counting up.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { parseGraphTemplateYaml, type GraphTemplateSpec } from '../../self-implement/graph-yaml.js';
import { resolveVerb, shippedVerbCatalog } from '../../graph-runner/verb-catalog.js';

export interface ElanRecipe { readonly id: string; readonly when: readonly string[]; readonly steps: readonly string[]; readonly rung: string | null; readonly delegate?: 'fleet-conductor' | /** the task makes no pull request: its body stays on the world host */ 'never' }
export interface ElanJudge {
  readonly describe: string;
  readonly resultContains: string | null;
  /** ELAN-ENVELOPE-JUDGE: done = a valid elan-artifact@1 envelope this attempt wrote in the run's bodies (read from the files —
   *  the copilot's rule «checked on the files, never on the reply»). When set, result_contains is not read. */
  readonly envelopes: boolean;
}
export interface ElanPackBase {
  readonly domain: string;
  readonly knowledge: readonly string[];
  readonly recipes: readonly ElanRecipe[];
  readonly verbs: Readonly<Record<string, string>>;
  readonly capabilities: readonly string[];
  readonly tools: readonly string[];
  readonly judges: Readonly<Record<string, ElanJudge>>;
  readonly examples: readonly { readonly goal: string; readonly doneWhen: readonly string[] }[];
  /** Places the world must name (ElanWorld.locations) for this domain — repo · train · gate … */
  readonly needs: readonly string[];
  /** The Elan's own workflow (graph runner v2 YAML) — a file next to the pack · null = the default one-work-step workflow. */
  readonly workflow: string | null;
}
export interface ElanPackLesson { readonly version: number; readonly key: string; readonly text: string; readonly areas: readonly string[] }
export interface ElanPack extends ElanPackBase {
  /** 1 = the base · each growth line +1. */
  readonly version: number;
  /** Active grown lessons (after rollbacks). */
  readonly lessons: readonly ElanPackLesson[];
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()).map(x => x.trim()) : []);

/** Parse the pack text ('' = the minimal pack of `domain`). Errors are listed, never guessed around. */
export function parseElanPack(text: string, domain: string): { pack: ElanPackBase | null; errors: string[] } {
  const errors: string[] = [];
  if (!text.trim()) return { pack: { domain, knowledge: [], recipes: [], verbs: {}, capabilities: [], tools: [], judges: {}, examples: [], needs: [], workflow: null }, errors };
  let j: Record<string, unknown> = {};
  try { const v = parseYaml(text) as unknown; if (isObj(v)) j = v; else errors.push('Elan pack: not a mapping'); } catch (e) { errors.push(`Elan pack: ${e instanceof Error ? e.message : String(e)}`); }
  if (j.version !== 1) errors.push('Elan pack: version: 1 is required');
  const recipes: ElanRecipe[] = [];
  (Array.isArray(j.recipes) ? j.recipes : []).forEach((raw, i) => {
    const r = isObj(raw) ? raw : {};
    const id = str(r.id);
    if (!/^[a-z][a-z0-9-]{0,62}$/u.test(id)) { errors.push(`recipes[${i}].id is required`); return; }
    const when = strs(r.when); const steps = strs(r.steps);
    if (!when.length) errors.push(`recipes ${id}: when needs at least one word (what the goal says)`);
    if (!steps.length) errors.push(`recipes ${id}: steps needs at least one step`);
    if (r.delegate !== undefined && r.delegate !== 'fleet-conductor' && r.delegate !== 'never') errors.push(`recipes ${id}: unknown delegate`);
    recipes.push({ id, when, steps, rung: str(r.rung) || null,
      ...(r.delegate === 'fleet-conductor' || r.delegate === 'never' ? { delegate: r.delegate } : {}) });
  });
  const judges: Record<string, ElanJudge> = {};
  if (isObj(j.judges)) for (const [k, v] of Object.entries(j.judges)) {
    const o = isObj(v) ? v : {};
    if (!str(o.describe)) errors.push(`judges.${k}.describe is required (what «done» means)`);
    judges[k] = { describe: str(o.describe), resultContains: str(o.result_contains) || null, envelopes: o.envelopes === true };
  }
  const verbs: Record<string, string> = {};
  if (isObj(j.verbs)) {
    // HARNESS-TO-GRAPH-COMPLETE slice 1 — a verb binding names one of the seven verbs (graphs/units/verbs/verbs.yaml);
    // an alias (대표 «collect») is stored under the canonical verb so organs resolve one name.
    const { catalog, errors: catalogErrors } = shippedVerbCatalog();
    for (const e of catalogErrors) errors.push(`verbs: ${e}`);
    for (const [k, v] of Object.entries(j.verbs)) {
      if (!str(v) || !catalog) continue;
      const entry = resolveVerb(catalog, k);
      if (!entry) { errors.push(`verbs.${k}: not one of the verbs (${catalog.verbs.map(x => x.verb).join(' · ')})`); continue; }
      if (Object.hasOwn(verbs, entry.verb)) { errors.push(`verbs.${k}: binds ${entry.verb} twice`); continue; }
      verbs[entry.verb] = str(v);
    }
  }
  const examples = (Array.isArray(j.examples) ? j.examples : []).filter(isObj).map(e => ({ goal: str(e.goal), doneWhen: strs(e.done_when) }));
  const workflow = j.workflow === undefined ? null : str(j.workflow);
  if (workflow !== null && (!/^[A-Za-z0-9][A-Za-z0-9._-]*\.ya?ml$/u.test(workflow))) errors.push('workflow must be a YAML file name next to the pack');
  if (errors.length) return { pack: null, errors };
  return { pack: { domain: str(j.domain) || domain, knowledge: strs(j.knowledge), recipes, verbs, capabilities: strs(j.capabilities), tools: strs(j.tools), judges, examples, needs: strs(j.needs), workflow }, errors };
}

type GrowthLine =
  | { type: 'candidate'; key: string; text: string; area: string; at: string }
  | { type: 'version'; version: number; key: string; text: string; areas: string[]; at: string }
  | { type: 'rollback'; to: number; version: number; at: string };

const growthFile = (packRoot: string, template: string): string => join(packRoot, template, 'growth.jsonl');

function readGrowth(packRoot: string, template: string): GrowthLine[] {
  const f = growthFile(packRoot, template);
  if (!existsSync(f)) return [];
  return readFileSync(f, 'utf8').split('\n').filter(Boolean).flatMap(l => { try { return [JSON.parse(l) as GrowthLine]; } catch { return []; } });
}

/** The pack now: base ⊕ the active growth lessons (rollbacks applied). */
export function loadElanPack(base: ElanPackBase, packRoot: string, template: string): ElanPack {
  let version = 1; let lessons: ElanPackLesson[] = [];
  for (const g of readGrowth(packRoot, template)) {
    if (g.type === 'version') { version = g.version; lessons.push({ version: g.version, key: g.key, text: g.text, areas: g.areas }); }
    else if (g.type === 'rollback') { version = g.version; lessons = lessons.filter(l => l.version <= g.to); }
  }
  return { ...base, version, lessons };
}

/** A lesson verified by done-when in `area`. Returns the new pack version when it crossed `promoteAreas` distinct areas. */
export function growElanPack(packRoot: string, template: string, lesson: { key: string; text: string; area: string }, promoteAreas: number, now: Date): number | null {
  const f = growthFile(packRoot, template);
  mkdirSync(join(packRoot, template), { recursive: true });
  const lines = readGrowth(packRoot, template);
  const at = now.toISOString();
  appendFileSync(f, `${JSON.stringify({ type: 'candidate', key: lesson.key, text: lesson.text, area: lesson.area, at } satisfies GrowthLine)}\n`);
  const areas = new Set([lesson.area, ...lines.filter((l): l is Extract<GrowthLine, { type: 'candidate' }> => l.type === 'candidate' && l.key === lesson.key && l.text === lesson.text).map(l => l.area)]);
  const current = loadElanPack({ domain: '', knowledge: [], recipes: [], verbs: {}, capabilities: [], tools: [], judges: {}, examples: [], needs: [], workflow: null }, packRoot, template);
  if (areas.size < promoteAreas || current.lessons.some(l => l.key === lesson.key && l.text === lesson.text)) return null;
  const top = Math.max(current.version, ...lines.map(l => (l.type === 'candidate' ? 0 : l.version)));
  const version = top + 1;
  appendFileSync(f, `${JSON.stringify({ type: 'version', version, key: lesson.key, text: lesson.text, areas: [...areas].sort(), at } satisfies GrowthLine)}\n`);
  return version;
}

/** Roll the pack back to `to` (lessons above it go inactive) — the rollback itself is a new version number. */
export function rollbackElanPack(packRoot: string, template: string, to: number, now: Date): number {
  const lines = readGrowth(packRoot, template);
  const top = Math.max(1, ...lines.map(l => (l.type === 'candidate' ? 0 : l.version)));
  const version = top + 1;
  mkdirSync(join(packRoot, template), { recursive: true });
  appendFileSync(growthFile(packRoot, template), `${JSON.stringify({ type: 'rollback', to, version, at: now.toISOString() } satisfies GrowthLine)}\n`);
  return version;
}

/** Recipes whose `when` words appear in the goal (case-insensitive). */
export function recipesFor(pack: ElanPackBase, goal: string): ElanRecipe[] {
  const g = goal.toLowerCase();
  return pack.recipes.filter(r => r.when.some(w => g.includes(w.toLowerCase())));
}

// ---------- the Elan's own workflow (graph runner v2 YAML · 대표 23:1x «스스로 그래프나 워크플로도») ----------

/** The default workflow: one work step, then the done-when judge. */
export const DEFAULT_ELAN_WORKFLOW = [
  'graph_id: elan-default', 'version: 1', 'entry_node: work', 'terminal_nodes: [done, failed]', 'nodes:',
  "  - { node_id: work, kind: agent, recipe: 'handler:elan-work', max_visits: 1 }",
  "  - { node_id: judge, kind: judge, recipe: 'handler:elan-done-when', max_visits: 1 }",
  "  - { node_id: done, kind: gate, recipe: 'handler:elan-end', max_visits: 1 }",
  "  - { node_id: failed, kind: gate, recipe: 'handler:elan-end', max_visits: 1 }",
  'edges:', '  - { from: work, on: outcome, map: { ok: judge, fail: failed } }', '  - { from: judge, on: outcome, map: { ok: done, fail: failed } }',
].join('\n');

export function parseElanWorkflow(text: string): { graph: GraphTemplateSpec | null; errors: string[] } {
  const r = parseGraphTemplateYaml(text || DEFAULT_ELAN_WORKFLOW, 'elan-workflow');
  if (!r.template || r.errors.length) return { graph: null, errors: r.errors.map(e => `${e.path}: ${e.message}`) };
  return { graph: r.template, errors: [] };
}

export const skillOf = (node: GraphTemplateSpec['nodes'][number]): string | null => {
  const input = node.input as { skill?: unknown } | undefined;
  return typeof input?.skill === 'string' && input.skill.trim() ? input.skill.trim() : null;
};

/** An `handler:elan-approval` node's card text (`input.card`) · null = the node id is the card. */
export const approvalCardOf = (node: GraphTemplateSpec['nodes'][number]): string | null => {
  const input = node.input as { card?: unknown } | undefined;
  return typeof input?.card === 'string' && input.card.trim() ? input.card.trim() : null;
};

/** A `handler:elan-work` node's scope (`input.units` · the work units it runs) · null = every unit. */
export const workUnitsOf = (node: GraphTemplateSpec['nodes'][number]): string[] | null => {
  const input = node.input as { units?: unknown } | undefined;
  return Array.isArray(input?.units) ? input.units.filter((u): u is string => typeof u === 'string' && !!u.trim()).map(u => u.trim()) : null;
};

/** Skills a workflow calls (`handler:elan-skill` nodes · `input.skill`). */
export function workflowSkills(graph: GraphTemplateSpec): string[] {
  return graph.nodes.filter(n => n.recipe === 'handler:elan-skill').map(skillOf).filter((s): s is string => !!s);
}

/** An `handler:elan-graph` node's body graph (`input.graph` · a repo-relative graph YAML such as the harness graph) · null = none. */
export const bodyGraphOf = (node: GraphTemplateSpec['nodes'][number]): string | null => {
  const input = node.input as { graph?: unknown } | undefined;
  return typeof input?.graph === 'string' && input.graph.trim() ? input.graph.trim() : null;
};
