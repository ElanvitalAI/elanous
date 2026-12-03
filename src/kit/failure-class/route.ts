// KIT failure-class · route — the one table from «what killed it» to «the next edge» (graphs/policies/failure-route.yaml).
// HARNESS-TO-GRAPH-COMPLETE slice 2: the autopsy unit (graphs/units/autopsy.yaml) asks this table; the classifiers stay
// where they are (self-dev classifyFailure/triageActionFor for run results · autopsy classifyDeath for death rows).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

export interface FailureRoutePolicy {
  readonly path: string;
  readonly routes: readonly string[];
  readonly runActionRoute: Readonly<Record<string, string>>;
  readonly deathClassRoute: Readonly<Record<string, string>>;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export function defaultFailureRoutePolicyPath(): string {
  return join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'graphs', 'policies', 'failure-route.yaml');
}

/** Load the route table. Every mapped route must be a declared route; errors are listed, never guessed around. */
export function loadFailureRoutePolicy(path: string = defaultFailureRoutePolicyPath()): { policy: FailureRoutePolicy | null; errors: string[] } {
  let doc: unknown;
  try { doc = parseYaml(readFileSync(path, 'utf8')); } catch (e) {
    return { policy: null, errors: [`failure-route policy unreadable: ${e instanceof Error ? e.message : String(e)}`] };
  }
  if (!isObj(doc)) return { policy: null, errors: ['failure-route policy: not a mapping'] };
  const body = doc;
  const errors: string[] = [];
  if (body.version !== 1) errors.push('failure-route policy: version: 1 is required');
  const routes = Array.isArray(body.routes) && body.routes.every((r) => typeof r === 'string') ? body.routes as string[] : [];
  if (!routes.length) errors.push('failure-route policy: routes list is required');
  else if (!routes.includes('needs-human')) errors.push('failure-route policy: routes must include needs-human (the unknown case)');
  const table = (key: string): Record<string, string> => {
    const raw = body[key];
    if (!isObj(raw)) { errors.push(`failure-route policy: ${key} mapping is required`); return {}; }
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw)) {
      if (typeof v !== 'string' || !routes.includes(v)) errors.push(`${key}.${k}: «${String(v)}» is not a declared route`);
      else out[k] = v;
    }
    return out;
  };
  const runActionRoute = table('run_action_route');
  const deathClassRoute = table('death_class_route');
  if (errors.length) return { policy: null, errors };
  return { policy: { path, routes, runActionRoute, deathClassRoute }, errors };
}

/** A run result's triage action → route (an action the table does not name = needs-human). */
export function routeForRunAction(policy: FailureRoutePolicy, action: string): string {
  return Object.hasOwn(policy.runActionRoute, action) ? policy.runActionRoute[action]! : 'needs-human';
}

/** A death row class → route: the longest declared prefix wins; no match = needs-human. */
export function routeForDeathClass(policy: FailureRoutePolicy, cls: string): string {
  let best: string | undefined;
  for (const prefix of Object.keys(policy.deathClassRoute)) {
    if (cls.startsWith(prefix) && (best === undefined || prefix.length > best.length)) best = prefix;
  }
  return best === undefined ? 'needs-human' : policy.deathClassRoute[best]!;
}
