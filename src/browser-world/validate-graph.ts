// ELANOUS-BROWSER-STEP-RECEIPTS — a promoted graph is checked by the graph runner's own parser before it is saved.
import { parseGraphTemplateYaml } from '../self-implement/graph-yaml.js';

/** Error lines (empty = the graph runner accepts the YAML). */
export function validateGraphYaml(yaml: string): string[] {
  return parseGraphTemplateYaml(yaml, 'promoted').errors.map((e) => `${e.path}: ${e.message}`);
}
