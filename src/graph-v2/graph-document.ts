// The one way to read a graph FILE for everybody who is not the runner: the trigger registry, the guardian, the lists, the lints.
// A graph is written in the old form or as Weave; the answer is the same document either way, with the words of the old form.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse, stringify } from 'yaml';
import type { LowerGraphV2Result } from './lower.js';

export function isWeave(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) && (value as Record<string, unknown>).apiVersion === 'elanous.dev/graph/v2';
}

/** Lower a Weave file with the runner's own rule for what is ours: only the exact text of a file in our graphs/ may name our commands.
 *  Like the parser of the old form it reads this one file; the graphs that it calls are the runner's business. */
export function lowerGraphFile(source: string, file: string, options: { readonly label?: string; readonly withUnits?: boolean; readonly justToShow?: boolean } = {}): LowerGraphV2Result {
  const { shippedGraphFile } = require('../graph-runner/shipped-graph.js') as typeof import('../graph-runner/shipped-graph.js');
  const { lowerGraphV2 } = require('./lower.js') as typeof import('./lower.js');
  const ours = options.justToShow === true || shippedGraphFile(file, source) !== undefined;
  return lowerGraphV2(source, { label: options.label ?? file, trustedRecipes: ours, warnUnknownWords: !ours, withoutUnits: !options.withUnits });
}

/** `parse(source)` for a graph file in either form. Text that is not a graph comes back as it is; a Weave that is refused throws, like broken YAML.
 *  `justToShow`: the words of a graph in another checkout, for a list or a summary. Nothing that runs, saves or registers a graph may say it. */
export function graphDocument(source: string, file: string, options: { readonly justToShow?: boolean } = {}): unknown {
  const raw: unknown = parse(source);
  if (!isWeave(raw)) return raw;
  const lowered = lowerGraphFile(source, file, options);
  if (!lowered.oldForm || lowered.errors.length) throw new Error(lowered.errors.map(issue => `${issue.path}: ${issue.message}`).join('\n') || `invalid graph: ${file}`);
  return lowered.oldForm;
}

/** `parse(readFileSync(file, 'utf8'))` for a graph file in either form. */
export function readGraphFile(file: string | URL): ReturnType<typeof parse> {
  return graphDocument(readFileSync(file, 'utf8'), typeof file === 'string' ? file : fileURLToPath(file));
}

/** The text of a graph file in the old form, for a tool that edits that text into a graph of its own. An old text comes back untouched. */
export function oldFormText(source: string, file: string): string {
  return isWeave(parse(source)) ? stringify(graphDocument(source, file), { lineWidth: 0 }) : source;
}
