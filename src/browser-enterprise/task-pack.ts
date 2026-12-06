import { parse } from 'yaml';
import defaults from '../../graphs/policies/browser-enterprise.yaml';
import { evaluateSite } from './policy.js';

export interface SiteTask {
  id: string;
  origin: string;
  instructions: string;
}

export function parseSiteTaskPack(yaml: string): readonly SiteTask[] {
  const pack = parse(yaml, { maxAliasCount: 0 }) as { version?: unknown; tasks?: unknown } | null;
  if (!pack || pack.version !== defaults.version || !Array.isArray(pack.tasks)) throw new Error('Invalid browser task pack.');
  const ids = new Set<string>();
  return pack.tasks.map((task: unknown) => {
    const { id, origin, instructions } = (task ?? {}) as Partial<SiteTask>;
    if (typeof id !== 'string' || !id.trim() || ids.has(id) || typeof origin !== 'string'
      || evaluateSite({ defaultDecision: 'allow', sites: {} }, origin).origin !== origin
      || typeof instructions !== 'string' || !instructions.trim()) throw new Error('Invalid browser task.');
    ids.add(id);
    return { id, origin, instructions };
  });
}
