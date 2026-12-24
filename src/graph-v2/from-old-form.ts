import { isMap, isScalar, isSeq, parseDocument, Scalar, YAMLMap } from 'yaml';
import { loadGraphV2Schema } from './schema.js';
import { readFileSync, readdirSync, realpathSync, writeFileSync, type Dirent } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { lowerGraphV2 } from './lower.js';
import { defaultGraphsDir } from '../self-implement/graph-templates.js';
import { parseOldForm, sameEngineInput, type EngineInputDifference } from './same-engine-input.js';

export interface NotCarried { readonly path: string; readonly word: string }

/** `get` gives the plain value of a word. The types of the library call it a node, so a comparison with a text looked impossible to the checker. */
const plain = (map: YAMLMap, key: string): unknown => map.get(key);

/** Rewrite without hiding fields that the current Weave vocabulary does not declare. */
export function weaveFromOldForm(text: string): { text: string; notCarried: NotCarried[] } {
  const doc = parseDocument(text);
  if (doc.errors.length) throw new Error(doc.errors.map(error => error.message).join('; '));
  const root = doc.contents;
  if (!isMap(root)) throw new Error('graph root must be a map');
  if (plain(root, 'apiVersion') === 'elanous.dev/graph/v2') return { text, notCarried: [] };
  const schema = loadGraphV2Schema(), runner = schema.runnerFields, readers = schema.readerFields;
  const notCarried: NotCarried[] = [];
  const name = (value: unknown): string => isScalar(value) ? String(value.value) : String(value);
  const rename = (map: YAMLMap, oldKey: string, newKey: string, path: string): void => {
    if (map.has(oldKey) && map.has(newKey)) throw new Error(`${path}: cannot rename ${oldKey} to existing ${newKey} without losing a word`);
    const pair = map.items.find(item => name(item.key) === oldKey);
    if (pair) {
      if (isScalar(pair.key)) pair.key.value = newKey;
      else pair.key = new Scalar(newKey);
    }
  };
  const header = new YAMLMap();
  for (const [oldKey, newKey] of [['graph_id', 'id'], ['version', 'version']] as const) {
    const index = root.items.findIndex(item => isScalar(item.key) && item.key.value === oldKey);   // the name of a field is always a plain word
    if (index < 0) continue;
    const [pair] = root.items.splice(index, 1);
    if (!pair) continue;
    if (isScalar(pair.key)) pair.key.value = newKey;
    if (oldKey === 'version' && isScalar(pair.value) && /^\d+$/.test(String(pair.value.value))) pair.value.value = `${pair.value.value}.0.0`;
    header.items.push(pair);
  }
  const first = header.items[0]?.key;
  const head = isScalar(first) ? first.commentBefore : undefined;   // the comment at the head of the file stays there
  if (head && isScalar(first)) { first.commentBefore = undefined; doc.commentBefore = [doc.commentBefore, head].filter(Boolean).join('\n'); }
  header.set('layer', root.has('unit') ? 'unit' : 'flow');
  const title = root.getIn(['loop', 'title']);
  header.set('purpose', typeof title === 'string' && title.trim() ? title : 'Migrated from old form');
  const words: YAMLMap = root;   // made here, not read from the text: these pairs have no place in the source
  words.items.unshift(doc.createPair('apiVersion', 'elanous.dev/graph/v2'), doc.createPair('graph', header), ...(root.has('cap') ? [] : [doc.createPair('cap', 'L3')]));   // an old graph has no upper limit of its own
  rename(root, 'entry_node', 'entry', 'entry_node');
  rename(root, 'terminal_nodes', 'terminal', 'terminal_nodes');
  const nodes = root.get('nodes', true);
  if (isSeq(nodes)) {
    nodes.items.forEach((node, index) => {
      if (!isMap(node)) return;
      rename(node, 'node_id', 'id', `nodes[${index}].node_id`);
      rename(node, 'kind', 'type', `nodes[${index}].kind`);
      rename(node, 'input', 'with', `nodes[${index}].input`);
      if (plain(node, 'recipe') === 'none') node.delete('recipe');   // «none» is what a node without a recipe gets
      for (const pair of node.items) {
        const key = name(pair.key);
        if (![...schema.nodeFields.required, ...schema.nodeFields.optional, ...runner.node, ...readers.node].includes(key)) notCarried.push({ path: `nodes[${index}].${key}`, word: key });
      }
    });
  }
  const edges = root.get('edges', true);
  if (isSeq(edges)) edges.items.forEach((edge, index) => {
    if (!isMap(edge)) return;
    for (const pair of edge.items) {
      const key = name(pair.key);
      if (![...schema.edgeFields.required, ...schema.edgeFields.optional, ...runner.edge, ...readers.edge].includes(key)) notCarried.push({ path: `edges[${index}].${key}`, word: key });
    }
  });
  for (const pair of root.items) {
    const key = name(pair.key);
    if (![...schema.topLevelFields.required, ...schema.topLevelFields.optional, ...runner.graph, ...readers.graph].includes(key)) notCarried.push({ path: key, word: key });
  }
  const loop = root.get('loop', true);
  if (isMap(loop)) {
    for (const pair of loop.items) {
      const key = name(pair.key);
      if (![...schema.loopFields, ...runner.loop, ...readers.loop].includes(key)) notCarried.push({ path: `loop.${key}`, word: key });
    }
    const budget = loop.get('budget', true);
    if (isMap(budget)) for (const pair of budget.items) {
      const key = name(pair.key);
      if (!schema.loopBudgetFields.includes(key)) notCarried.push({ path: `loop.budget.${key}`, word: key });
    }
  }
  return { text: doc.toString({ lineWidth: 0 }), notCarried };   // 0 = a long line stays one line, so the move can be read
}

export interface WeaveCheckRow {
  readonly file: string;
  readonly status: 'same' | 'different' | 'refused' | 'other';
  readonly notCarried: readonly NotCarried[];
  readonly differences: readonly EngineInputDifference[];
  readonly error?: string;
}

/** The same question as the runner's: does the file stand in the graphs/ of this program? */
function isOurGraph(file: string): boolean {
  try { return realpathSync(file).startsWith(realpathSync(defaultGraphsDir()) + sep); } catch { return false; }
}

/** Check a supplied list without allowing one unreadable file to hide its neighbours. */
export function checkWeaveFiles(files: readonly string[], options: { classifyNonGraphs?: boolean } = {}): WeaveCheckRow[] {
  return files.map(file => {
    try {
      const source = readFileSync(file, 'utf8');
      const document = parseDocument(source);
      const root = document.contents;
      if (options.classifyNonGraphs && document.errors.length === 0 && isMap(root)
        && plain(root, 'apiVersion') !== 'elanous.dev/graph/v2'
        && !['nodes', 'entry_node', 'terminal_nodes', 'edges'].some(key => root.has(key))) {
        return { file, status: 'other' as const, notCarried: [], differences: [], error: 'not a graph candidate' };
      }
      const converted = weaveFromOldForm(source);
      const alreadyWeave = converted.text === source && isMap(root)
        && plain(root, 'apiVersion') === 'elanous.dev/graph/v2';
      const parsed = alreadyWeave ? undefined : parseOldForm(source, file);
      const trustedRecipes = isOurGraph(file);
      // What is not carried is named in the row; a Weave file that already stands is read as strictly as when it is written.
      const lowered = lowerGraphV2(converted.text, { label: file, warnUnknownWords: !alreadyWeave, trustedRecipes });
      if ((parsed && (!parsed.template || parsed.errors.length)) || !lowered.template || lowered.errors.length) {
        const issues = [...(parsed?.errors ?? []), ...lowered.errors];
        return { file, status: 'refused' as const, notCarried: converted.notCarried, differences: [],
          error: issues.map(issue => `${issue.path}: ${issue.message}`).join('; ') || 'graph could not be parsed' };
      }
      const differences = alreadyWeave ? [] : sameEngineInput(source, converted.text, { trustedRecipes });
      return { file, status: differences.length || converted.notCarried.length ? 'different' as const : 'same' as const,
        notCarried: converted.notCarried, differences };
    } catch (error) {
      return { file, status: 'refused' as const, notCarried: [], differences: [], error: error instanceof Error ? error.message : String(error) };
    }
  });
}

/** Writes the Weave form of one graph to a new file, only when the engine gets the same from both. Otherwise the row says what stops it, and there is
 *  no file. A file that exists is never replaced. */
export function writeWeaveFile(file: string, out: string): WeaveCheckRow {
  if (resolve(file) === resolve(out)) throw new Error('the new file cannot be the old one');
  const row = checkWeaveFiles([file])[0]!;
  if (row.status === 'same') writeFileSync(out, weaveFromOldForm(readFileSync(file, 'utf8')).text, { flag: 'wx' });
  return row;
}

/** Enumerate YAML candidates independently of recipe catalogs; report unreadable directories too. */
export function operationsGraphFiles(roots: readonly string[]): string[] {
  const files: string[] = [];
  const walk = (dir: string): void => {
    let entries: Dirent[];
    try { entries = readdirSync(dir, { withFileTypes: true }); }
    catch { files.push(dir); return; }
    for (const entry of entries) {
      const name = String(entry.name);
      if (entry.isDirectory()) {
        if (name !== '_schema' && name !== '.git' && name !== 'node_modules') walk(join(dir, name));
      } else if (/\.ya?ml$/i.test(name) && !/^recipes\.ya?ml$/i.test(name) && !/\.(?:layout|schema)\.ya?ml$/i.test(name)) {
        files.push(join(dir, name));
      }
    }
  };
  for (const root of roots) walk(root);
  return files.sort();
}
