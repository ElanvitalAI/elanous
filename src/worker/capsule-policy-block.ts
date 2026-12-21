import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';

const modules = {
  rules_gate: 'capsule-rules-gate.yaml',
  background_wait: 'capsule-background-wait.yaml',
  repair_target: 'capsule-repair-target.yaml',
  salvage_push: 'capsule-salvage-push.yaml',
} as const;

/** Custom fleets may still supply inline blocks. Only the named sibling can be
 * loaded for each key, and its content goes straight to validation, never another lookup. */
export function readCapsulePolicyBlock(path: string, key: keyof typeof modules): unknown {
  if (!existsSync(path)) throw new Error(`worker-fleet policy missing: ${path}`);
  const block = parse(readFileSync(path, 'utf8'))?.drivers?.['child-harness']?.[key];
  if (block !== modules[key]) return block;
  return parse(readFileSync(join(dirname(path), modules[key]), 'utf8'))?.[key];
}
