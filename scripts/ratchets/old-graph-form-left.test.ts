import { expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { isMap, parseDocument } from 'yaml';
import { checkWeaveFiles, operationsGraphFiles } from '../../src/graph-v2/from-old-form.js';
import { candidateTriggerYaml } from '../../src/loops/host-schedule-migrate.js';

// The move to the Weave stays finished. Every YAML under graphs/ and plugins/ that still has the words of the old form
// (nodes, entry_node, terminal_nodes or edges at the top, without apiVersion elanous.dev/graph/v2) is named in
// old-graph-form-left.tsv with its kind and its reason. A new file in the old form is red. A named file that has moved
// or is gone is red too, so the list only gets shorter. old-graph-form.test.ts beside this one compares with the merge
// base; this one reads the whole tree, so it also holds where there is no base.
const root = resolve(import.meta.dir, '../..');
const listFile = resolve(import.meta.dir, 'old-graph-form-left.tsv');
const kinds = ['graph', 'release', 'plugin', 'not-a-graph', 'state-folder'];
// A graph that has no file in this repository is named by its id: it lives in the state folder of a headquarters.
const STATE = 'state-folder:';

function form(text: string): 'old' | 'weave' | 'other' {
  const doc = parseDocument(text);
  const top = doc.contents;
  if (doc.errors.length || !isMap(top)) return 'other';
  if ((top.get('apiVersion') as unknown) === 'elanous.dev/graph/v2') return 'weave';
  return ['nodes', 'entry_node', 'terminal_nodes', 'edges'].some(key => top.has(key)) ? 'old' : 'other';
}

function named(): Map<string, { kind: string; reason: string }> {
  const out = new Map<string, { kind: string; reason: string }>();
  if (!existsSync(listFile)) return out;
  for (const line of readFileSync(listFile, 'utf8').split('\n')) {
    if (!line.trim() || line.startsWith('#')) continue;
    const [path = '', kind = '', reason = ''] = line.split('\t');
    out.set(path, { kind, reason });
  }
  return out;
}

test('every file still in the old graph form is named with its reason', () => {
  const files = operationsGraphFiles([resolve(root, 'graphs'), resolve(root, 'plugins')]);
  const list = named();
  const old: string[] = [];
  const weave: string[] = [];
  for (const file of files) {
    let text: string;
    try { text = readFileSync(file, 'utf8'); } catch { continue; }   // a folder that cannot be read is no graph file
    const is = form(text);
    if (is === 'old') old.push(file);
    if (is === 'weave') weave.push(file);
  }
  // A Weave file that the engine refuses is not finished either.
  const refusedWeaves = checkWeaveFiles(weave).filter(row => row.status !== 'same').map(row => `${relative(root, row.file)}: Weave file refused: ${row.error ?? row.status}`);
  const count = (kind: string): number => old.filter(file => list.get(relative(root, file))?.kind === kind).length;
  console.log(`@@count yaml=${files.length} weave=${weave.length} old=${old.length} graph=${count('graph')} release=${count('release')} plugin=${count('plugin')} not-a-graph=${count('not-a-graph')} state-folder=${[...list.values()].filter(entry => entry.kind === 'state-folder').length}`);
  const problems: string[] = [...refusedWeaves];
  const left = new Set(old.map(file => relative(root, file)));
  for (const path of left) if (!list.has(path)) problems.push(`${path}: old form and not named in scripts/ratchets/old-graph-form-left.tsv (write it as a Weave: eln graph weave <file>)`);
  // The graphs of moved crontab lines are named while the generator writes the old form. When it writes Weaves, the lines come out.
  const generated = form(candidateTriggerYaml({ line: 1, cron: '* * * * *', bucket: 'hq', rule: 'rule', reason: 'reason', payload: 'true', folder: 'ops', graphId: 'cron-sample' }));
  for (const [path, entry] of list) {
    if (path.startsWith(STATE) || entry.kind === 'state-folder') {
      const id = path.slice(STATE.length);
      if (!path.startsWith(STATE) || entry.kind !== 'state-folder' || !/^[a-z0-9](?:[a-z0-9-]|<host>)*$/u.test(id)) problems.push(`${path}: a state-folder line is «state-folder:<graph id>» with the kind state-folder`);
      else if (existsSync(resolve(root, 'graphs', `${id}.yaml`)) || existsSync(resolve(root, 'graphs/triggers', `${id}.yaml`))) problems.push(`${path}: has a file in this repository now: name the file, not the id`);
      else if (id.startsWith('cron-') && generated !== 'old') problems.push(`${path}: the generator of moved crontab lines no longer writes the old form: take the line out once the state files are written again`);
      if (entry.reason.trim().length < 12) problems.push(`${path}: no reason`);
      continue;
    }
    if (!left.has(path)) problems.push(`${path}: named but no longer in the old form: take the line out`);
    if (!kinds.includes(entry.kind)) problems.push(`${path}: kind «${entry.kind}» is not one of ${kinds.join(', ')}`);
    if (entry.reason.trim().length < 12) problems.push(`${path}: no reason`);
  }
  expect(problems).toEqual([]);
});
