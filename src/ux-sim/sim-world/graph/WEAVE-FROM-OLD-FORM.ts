import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { resolve } from 'node:path';
import { checkWeaveFiles, operationsGraphFiles, weaveFromOldForm, writeWeaveFile } from '../../../graph-v2/from-old-form.js';
import { lowerGraphV2 } from '../../../graph-v2/lower.js';
import { sameEngineInput } from '../../../graph-v2/same-engine-input.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const old = `graph_id: sample
version: 3
entry_node: start
terminal_nodes: [done, failed]
nodes:
  - { node_id: start, kind: gate, recipe: none, max_visits: 2 }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: failed, kind: observe, recipe: none, max_visits: 1 }
edges:
  - { from: start, on: outcome, map: { ok: done, failed: failed } }
`;
const weave = `apiVersion: elanous.dev/graph/v2
graph: { id: sample, version: 3.0.0, layer: flow, purpose: sample }
entry: start
terminal: [done, failed]
nodes:
  - { id: start, type: gate, max_visits: 2 }
  - { id: done, type: gate }
  - { id: failed, type: observe }
edges:
  - { from: start, on: outcome, map: { ok: done, failed: failed } }
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-FROM-OLD-FORM',
  title: 'Old graph conversion reports lost words and compares engine input',
  async run(ctx) {
    const converted = weaveFromOldForm(`# preserved\n${old}`);
    const lost = weaveFromOldForm(old.replace('recipe: none', 'mystery: kept'));
    const differences = {
      visits: sameEngineInput(old, weave.replace('max_visits: 2', 'max_visits: 1')).map(item => item.path),
      edge: sameEngineInput(old, weave.replace('ok: done', 'ok: failed')).map(item => item.path),
      recipe: sameEngineInput(old.replace('recipe: none', 'recipe: cmd:echo'), weave).map(item => item.path),
    };
    const files = operationsGraphFiles([resolve('graphs'), resolve('plugins')]);
    const rows = checkWeaveFiles(files);
    const baseline = JSON.parse(readFileSync(resolve('src/graph-v2/from-old-form.baseline.json'), 'utf8')) as { same: number };
    const same = rows.filter(row => row.status === 'same').length;
    const missing = checkWeaveFiles([resolve(ctx.universeRoot, 'does-not-exist.yaml')]);
    const runDir = resolve(ctx.universeRoot, 'weave-run');
    mkdirSync(runDir, { recursive: true });
    const oldPath = resolve(runDir, 'old.yaml');
    const weavePath = resolve(runDir, 'weave.yaml');
    const recipePath = resolve(runDir, 'recipes.yaml');
    writeFileSync(oldPath, old);
    writeFileSync(weavePath, converted.text);
    writeFileSync(recipePath, '{}\n');
    const invalidPath = resolve(runDir, 'invalid.yaml');
    writeFileSync(invalidPath, 'bad: [');
    const invalid = checkWeaveFiles([invalidPath]);
    const oldRun = await runGraph(oldPath, { runId: 'old', deps: { root: resolve(runDir, 'runs') } });
    const weaveRun = await runGraph(weavePath, { runId: 'weave', deps: { root: resolve(runDir, 'runs') } });
    const oldRecord = JSON.parse(readFileSync(resolve(runDir, 'runs', 'graph-runs', 'sample', 'old.json'), 'utf8')) as { status: string };
    const weaveRecord = JSON.parse(readFileSync(resolve(runDir, 'runs', 'graph-runs', 'sample', 'weave.json'), 'utf8')) as { status: string };
    const oldPathNodes = oldRun.nodes.map(node => node.nodeId);
    const weavePathNodes = weaveRun.nodes.map(node => node.nodeId);
    const convertedDifferences = sameEngineInput(old, converted.text);
    // Writing: the same bytes twice, never over a file, and no file when a word cannot be carried (these came from fleet/WEAVE-FROM-OLD-FORM, #54202).
    const out = (name: string): string => resolve(runDir, `${name}.out.yaml`), from = (name: string, text: string): string => { const f = resolve(runDir, `${name}.in.yaml`); writeFileSync(f, text); return f; };
    const good = from('good', old), first = writeWeaveFile(good, out('first')), second = writeWeaveFile(good, out('second'));
    let again = ''; try { writeWeaveFile(from('other', old.replace('sample', 'other')), out('first')); } catch (error) { again = String(error); }
    const looped = writeWeaveFile(from('loop', `${old}loop: { root: origin, parent: previous, stage: work }\n`), out('loop')), loop = existsSync(out('loop')) ? lowerGraphV2(readFileSync(out('loop'), 'utf8')).template?.loop : undefined;
    const stops = { command: writeWeaveFile(from('command', old.replace('recipe: none', 'recipe: cmd:danger')), out('command')), word: writeWeaveFile(from('word', `${old}mystery: true\n`), out('word')) };
    const written = { first: first.status, second: second.status, sameBytes: readFileSync(out('first'), 'utf8') === readFileSync(out('second'), 'utf8') && readFileSync(out('first'), 'utf8').includes('id: sample'), again: /EEXIST/u.test(again),
      loop: [looped.status, loop?.root, loop?.parent, loop?.stage].join(), command: JSON.stringify(stops.command).includes('recipe') && !existsSync(out('command')), word: JSON.stringify(stops.word).includes('mystery') && !existsSync(out('word')) };
    // Exercise the shipped CLI, not just its conversion helpers. Each output is new.
    const cliInput = from('cli-good', old);
    const cliBadInput = from('cli-word', `${old}mystery: true\n`);
    const cliOut = (name: string): string => out(`cli-${name}`);
    const cli = (input: string, output: string) => spawnElanousSync(['graph', 'weave', input, '--out', output], { stateDir: ctx.universeRoot, encoding: 'utf8', timeout: 60000 });
    const cliFirst = cli(cliInput, cliOut('first'));
    const cliSecond = cli(cliInput, cliOut('second'));
    const cliBad = cli(cliBadInput, cliOut('word'));
    const parseRow = (text: string | Buffer): { status?: string; notCarried?: { word?: string }[] } | undefined => {
      const textStr = typeof text === 'string' ? text : Buffer.isBuffer(text) ? text.toString('utf8') : '';
      try { return JSON.parse(textStr.trim()); } catch { return undefined; }
    };
    const firstRow = parseRow(String(cliFirst.stdout)), secondRow = parseRow(String(cliSecond.stdout)), badRow = parseRow(String(cliBad.stdout));
    const firstExists = existsSync(cliOut('first')), secondExists = existsSync(cliOut('second'));
    const firstBytes = firstExists ? readFileSync(cliOut('first')) : undefined;
    const secondBytes = secondExists ? readFileSync(cliOut('second')) : undefined;
    const cliObserved = {
      first: { exit: cliFirst.status, row: firstRow, stderr: cliFirst.stderr, error: String(cliFirst.error ?? ''), file: firstExists },
      second: { exit: cliSecond.status, row: secondRow, stderr: cliSecond.stderr, error: String(cliSecond.error ?? ''), file: secondExists },
      sameBytes: !!firstBytes && !!secondBytes && firstBytes.equals(secondBytes),
      differences: firstBytes ? sameEngineInput(old, firstBytes.toString('utf8')) : ['no output'],
      bad: { exit: cliBad.status, row: badRow, stderr: cliBad.stderr, error: String(cliBad.error ?? ''), file: existsSync(cliOut('word')) },
    };
    ctx.recorder.event('weave.cli', cliObserved);
    if (cliFirst.status !== 0 || firstRow?.status !== 'same' || !firstExists
      || cliSecond.status !== 0 || secondRow?.status !== 'same' || !secondExists || !cliObserved.sameBytes || cliObserved.differences.length
      || cliBad.status !== 1 || !badRow || badRow.status === 'same' || !badRow.notCarried?.some(item => item.word === 'mystery') || cliObserved.bad.file) {
      return simWorldFailure(`expected graph weave --out to write equivalent identical bytes twice and refuse mystery without a file; observed ${JSON.stringify(cliObserved)}`, 'graph weave CLI contract failed');
    }
    const result = { written, files: files.length, rows: rows.length, same, baseline: baseline.same, differences, convertedDifferences, oldPathNodes, weavePathNodes, oldStatus: oldRun.status, weaveStatus: weaveRun.status };
    ctx.recorder.event('weave.from-old-form', result);
    if (!converted.text.includes('# preserved') || converted.notCarried.length || JSON.stringify(lost.notCarried) !== '[{"path":"nodes[0].mystery","word":"mystery"}]' || !lost.text.includes('mystery: kept')
      || weaveFromOldForm(weave).text !== weave || convertedDifferences.length
      || !differences.visits.includes('nodes[0].maxVisits') || !differences.edge.includes('edges[0].map.ok')
      || !differences.recipe.includes('nodes[0].recipe') || rows.length !== files.length || same < baseline.same
      || missing[0]?.status !== 'refused' || !missing[0].error || invalid[0]?.status !== 'refused' || !invalid[0].error
      || oldRun.status !== 'done' || oldRun.status !== weaveRun.status || oldRecord.status !== 'done' || weaveRecord.status !== 'done' || JSON.stringify(oldPathNodes) !== JSON.stringify(weavePathNodes)
      || oldPathNodes.length === 0
      || JSON.stringify(written) !== JSON.stringify({ first: 'same', second: 'same', sameBytes: true, again: true, loop: 'same,origin,previous,work', command: true, word: true })) {
      return simWorldFailure(JSON.stringify(result), 'conversion, comparison or inventory contract failed');
    }
    return { ok: true };
  },
}];
