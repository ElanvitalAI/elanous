import { expect, test } from 'bun:test';
import { sameEngineInput } from './same-engine-input.js';
import { lowerGraphV2 } from './lower.js';
import { checkWeaveFiles, operationsGraphFiles, weaveFromOldForm } from './from-old-form.js';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const old = `graph_id: sample
version: 3
entry_node: start
terminal_nodes: [done, failed]
nodes:
  - node_id: start
    kind: gate
    recipe: none
    max_visits: 2
  - node_id: done
    kind: gate
    recipe: none
    max_visits: 1
  - node_id: failed
    kind: observe
    recipe: none
    max_visits: 1
edges:
  - from: start
    on: outcome
    map: { ok: done, failed: failed }
`;
// A word that neither form will ever have: the words that Weave lacks today are being added.
const lost = old.replace('kind: gate\n', 'kind: gate\n    mystery: kept\n');
const weave = `apiVersion: elanous.dev/graph/v2
graph: { id: sample, version: 3.0.0, layer: flow, purpose: sample }
cap: L3
entry: start
terminal: [done, failed]
nodes:
  - { id: start, type: gate, max_visits: 2 }
  - { id: done, type: gate }
  - { id: failed, type: observe }
edges:
  - from: start
    on: outcome
    map: { ok: done, failed: failed }
`;

test('rewrites an integer version as a semver string', () => {
  expect(weaveFromOldForm(old).text).toContain('version: 3.0.0');
});

test('compares actual parsed engine inputs', () => {
  expect(sameEngineInput(old, weave)).toEqual([]);
});

test('reports lost max visits, edge target, and recipe', () => {
  expect(sameEngineInput(old, weave.replace('max_visits: 2', 'max_visits: 1')).map(d => d.path)).toContain('nodes[0].maxVisits');
  expect(sameEngineInput(old, weave.replace('ok: done', 'ok: failed')).map(d => d.path)).toContain('edges[0].map.ok');
  expect(sameEngineInput(old.replace('recipe: none', 'recipe: cmd:echo'), weave).map(d => d.path)).toContain('nodes[0].recipe');
});

test('rewrites while reporting unsupported words and retaining comments', () => {
  const source = `# preserved\n${lost}`;
  const result = weaveFromOldForm(source);
  expect(result.text).toContain('# preserved');
  expect(result.notCarried).toEqual([{ path: 'nodes[0].mystery', word: 'mystery' }]);
  expect(sameEngineInput(lost, result.text).map(item => item.path)).toContain('nodes[0].ext.elanous.unmapped.mystery');
  // «recipe: none» says that there is no recipe: nothing is lost without it
  expect(weaveFromOldForm(old).notCarried).toEqual([]);
  expect(sameEngineInput(old, weaveFromOldForm(old).text)).toEqual([]);
  expect(weaveFromOldForm(weave)).toEqual({ text: weave, notCarried: [] });
});

test('refuses a conflicting rename instead of dropping a word', () => {
  expect(() => weaveFromOldForm(old.replace('node_id: start\n', 'node_id: start\n    id: other\n')))
    .toThrow('nodes[0].node_id: cannot rename node_id to existing id');
});

test('names a sentinel when reader-only words are not carried outside our graphs', () => {
  const result = weaveFromOldForm(`${old}loop:\n  owner: TC\n`);
  expect(result.notCarried).toEqual([{ path: 'sentinel', word: 'sentinel' }]);
  expect(result.text).toContain('owner: TC');
  expect(weaveFromOldForm(old).notCarried).toEqual([]);
});

test('reports unsupported nested loop words without removing them', () => {
  const result = weaveFromOldForm(`${old}\nloop:\n  mystery: kept\n  budget:\n    extra: 5\n`);
  expect(result.notCarried).toContainEqual({ path: 'loop.mystery', word: 'mystery' });
  expect(result.notCarried).toContainEqual({ path: 'loop.budget.extra', word: 'extra' });
  expect(result.text).toContain('mystery: kept');
  expect(result.text).toContain('extra: 5');
});

test('invalid input is not declared equivalent', () => {
  expect(sameEngineInput('bad: [', weave).length).toBeGreaterThan(0);
});

test('checks every discovered file and continues after read and parse errors', () => {
  const dir = mkdtempSync(join(tmpdir(), 'weave-inventory-'));
  try {
    mkdirSync(join(dir, 'ops'));
    writeFileSync(join(dir, 'ops', 'recipes.yaml'), '{}');
    writeFileSync(join(dir, 'ops', 'old.yaml'), lost);
    writeFileSync(join(dir, 'ops', 'weave.yaml'), weave);
    writeFileSync(join(dir, 'ops', 'invalid.yaml'), 'bad: [');
    mkdirSync(join(dir, 'no-catalog'));
    writeFileSync(join(dir, 'no-catalog', 'graph.yaml'), old);
    const files = operationsGraphFiles([dir]);
    expect(files).toHaveLength(4);
    expect(files).toContain(join(dir, 'no-catalog', 'graph.yaml'));
    const rows = checkWeaveFiles([...files, join(dir, 'missing.yaml')]);
    expect(rows).toHaveLength(5);
    expect(rows.find(row => row.file.endsWith('weave.yaml'))?.status).toBe('same');
    expect(rows.find(row => row.file.endsWith('invalid.yaml'))?.status).toBe('refused');
    expect(rows.find(row => row.file.endsWith('missing.yaml'))?.error).toContain('ENOENT');
    expect(rows.find(row => row.file.endsWith('old.yaml'))?.notCarried.map(item => item.path)).toContain('nodes[0].mystery');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('graph weave CLI checks all files without changing them', () => {
  const dir = mkdtempSync(join(tmpdir(), 'weave-cli-'));
  try {
    const graph = join(dir, 'graph.yaml');
    writeFileSync(graph, lost);
    writeFileSync(join(dir, 'bad.yaml'), 'bad: [');
    writeFileSync(join(dir, 'policy.yaml'), 'graph_id: policy\nmilestones: []\n');
    const script = `import {Command} from 'commander'; import {registerGraphCommands} from './src/graph-runner/graph-cli.ts'; const p=new Command(); registerGraphCommands(p, {}); await p.parseAsync(['node','eln','graph','weave',${JSON.stringify(dir)},'--all']);`;
    const run = spawnSync('bun', ['-e', script], { cwd: resolve('.'), encoding: 'utf8' });
    expect(run.status).toBe(1);
    const lines = run.stdout.trim().split('\n').map(line => JSON.parse(line));
    expect(lines).toHaveLength(4);
    expect(lines.find(row => row.file === graph)?.status).toBe('different');
    expect(lines.find(row => row.file?.endsWith('bad.yaml'))?.status).toBe('refused');
    expect(lines.find(row => row.file?.endsWith('policy.yaml'))?.status).toBe('other');
    expect(lines[3].same + lines[3].different + lines[3].refused).toBe(2);
    expect(lines[3].other).toBe(1);
    expect(readFileSync(graph, 'utf8')).toBe(lost);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('graph weave all fails closed for empty and unreadable inventories and succeeds for equivalent graphs', () => {
  const dir = mkdtempSync(join(tmpdir(), 'weave-cli-gate-'));
  try {
    const run = (path: string) => {
      const script = `import {Command} from 'commander'; import {registerGraphCommands} from './src/graph-runner/graph-cli.ts'; const p=new Command(); registerGraphCommands(p, {}); await p.parseAsync(['node','eln','graph','weave',${JSON.stringify(path)},'--all']);`;
      return spawnSync('bun', ['-e', script], { cwd: resolve('.'), encoding: 'utf8' }).status;
    };
    expect(run(dir)).toBe(1);
    expect(run(join(dir, 'missing'))).toBe(1);
    writeFileSync(join(dir, 'graph.yaml'), old);
    expect(run(dir)).toBe(0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 60_000);

test('a green weave inventory check does not switch multiple graph files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'weave-green-inventory-'));
  try {
    const files = [join(dir, 'first.yaml'), join(dir, 'second.yaml')];
    const sources = [old, old.replace('graph_id: sample', 'graph_id: second')];
    files.forEach((file, index) => writeFileSync(file, sources[index]!));
    const script = `import {Command} from 'commander'; import {registerGraphCommands} from './src/graph-runner/graph-cli.ts'; const p=new Command(); registerGraphCommands(p, {}); await p.parseAsync(['node','eln','graph','weave',${JSON.stringify(dir)},'--all']);`;
    const run = spawnSync('bun', ['-e', script], { cwd: resolve('.'), encoding: 'utf8' });
    expect(run.status).toBe(0);
    const lines = run.stdout.trim().split('\n').map(line => JSON.parse(line));
    for (const file of files) expect(lines.find(row => row.file === file)?.status).toBe('same');
    expect(lines.at(-1)).toMatchObject({ same: 2, refused: 0, different: 0 });
    files.forEach((file, index) => expect(readFileSync(file, 'utf8')).toBe(sources[index]!));
    expect(operationsGraphFiles([dir])).toEqual(files);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 60_000);

test('repository operations graph equivalence does not fall below baseline', () => {
  const baseline = JSON.parse(readFileSync(new URL('./from-old-form.baseline.json', import.meta.url), 'utf8')) as { same: number };
  const files = operationsGraphFiles([resolve('graphs'), resolve('plugins')]);
  const rows = checkWeaveFiles(files);
  expect(rows.length).toBe(files.length);
  expect(rows.filter(row => row.status === 'same').length).toBeGreaterThanOrEqual(baseline.same);
}, 120_000);

test('release lowering preserves the packed-service gate and its outcomes', () => {
  const file = resolve('graphs/release/release-loop.yaml');
  const result = lowerGraphV2(readFileSync(file, 'utf8'), { label: file, trustedRecipes: true, withoutUnits: true });
  expect(result.errors).toEqual([]);
  expect(result.template?.nodes.find(node => node.nodeId === 'packed-service')).toMatchObject({
    nodeId: 'packed-service', kind: 'gate', recipe: 'cmd:packed-service', maxVisits: 1,
  });
  expect(result.template?.edges.filter(edge => edge.from === 'prepare' || edge.from === 'packed-service')).toEqual([
    { from: 'prepare', on: 'outcome', map: { ok: 'packed-service', fail: 'traffic-failed-restore', error: 'traffic-failed-restore' } },
    { from: 'packed-service', on: 'outcome', map: { ok: 'upgrade', fail: 'traffic-failed-restore', error: 'traffic-failed-restore' } },
  ]);
});

test('release approval gates survive conversion with derived parallel edges', () => {
  const source = readFileSync('graphs/release/release-loop.yaml', 'utf8');
  const weave = weaveFromOldForm(source);
  expect(sameEngineInput(source, weave.text, { trustedRecipes: true })).toEqual([]);
});

test('preserves a scalar context and an explicitly empty input when lowering trusted old form', () => {
  for (const input of ['{ context: "$input" }', '{}']) {
    const source = old.replace('recipe: none\n', `recipe: none\n    input: ${input}\n`);
    const moved = weaveFromOldForm(source, { trusted: true });
    expect(sameEngineInput(source, moved.text, { trustedRecipes: true })).toEqual([]);
  }
});

test('trusted recipe literals remain literal while normal bindings still resolve', () => {
  const source = old.replace('recipe: none\n    max_visits: 2', "recipe: 'handler:test'\n    input: { arg: '$input.value' }\n    max_visits: 2");
  const moved = weaveFromOldForm(source, { trusted: true });
  expect(moved.notCarried).toEqual([]);
  expect(moved.text).toContain('legacy_literal_input: true');
  expect(sameEngineInput(source, moved.text, { trustedRecipes: true })).toEqual([]);
  expect(sameEngineInput(source, moved.text.replace('legacy_literal_input: true', ''), { trustedRecipes: true }).some(d => d.path === 'nodes[0].input')).toBe(true);
  expect(lowerGraphV2(moved.text).errors.some(e => e.path.includes('legacy_literal_input'))).toBe(true);
});
