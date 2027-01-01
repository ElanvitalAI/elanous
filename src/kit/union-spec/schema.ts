// UNION-SPEC: observation = error/clamp rows; judgment = schema + policy + manifest;
// recovery = bounded defaults or field-specific refusal. Pure parsing starts no processes.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import Ajv from 'ajv';
import { isMap, isNode, LineCounter, parse, parseDocument } from 'yaml';
import { editDistance } from '../../tool-name-suggest.js';
import schema from '../../../graphs/_schema/union.v1.json';
import { bodyManifest, safePath } from '../../worker/body-picker.js';
import { loadWorkerFleetPolicy } from '../../worker/fleet-policy.js';
import type { Level, UnionRow, UnionSpec } from './types.js';
export type { UnionSpec, UnionRow } from './types.js';
// Each branch already requires a distinct string literal. Keep the object constraint
// outside oneOf too, since Ajv dispatches only on objects.
const topology = { ...schema.$defs.topology, type: 'object', discriminator: { propertyName: 'pattern' } };
const patterns = topology.oneOf.map(shape => shape.properties.pattern.const);
const validate = new Ajv({ allErrors: true, strict: false, discriminator: true, verbose: true })
  .compile({ ...schema, $defs: { ...schema.$defs, topology } });
const readPolicy = (name: string) => parse(readFileSync(resolve(import.meta.dir, '../../../graphs/policies', name), 'utf8'));
type Limit = { default: number; cap: number };
export interface UnionPolicy { levels: Record<Level, number>; bodyKinds: Record<string, string>; limits: Record<string, Limit> }
export function loadUnionPolicy(): UnionPolicy {
  const p = readPolicy('union-spec.yaml') as UnionPolicy;
  for (const key of ['members', 'wallMs', 'gbHours', 'maxShards', 'replicas', 'ladderUp', 'retry', 'maxShare', 'maxHandoffs', 'maxRounds', 'maxTurns', 'claimForMs']) {
    const l = p.limits?.[key];
    if (!l || !Number.isFinite(l.cap) || l.cap <= 0 || !Number.isFinite(l.default) || l.default < 0 ||
        (!['gbHours', 'maxShare'].includes(key) && (!Number.isInteger(l.cap) || !Number.isInteger(l.default)))) throw new Error(`Invalid union policy: ${key}`);
    if (['members', 'wallMs', 'maxShards', 'replicas'].includes(key) && l.default < 1) throw new Error(`Invalid union default: ${key}`);
    l.default = Math.min(l.default, l.cap);
  }
  if (p.limits.ladderUp!.cap > 2 || p.limits.maxShare!.cap > 1) throw new Error('Invalid union policy safety cap');
  const levels = ['L0', 'L1', 'L2a', 'L2b', 'L3'] as const;
  if (levels.some((l, i) => !Number.isInteger(p.levels?.[l]) || p.levels[l] < 1 || (i > 0 && p.levels[l] <= p.levels[levels[i - 1]!]))) throw new Error('Invalid union level mapping');
  const ids = new Set(bodyManifest(loadWorkerFleetPolicy(), []).map(r => r.body));
  if (!p.bodyKinds || !Object.keys(p.bodyKinds).length || Object.values(p.bodyKinds).some(id => !ids.has(id))) throw new Error('Union body kind has no picker manifest id');
  return p;
}
export interface AloneRules { files: number; piece: number; room: number; minutes: number; pattern_minutes: Record<string, number> }
export function loadAloneRules(): AloneRules {
  const a = (readPolicy('union-spec.yaml') as { alone?: AloneRules }).alone;
  if (!a || ![a.files, a.piece, a.room, a.minutes, ...Object.values(a.pattern_minutes ?? {})].every(n => Number.isFinite(n) && n > 0)) throw new Error('Invalid union policy: alone');
  return a;
}
export const pickerLevel = (level: Level, policy = loadUnionPolicy()): number => policy.levels[level];
function choices(input: unknown, allowed: string[]): string[] {
  let best = 3, first = -1;
  if (typeof input === 'string') allowed.forEach((candidate, i) => {
    if (Math.abs(input.length - candidate.length) >= best) return;
    const distance = editDistance(input, candidate);
    if (distance < best) { best = distance; first = i; }
  });
  const result = [...allowed];
  if (first > 0) result.unshift(...result.splice(first, 1));
  return result;
}

function schemaErrors(value: UnionSpec, locate?: Locate): UnionRow[] {
  if (validate(value)) return [];
  const errors = validate.errors ?? [];
  const rows: UnionRow[] = [];
  for (const { instancePath, keyword, params, data, parentSchema, message } of errors) {
    const { missingProperty: missing, additionalProperty: extra } = params;
    let path = instancePath || '/', fix: string[] | undefined;
    if (keyword === 'discriminator') {
      path += '/pattern';
      fix = choices(params.tagValue, patterns);
    } else if (extra !== undefined) {
      path = `${instancePath}/${extra.replaceAll('~', '~0').replaceAll('/', '~1')}`;
      fix = choices(extra, Object.keys(parentSchema?.properties ?? {}));
    } else if (missing) {
      // A misspelled required key is one repair, even though Ajv reports it twice.
      if (errors.some(e => e.instancePath === instancePath && e.keyword === 'additionalProperties' &&
          choices(e.params.additionalProperty, Object.keys(parentSchema?.properties ?? {}))[0] === missing &&
          editDistance(e.params.additionalProperty, missing) <= 2)) continue;
      path = `${instancePath}/${missing}`;
      const field = parentSchema?.properties?.[missing];
      fix = field?.enum ?? (field?.const ? [field.const] : [missing]);
      if ((missing === 'body' || missing === 'judge') && value.spec.bodies)
        fix = Object.keys(value.spec.bodies);
    } else if (keyword === 'enum') fix = choices(data, params.allowedValues);
    else if (keyword === 'const') fix = [params.allowedValue];
    rows.push({ path, code: 'schema', line: locate?.(path, extra !== undefined), message: keyword === 'discriminator' ? 'Use a known topology pattern' : message ?? keyword, fix });
  }
  return rows;
}

type Locate = (path: string, keyOnly?: boolean) => number;
function sourceLines(doc: ReturnType<typeof parseDocument>, counter: LineCounter): Locate {
  return (path, keyOnly = false) => {
    const parts = path === '/' ? [] : path.slice(1).split('/').map(p => p.replaceAll('~1', '/').replaceAll('~0', '~'));
    // Unknown keys point at the key itself. Missing fields point at their enclosing key.
    while (parts.length) {
      const node = doc.getIn(parts, true);
      const key = parts.pop(), parent = doc.getIn(parts, true);
      if (keyOnly && isMap(parent)) {
        const field = parent.items.find(pair => String(pair.key) === key)?.key;
        if (isNode(field) && field.range) return counter.linePos(field.range[0]).line;
      }
      if (isNode(node) && node.range) return counter.linePos(node.range[0]).line;
      keyOnly = true;
    }
    return counter.linePos(doc.contents?.range?.[0] ?? 0).line;
  };
}
/** Validates typed caller input too: mutating a parsed spec cannot bypass literal/unknown-key checks. */
export function lintUnionSpec(value: UnionSpec, policy = loadUnionPolicy(), locate?: Locate): UnionRow[] {
  const errors = schemaErrors(value, locate);
  const s = value?.spec, t = s?.topology;
  if (!s?.bodies || typeof s.bodies !== 'object') return errors;
  const error = (path: string, message: string, fix?: string[], index?: number) => {
    const at = '/spec/' + path;
    errors.push({ path: at, code: 'lint', message, fix, line: locate?.(index === undefined ? at : at + '/' + index) });
  };
  const verbs = readPolicy('union-live.yaml').impl.verbs as string[];
  // Check independent vocabulary mistakes even if a different field failed schema validation.
  const pool = (name: string, path: string) => {
    if (typeof name === 'string' && name && !Object.hasOwn(s.bodies, name))
      error(path, 'Unknown body pool; use a declared needs pool', choices(name, Object.keys(s.bodies)));
  };
  for (const [name, b] of Object.entries(s.bodies)) {
    if (Array.isArray(b?.needs?.verbs)) b.needs.verbs.forEach((verb, i) => {
      if (typeof verb === 'string' && verb && !verbs.includes(verb))
        error(`bodies/${name}/needs/verbs`, `Unknown verb: ${verb}`, choices(verb, verbs), i);
    });
    if (Array.isArray(b?.only)) b.only.forEach((kind, i) => {
      if (typeof kind === 'string' && kind && !Object.hasOwn(policy.bodyKinds, kind))
        error(`bodies/${name}/only`, `Unknown body kind: ${kind}`, choices(kind, Object.keys(policy.bodyKinds)), i);
    });
  }
  if (t?.pattern === 'orchestrator-workers') { pool(t.map?.body, 'topology/map/body'); if (t.reduce?.body) pool(t.reduce.body, 'topology/reduce/body'); }
  if (t?.pattern === 'sequential') t.stages?.forEach((r, i) => pool(r.body, `topology/stages/${i}/body`));
  if (t?.pattern === 'handoff') {
    t.agents?.forEach((a, i) => pool(a.body, `topology/agents/${i}/body`));
    if (Array.isArray(t.agents) && !t.agents.some(a => a.name === t.first)) error('topology/first', 'First agent must be declared');
  }
  if (t?.pattern === 'generator-verifier') {
    pool(t.make?.body, 'topology/make/body'); pool(t.verify?.body, 'topology/verify/body');
    if (t.make?.body && t.make.body === t.verify?.body) error('topology/verify/body', 'Verifier must use a different conversation from maker');
  }
  if (t?.pattern === 'blackboard' && Array.isArray(t.tasks)) {
    const tasks = t.tasks.map(task => typeof task === 'string' ? { name: task, waitsFor: [] as string[] } : task);
    const names = new Set<string>();
    for (const task of tasks) {
      if (!task || typeof task.name !== 'string') continue;
      if (names.has(task.name)) error('topology/tasks', `Duplicate task: ${task.name}`);
      names.add(task.name);
    }
    const visiting = new Set<string>(), visited = new Set<string>();
    const byName = new Map(tasks.filter(task => task && typeof task.name === 'string').map(task => [task.name, task]));
    const visit = (name: string): void => {
      if (visiting.has(name)) { error('topology/tasks', `Task dependency cycle at: ${name}`); return; }
      if (visited.has(name)) return;
      visiting.add(name);
      const deps = byName.get(name)?.waitsFor;
      if (Array.isArray(deps)) for (const dep of deps) {
        if (typeof dep !== 'string') continue;
        if (!names.has(dep)) error('topology/tasks', `Unknown task dependency: ${dep}`);
        else visit(dep);
      }
      visiting.delete(name); visited.add(name);
    };
    for (const name of names) visit(name);
  }
  if (t?.pattern === 'group-chat' || t?.pattern === 'blackboard') {
    const members = t.pattern === 'group-chat' ? t.members : t.workers;
    members?.forEach((m, i) => pool(m.body, `topology/${t.pattern === 'group-chat' ? 'members' : 'workers'}/${i}/body`));
    if (t.pattern === 'group-chat' && Array.isArray(members) && !members.some(m => m.name === t.chair)) error('topology/chair', 'Chair must be a member');
    if (Array.isArray(members) && new Set(members.map(m => m?.name)).size !== members.length) error('topology/members', 'Member names must be unique');
  }
  if (t?.pattern === 'map-reduce' || t?.pattern === 'vote' || t?.pattern === 'race') {
    pool(t.map?.body, 'topology/map/body');
    if (t.pattern === 'map-reduce' && t.reduce?.body) pool(t.reduce.body, 'topology/reduce/body');
    if (t.pattern === 'vote') pool(t.reduce?.judge, 'topology/reduce/judge');
  }
  if (t?.pattern === 'teammates' || t?.pattern === 'pipeline') {
    const members = t.pattern === 'teammates' ? t.roles : t.stages;
    if (Array.isArray(members)) for (const [i, r] of members.entries()) {
      pool(r?.body, `topology/${t.pattern === 'teammates' ? 'roles' : 'stages'}/${i}/body`);
      if (t.pattern === 'teammates' && typeof r?.name === 'string' && r.name && !verbs.includes(r.name))
        error(`topology/roles/${i}/name`, 'Role must be a canonical verb', choices(r.name, verbs));
    }
    if (t.pattern === 'teammates') pool(t.captain?.body, 'topology/captain/body');
  }
  if (errors.some(row => row.code === 'schema')) return errors;
  const capped: [number | undefined, string, string][] = [
    [s.budgets?.members, 'members', 'budgets/members'], [s.budgets?.gbHours, 'gbHours', 'budgets/gbHours'],
    [s.budgets?.pace?.maxShare, 'maxShare', 'budgets/pace/maxShare'], [s.failure?.retry, 'retry', 'failure/retry'],
    [s.failure?.ladderUp, 'ladderUp', 'failure/ladderUp'],
  ];
  if (s.budgets?.wall) { const m = s.budgets.wall.match(/^(\d+)(ms|s|m|h)$/)!; capped.push([Number(m[1]) * ({ ms: 1, s: 1000, m: 60000, h: 3600000 }[m[2]!]!), 'wallMs', 'budgets/wall']); }
  if (t.pattern === 'map-reduce' || t.pattern === 'orchestrator-workers') capped.push([t.map.maxShards, 'maxShards', 'topology/map/maxShards']);
  if (t.pattern === 'handoff') capped.push([t.maxHandoffs, 'maxHandoffs', 'topology/maxHandoffs']);
  if (t.pattern === 'generator-verifier') capped.push([t.maxRounds, 'maxRounds', 'topology/maxRounds']);
  if (t.pattern === 'group-chat') capped.push([t.maxTurns, 'maxTurns', 'topology/maxTurns']);
  if (t.pattern === 'blackboard') { const m = t.claimFor.match(/^(\d+)(ms|s|m|h)$/); if (m) capped.push([Number(m[1]) * ({ms: 1, s: 1000, m: 60000, h: 3600000}[m[2]!]!), 'claimForMs', 'topology/claimFor']); }
  if (t.pattern === 'race' || t.pattern === 'vote') capped.push([t.map.replicas, 'replicas', 'topology/map/replicas']);
  for (const [n, key, path] of capped) if (n !== undefined && n > policy.limits[key]!.cap) error(path, 'Exceeds union policy cap; parse to clamp');
  const roots = s.scope?.paths ?? [];
  const plain = (p: string) => safePath(p) && (p === '.' || p.split('/').every(x => x && x !== '.'));
  for (const [i, p] of roots.entries()) if (!plain(p) || /[*?{}[\](!]/.test(p.replace(/\/\*\*$/, ''))) error('scope/paths', `Unsafe scope path: ${p}`, undefined, i);
  if ((t.pattern === 'map-reduce' || t.pattern === 'orchestrator-workers') && t.map.over.glob) {
    const glob = t.map.over.glob;
    if (!plain(glob) || /[{}[\](!]/.test(glob) || !roots.some(p => {
      const root = p.replace(/\/\*\*$/, '');
      return root === '.' || glob === root || glob.startsWith(`${root}/`);
    })) error('topology/map/over/glob', 'Glob must stay inside scope.paths (literal roots or trailing /**)');
  }
  if (t.pattern === 'vote') {
    if (t.reduce.k > t.map.replicas) error('topology/reduce/k', 'k exceeds replicas');
  }
  if (t.pattern === 'teammates' || t.pattern === 'pipeline' || t.pattern === 'sequential') {
    const members = t.pattern === 'teammates' ? t.roles : t.stages;
    const names = new Set(members.map(r => r.name));
    if (names.size !== members.length) error('topology', 'Duplicate member name');
    for (const [i, r] of members.entries()) {
      for (const key of ['handoffTo', 'independentOf'] as const) if (key in r && (!names.has((r as Record<string, string>)[key]!) || (r as Record<string, string>)[key] === r.name)) error(`topology/${t.pattern === 'teammates' ? 'roles' : 'stages'}/${i}/${key}`, `Invalid ${key}`);
    }
  }
  return errors;
}
/** Clamp rows go to the caller's ledger sink. Errors are returned, never silently discarded. */
export function parseUnionSpec(yaml: string, onRow: (row: UnionRow) => void = () => {}): UnionSpec | UnionRow[] {
  let value: UnionSpec, policy: UnionPolicy;
  const counter = new LineCounter();
  let locate: Locate;
  try {
    const doc = parseDocument(yaml.replace(/^\uFEFF/, ''), { lineCounter: counter });
    if (doc.errors.length) throw doc.errors[0];
    locate = sourceLines(doc, counter);
    value = doc.toJS();
  } catch (e) {
    return [{ path: '/', code: 'schema', message: String(e), line: (e as { linePos?: { line: number }[] }).linePos?.[0]?.line ?? 1 }];
  }
  try { policy = loadUnionPolicy(); } catch (e) { return [{ path: '/', code: 'policy', message: String(e), line: 1 }]; }
  if (!validate(value)) return lintUnionSpec(value, policy, locate);
  const clamp = (n: number | undefined, key: string, path: string) => {
    const l = policy.limits[key]!, result = Math.min(n ?? l.default, l.cap);
    if (n !== undefined && result !== n) onRow({ path, line: locate(path), code: 'clamp', message: `${n} -> ${result}` });
    return result;
  };
  const s = value.spec, b = s.budgets, f = s.failure, t = s.topology;
  const duration = b?.wall?.match(/^(\d+)(ms|s|m|h)$/);
  const wall = duration ? Number(duration[1]) * ({ ms: 1, s: 1000, m: 60000, h: 3600000 }[duration[2]!]!) : undefined;
  if (wall !== undefined && (!Number.isFinite(wall) || wall <= 0)) return [{ path: '/spec/budgets/wall', code: 'schema', line: locate('/spec/budgets/wall'), message: 'Wall must be finite and positive' }, ...lintUnionSpec(value, policy, locate)];
  s.budgets = { wall: `${clamp(wall, 'wallMs', '/spec/budgets/wall')}ms`, members: clamp(b?.members, 'members', '/spec/budgets/members'),
    gbHours: clamp(b?.gbHours, 'gbHours', '/spec/budgets/gbHours'), pace: { maxShare: clamp(b?.pace?.maxShare, 'maxShare', '/spec/budgets/pace/maxShare') } };
  s.failure = { ...f, retry: clamp(f?.retry, 'retry', '/spec/failure/retry'), ladderUp: clamp(f?.ladderUp, 'ladderUp', '/spec/failure/ladderUp') };
  if (t.pattern === 'map-reduce' || t.pattern === 'orchestrator-workers') t.map.maxShards = clamp(t.map.maxShards, 'maxShards', '/spec/topology/map/maxShards');
  if (t.pattern === 'race' || t.pattern === 'vote') t.map.replicas = clamp(t.map.replicas, 'replicas', '/spec/topology/map/replicas');
  const lint = lintUnionSpec(value, policy, locate);
  return lint.length ? lint : value;
}
