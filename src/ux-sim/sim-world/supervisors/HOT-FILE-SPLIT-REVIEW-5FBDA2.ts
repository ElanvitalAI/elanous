import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parse, stringify } from 'yaml';
import { llmPackDir, llmPackFile, loadLlmPack, readPolicyDoc } from '../../../kit/resource-facts/llm-pack.js';
import type { SimWorldScenario } from '../types.js';

const cell = 'HOT-FILE-SPLIT-REVIEW-5FBDA2';
const sections = ['reviewers', 'adaptive', 'independence'] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: cell,
  title: 'Review routing, supply and independence compose without cycles',
  async run({ universeRoot, recorder }) {
    const dir = join(universeRoot, cell);
    cpSync(llmPackDir(), dir, { recursive: true });
    const uses = llmPackFile('uses', dir);
    const root = parse(readFileSync(uses, 'utf8')).uses.review.policy_file;
    const path = join(dir, root);
    const doc = parse(readFileSync(path, 'utf8'));
    const split = readPolicyDoc(uses, 'review-mix');
    const inline = { ...doc.review };
    const leaves = new Set<string>();
    for (const key of sections) {
      const name = doc.review[key]?.policy_file;
      if (!name || name === root || leaves.has(name)) return { ok: false, diff: `Invalid review leaf for ${key}` };
      leaves.add(name);
      const leaf = parse(readFileSync(join(dir, name), 'utf8'));
      if (!leaf[key] || 'policy_file' in leaf[key]) return { ok: false, diff: `Invalid terminal section ${name}` };
      inline[key] = leaf[key];
    }
    writeFileSync(path, stringify({ ...doc, review: inline }));
    if (!isDeepStrictEqual(split, readPolicyDoc(uses, 'review-mix'))) {
      return { ok: false, diff: 'Split review view differs from inline policy' };
    }
    doc.review.adaptive.policy_file = root;
    writeFileSync(path, stringify(doc));
    const invalid = loadLlmPack(dir);
    recorder.event('review.sections', { root, leaves: [...leaves], selfReference: invalid.errors });
    return !invalid.raw && invalid.errors.some(error => error.includes('review.adaptive'))
      ? { ok: true }
      : { ok: false, diff: 'Expected a diagnostic for the adaptive self-reference' };
  },
}];
