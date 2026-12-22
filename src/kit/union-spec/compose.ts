// CAPTAIN-COMPOSE: the captain turns a mission into a Union spec by varying a shipped template (내부 문서 `WEAVE-DYNAMIC-ELAN` §10).
// Observation = one row per composition (template · model calls · changes · refusals); judgment = the Union parser and lint, the same door
// every hand-written spec passes; recovery = a refused variation falls back to the template as it is, never to a second model call.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse, stringify } from 'yaml';
import { loadUnionMapPolicy } from './map-reduce.js';
import { parseUnionSpec, type UnionRow, type UnionSpec } from './schema.js';

const GRAPHS = resolve(import.meta.dir, '../../../graphs');
export interface UnionComposePolicy { templates: Readonly<Record<string, string>>; maxMissionChars: number; captainWaitMs: number; tools: readonly string[] }
export function loadUnionComposePolicy(): UnionComposePolicy {
  const p = parse(readFileSync(join(GRAPHS, 'policies/union-compose.yaml'), 'utf8'));
  const templates = p?.templates;
  if (!Array.isArray(p?.tools) || p.tools.some((t: unknown) => typeof t !== 'string')) throw new Error('Invalid union-compose tools');
  if (!templates || !Object.keys(templates).length || Object.values(templates).some(t => typeof t !== 'string' || !/^[a-z0-9-]+$/.test(t)) ||
      [p.max_mission_chars, p.captain_wait_ms].some(n => !Number.isInteger(n) || n < 1)) throw new Error('Invalid union-compose policy');
  return { templates, maxMissionChars: p.max_mission_chars, captainWaitMs: p.captain_wait_ms, tools: p.tools };
}
export const readUnionTemplate = (name: string): string => readFileSync(join(GRAPHS, 'unions/templates', `${name}.yaml`), 'utf8');

export interface UnionMission {
  /** Unique per mission: the Union ledger is keyed by it. */
  name: string; goal: string;
  /** Completion kind — picks the template by policy. */
  kind: string;
  paths: readonly string[]; risk?: 'low' | 'medium' | 'high'; cell?: string;
  /** Let the captain vary the template. Absent = the template as it is, with no model call. */
  vary?: boolean;
}
export interface UnionComposition {
  spec: UnionSpec; yaml: string; template: string; modelCalls: 0 | 1;
  /** Top-level facts the captain changed, `path: before → after`. */
  changes: string[];
  /** Why the captain's variation was not used. */
  refused: string[]; clamped: string[];
  /** The captain's own words when they were refused, so the refusal can be read later. */
  answer?: string;
}
const say = (rows: readonly UnionRow[]) => [...new Set(rows.map(r => `${r.path}: ${r.message}`))];

/** The shapes a team can take, as the parser reads them (graphs/_schema/union.v1.json). The sim parses every line. */
export const UNION_SHAPES: readonly string[] = [
  '{ pattern: map-reduce, map: { body: one, over: { items: [part one, part two] }, shardSize: 1 }, reduce: { body: two, strategy: aggregate } }',
  '{ pattern: race, map: { body: one, replicas: 3 }, reduce: { strategy: first-ok } }',
  '{ pattern: vote, map: { body: one, replicas: 3 }, reduce: { strategy: k-of-n, k: 2, judge: two } }',
  '{ pattern: teammates, captain: { body: one }, roles: [{ name: make, body: one }, { name: verify, body: two, independentOf: make }] }',
  '{ pattern: pipeline, stages: [{ name: make, body: one }, { name: verify, body: two }] }',
];

/** What belongs to the mission, not to the captain: its name, goal, scope and kind of output. */
function bindMission(spec: UnionSpec, m: UnionMission, output: UnionSpec['spec']['output']): UnionSpec {
  return { ...spec, metadata: { name: m.name, ...(m.cell ? { cell: m.cell } : {}) },
    spec: { ...spec.spec, goal: m.goal, scope: { paths: [...m.paths], risk: m.risk ?? 'low' }, output } };
}
const flat = (value: unknown, path = ''): [string, string][] => value && typeof value === 'object' && !Array.isArray(value)
  ? Object.entries(value).flatMap(([k, v]) => flat(v, path ? `${path}.${k}` : k)) : [[path, JSON.stringify(value)]];
function changesOf(before: UnionSpec, after: UnionSpec): string[] {
  const a = new Map(flat(before.spec)), b = new Map(flat(after.spec));
  return [...new Set([...a.keys(), ...b.keys()])].filter(k => a.get(k) !== b.get(k)).map(k => `${k}: ${a.get(k) ?? 'absent'} → ${b.get(k) ?? 'absent'}`);
}

export function composePrompt(m: UnionMission, template: string, tools: readonly string[]): { system: string; user: string } {
  const p = loadUnionMapPolicy();
  return {
    system: [
      'You are the captain of a mission. Shape the team that will do it by varying the Union template you are given.',
      'Answer with one YAML document: the whole Union spec. No prose.',
      'Say what each body must be able to do (needs: verbs, level, os, brain, tools). Never name a host, a model or an account.',
      `A wish for a kind of body goes in only: ${Object.keys(p.bodyKinds).join(', ')}. A wish for different hosts goes in placement.spread (minHosts, minBodyKinds); spot goes in placement.spot (prefer, avoid, only).`,
      `Verbs: ${Object.keys(p.verbLevels).join(', ')}. Levels: ${Object.keys(p.levels).join(', ')}. Brain grades: fast, code, deep. Tools: ${tools.join(', ')}; every body already has a shell, git and file editing, so leave tools out otherwise.`,
      `topology is exactly one of these shapes (one and two are names from bodies; every name is lowercase letters, digits and dashes). Shapes never nest; when the mission needs two, take the one that carries most of the work and put the rest in its parts:\n${UNION_SHAPES.join('\n')}`,
      'Add, remove or split parts only when the mission needs it. A small mission keeps the template. goal, scope, metadata and output are filled in for you.',
    ].join('\n'),
    user: `Mission:\n${m.goal}\n\nWritable paths: ${m.paths.join(', ')}\n\nTemplate:\n${template}`,
  };
}

/** Template → (one captain turn when asked) → the Union parser. The result always parses; a bad variation leaves the template. */
export async function composeUnion(m: UnionMission, complete: (system: string, user: string) => Promise<{ text: string }>,
  policy: UnionComposePolicy = loadUnionComposePolicy(), read: (name: string) => string = readUnionTemplate): Promise<UnionComposition> {
  const template = Object.hasOwn(policy.templates, m.kind) ? policy.templates[m.kind]! : null;
  if (!template) throw new Error(`No Union template for ${m.kind}; known kinds: ${Object.keys(policy.templates).join(', ')}`);
  if (!m.goal.trim() || m.goal.length > policy.maxMissionChars) throw new Error(`A mission needs 1 to ${policy.maxMissionChars} characters`);
  const source = read(template), clamped: string[] = [];
  const bind = (yaml: string, output?: UnionSpec['spec']['output']) => {
    const rows: UnionRow[] = [], first = parseUnionSpec(yaml, r => rows.push(r));
    if (Array.isArray(first)) return { errors: say(first) };
    const bound = parseUnionSpec(stringify(bindMission(first, m, output ?? first.spec.output)));
    return Array.isArray(bound) ? { errors: say(bound) } : { spec: bound, rows: say(rows) };
  };
  const base = bind(source);
  if (!base.spec) throw new Error(`Union template ${template} does not fit this mission: ${base.errors.join('; ')}`);
  let text = '';
  const done = (spec: UnionSpec, modelCalls: 0 | 1, refused: string[] = []): UnionComposition =>
    ({ spec, yaml: stringify(spec), template, modelCalls, changes: changesOf(base.spec!, spec), refused, clamped, ...(refused.length && text ? { answer: text } : {}) });
  if (!m.vary) return done(base.spec, 0);
  const prompt = composePrompt(m, source, policy.tools);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    text = (await Promise.race([complete(prompt.system, prompt.user), new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`no answer in ${policy.captainWaitMs}ms`)), policy.captainWaitMs);
    })])).text;
  }
  catch (error) { return done(base.spec, 1, [`captain turn failed: ${error instanceof Error ? error.message : String(error)}`]); }
  finally { clearTimeout(timer); }
  const varied = bind(/```(?:ya?ml)?\s*\n([\s\S]*?)```/.exec(text)?.[1] ?? text, base.spec.spec.output);
  if (!varied.spec) return done(base.spec, 1, varied.errors);
  const argv = (spec: UnionSpec) => JSON.stringify((spec.spec.topology as { map?: { argv?: unknown } }).map?.argv);
  if (argv(varied.spec) !== argv(base.spec)) return done(base.spec, 1, ['/spec/topology/map/argv: the captain may not write a command']);
  const unknown = Object.entries(varied.spec.spec.bodies).flatMap(([name, b]) => (b.needs.tools ?? []).filter(t => !policy.tools.includes(t)).map(t => `/spec/bodies/${name}/needs/tools: no body has ${t}; known: ${policy.tools.join(', ')}`));
  if (unknown.length) return done(base.spec, 1, unknown);
  clamped.push(...varied.rows);
  return done(varied.spec, 1);
}
