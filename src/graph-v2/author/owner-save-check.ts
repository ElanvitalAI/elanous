// WEAVE-OWNER-WINDOW — a weave saved from this PC's own Elanous window may not hold internal commands or internal handlers.
// An allow list (graphs/policies/weave-owner-save.yaml), so a word nobody thought of is refused, not stored.
import { parse as parseYaml } from 'yaml';
import policy from '../../../graphs/policies/weave-owner-save.yaml';
import { openPart } from '../../graph-runner/open-part-list.js';
import { DEFAULT_APPLY_CHECKS, type ApplyCheck, type ApplyIssue } from './apply-history.js';

const CHECK = 'owner-words';
const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const key = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '');
const refusedKeys = new Set(policy.refused_keys.map(key));

function refusedKeyIssues(value: unknown, path: string): ApplyIssue[] {
  if (Array.isArray(value)) return value.flatMap((item, i) => refusedKeyIssues(item, `${path}[${i}]`));
  return Object.entries(record(value) ?? {}).flatMap(([name, item]) => [
    ...(refusedKeys.has(key(name)) ? [{ check: CHECK, path: `${path}.${name}`, message: 'A command or code cannot be saved in a weave.' }] : []),
    ...refusedKeyIssues(item, `${path}.${name}`),
  ]);
}

/** Every word of the weave that this PC's window may not save (empty = it may). */
export function ownerSaveIssues(yaml: string): readonly ApplyIssue[] {
  let doc: Record<string, unknown> | undefined;
  try { doc = record(parseYaml(yaml)); } catch { doc = undefined; }
  if (!doc) return [{ check: CHECK, path: '<root>', message: 'The weave could not be read.' }];
  const issues = refusedKeyIssues(doc, 'weave');
  const refuse = (path: string, message: string) => { issues.push({ check: CHECK, path, message }); };
  for (const field of Object.keys(doc)) if (!policy.top_fields.includes(field)) refuse(field, `«${field}» cannot be saved from this window.`);
  for (const [i, raw] of (Array.isArray(doc.nodes) ? doc.nodes : []).entries()) {
    const node = record(raw);
    const path = `nodes[${i}]`;
    if (!node) { refuse(path, 'The step could not be read.'); continue; }
    for (const field of Object.keys(node)) if (!policy.node_fields.includes(field)) refuse(`${path}.${field}`, `«${field}» cannot be saved from this window.`);
    const { type, call, requires, uses } = node;
    if (type === undefined && call === undefined) refuse(`${path}.type`, 'The step has no type.');
    if (type !== undefined && (typeof type !== 'string' || !policy.node_types.includes(type))) refuse(`${path}.type`, `The step type «${String(type)}» cannot be saved from this window.`);
    if (call !== undefined && (typeof call !== 'string' || !openPart(/^([a-z][a-z-]*)@[\^~]?\d[\d.]*$/.exec(call)?.[1] ?? '', true))) refuse(`${path}.call`, `The call «${String(call)}» cannot be saved from this window.`);
    if (requires !== undefined && (typeof requires !== 'string' || !policy.requires.includes(requires))) refuse(`${path}.requires`, `The handler «${String(requires)}» cannot be saved from this window.`);
    if (uses !== undefined && (!Array.isArray(uses) || uses.some(item => !policy.uses.includes(String(item))))) refuse(`${path}.uses`, 'This tool cannot be saved from this window.');
  }
  return issues;
}

/** The normal apply checks, then the words. The base is read too: a first save stores it beside the new version. */
export const OWNER_SAVE_CHECKS: readonly ApplyCheck[] = Object.freeze([...DEFAULT_APPLY_CHECKS, {
  id: CHECK,
  run: ({ baseYaml, nextYaml }) => [...ownerSaveIssues(nextYaml), ...(baseYaml === nextYaml ? [] : ownerSaveIssues(baseYaml))],
}]);
