import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

const policy = new URL('../../graphs/policies/sim-operational-env.yaml', import.meta.url);
let rules: readonly string[] | undefined;

function loadRules(): readonly string[] {
  const strip: unknown = parse(readFileSync(policy, 'utf8'))?.strip;
  if (!Array.isArray(strip) || !strip.length ||
      strip.some(key => typeof key !== 'string' || !/^[A-Z][A-Z0-9_]+$/.test(key)))
    throw new Error('Invalid strip list in graphs/policies/sim-operational-env.yaml');
  return strip;
}

export function isOperationalEnv(key: string): boolean {
  rules ??= loadRules();
  return rules.some(rule => rule.endsWith('_') ? key.startsWith(rule) : key === rule);
}
