import { readFileSync } from 'node:fs';
import { Document, LineCounter, parseDocument } from 'yaml';

/** Shared syntax reader. A graph that is written as Weave is read in the words of the old form; consumers retain their own definition-specific validation. */
export function readDefinitionYaml(path: string) {
  const source = readFileSync(path, 'utf8');
  const lines = new LineCounter();
  const doc = parseDocument(source, { lineCounter: lines, uniqueKeys: true });
  if (doc.errors.length === 0 && doc.has('apiVersion') && doc.get('apiVersion') === 'elanous.dev/graph/v2') {
    const { graphDocument } = require('../graph-v2/graph-document.js') as typeof import('../graph-v2/graph-document.js');
    return { source, lines, doc: new Document(graphDocument(source, path)) as typeof doc };
  }
  return { source, lines, doc };
}
