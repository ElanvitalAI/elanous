import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

/** Resolve an inline section or a single sibling YAML mapping. References cannot chain. */
export function readAgentYamlSection(section: unknown, dir: string, field: string, track?: (path: string) => void): unknown {
  if (typeof section !== 'string') return section;
  if (!/^[a-zA-Z0-9_-]+\.ya?ml$/u.test(section) || section === 'agent.yaml') {
    throw new Error(`${field}: expected a sibling YAML module filename`);
  }
  const file = join(realpathSync(dir), section);
  track?.(file);
  if (realpathSync(file) !== file) throw new Error(`${field}: module must not be a symlink`);
  const value: unknown = parse(readFileSync(file, 'utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${field}: module must contain a YAML mapping`);
  }
  return value;
}
