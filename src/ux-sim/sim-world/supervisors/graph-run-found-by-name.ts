import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUPERVISORS-GRAPH-RUN-FOUND-BY-NAME',
  title: 'A tick finds a known graph run by its filename',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'found-by-name');
    const runs = join(root, 'graph-runs');
    mkdirSync(runs, { recursive: true });
    for (let g = 0; g < 300; g++) {
      const graphId = `graph-${g}`;
      const dir = join(runs, graphId);
      mkdirSync(dir, { recursive: true });
      for (let r = 0; r < 10; r++) {
        const runId = `run-${r}`;
        writeFileSync(join(dir, `${runId}.json`), JSON.stringify({ graphId, runId, status: 'done', startedAt: '2026-01-01T00:00:00Z', path: [], nodes: [], executed: 0, dryRun: false }));
      }
    }
    const file = join(root, 'graph.yaml');
    writeFileSync(file, 'graph_id: graph-0\nversion: 1\nentry_node: done\nterminal_nodes: [done]\nnodes:\n  - { node_id: done, kind: gate, max_visits: 1 }\nedges: []\n');
    const trace = join(root, 'trace');
    const module = resolve('src/graph-runner/graph-tick.ts');
    const script = `import { graphTick } from ${JSON.stringify(module)}; try { await graphTick(${JSON.stringify(file)}, {resumeRunId:'run-0', deps:{root:${JSON.stringify(root)}}, registryRoot:${JSON.stringify(root)}}); } catch(e) { console.error(String(e)); }`;
    const child = spawnSync('strace', ['-f', '-e', 'trace=openat', '-o', trace, process.execPath, '-e', script], { encoding: 'utf8', timeout: 30000 });
    if (child.error || child.status !== 0) return { ok: false, diff: `trace failed: ${String(child.error ?? child.stderr)}` };
    const opened = readFileSync(trace, 'utf8').split('\n').filter(line => line.includes(`${runs}/`) && line.includes('.json"'));
    const runner = resolve('src/graph-runner/runner.ts');
    const check = (name: string, expression: string, expected: number) => {
      const output = join(root, `trace-${name}`);
      const js = `import { findGraphRun, lookupGraphRuns } from ${JSON.stringify(runner)}; const root = ${JSON.stringify(root)}; console.log(JSON.stringify(${expression}));`;
      const p = spawnSync('strace', ['-f', '-e', 'trace=openat', '-o', output, process.execPath, '-e', js], { encoding: 'utf8', timeout: 30000 });
      const lines = readFileSync(output, 'utf8').split('\n').filter(line => line.includes(`${runs}/`) && line.includes('.json"'));
      return { ok: p.status === 0 && lines.length === expected, reads: lines.length, value: p.stdout, error: p.stderr };
    };
    const direct = check('direct', "findGraphRun('graph-0', 'run-0', root)", 1);
    const graph = check('graph', "lookupGraphRuns(root, {graphId:'graph-0'}).runs", 10);
    const exact = check('exact', "lookupGraphRuns(root, {runId:'run-0'}).runs", 300);
    const baselineScript = `import { listGraphRuns } from ${JSON.stringify(runner)}; const all = listGraphRuns(${JSON.stringify(root)}).runs; console.log(JSON.stringify({direct:all.find(r => r.graphId === 'graph-0' && r.runId === 'run-0'), graph:all.filter(r => r.graphId === 'graph-0'), exact:all.filter(r => r.runId === 'run-0')}));`;
    const baseline = spawnSync(process.execPath, ['-e', baselineScript], { encoding: 'utf8', timeout: 30000, maxBuffer: 4 * 1024 * 1024 });
    const expected = baseline.status === 0 ? JSON.parse(baseline.stdout) : null;
    const knownRunMatchesFullRead = direct.ok && direct.reads === 1 && expected !== null && JSON.stringify(expected.direct) === direct.value.trim();
    const equivalent = expected !== null && JSON.stringify(expected.direct) === direct.value.trim() && JSON.stringify(expected.graph) === graph.value.trim() && JSON.stringify(expected.exact) === exact.value.trim();
    writeFileSync(join(runs, 'graph-0', 'bad-one.json'), '{');
    const otherGraphId = 'other';
    writeFileSync(join(runs, 'graph-0', 'wrong-one.json'), JSON.stringify({ graphId: otherGraphId, runId: 'wrong-one' }));
    const cli = resolve('src/graph-runner/graph-cli.ts');
    const runCli = (id: string) => {
      const js = `import { Command } from 'commander'; import { registerGraphCommands } from ${JSON.stringify(cli)}; const p = new Command().exitOverride(); registerGraphCommands(p, {root:${JSON.stringify(root)}}); await p.parseAsync(['node','elanous','graph','runs','status',${JSON.stringify(id)}]);`;
      return spawnSync(process.execPath, ['-e', js], { encoding: 'utf8', timeout: 30000 });
    };
    const duplicate = runCli('run-0');
    const corrupt = runCli('bad-one');
    const mismatch = runCli('wrong-one');
    const missing = runCli('missing-one');
    const facts = { reads: opened.length, paths: [...new Set(opened)], stderr: child.stderr, directReads: direct.reads, graphReads: graph.reads, exactReads: exact.reads, equivalent, duplicate: duplicate.stderr, corrupt: corrupt.stderr, mismatch: mismatch.stderr, missing: missing.stderr };
    ctx.recorder.event('graph.tick.named-run.reads', facts);
    return opened.length === 2 && opened.some(line => line.includes('/graph-0/run-0.json"')) && opened.every(line => line.includes('/graph-0/')) && child.stderr.includes('graph run is not awaiting a recorded decision') && direct.ok && graph.ok && exact.ok && equivalent && knownRunMatchesFullRead && duplicate.status === 1 && duplicate.stderr.includes('ambiguous run id') && corrupt.status === 1 && corrupt.stderr.includes('못 읽은 원장 1') && mismatch.status === 1 && mismatch.stderr.includes('못 읽은 원장 1') && missing.status === 1 && missing.stderr.includes('no run: missing-one') && !missing.stderr.includes('못 읽은 원장')
      ? { ok: true } : { ok: false, diff: JSON.stringify(facts) };
  },
}, {
  id: 'GRAPH-RUN-FOUND-BY-NAME-AMBIGUOUS',
  title: 'A run id shared by two graphs is refused as ambiguous',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'found-by-name-ambiguous');
    const runId = 'shared-run';
    for (const graphId of ['graph-a', 'graph-b']) {
      const dir = join(root, 'graph-runs', graphId);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `${runId}.json`), JSON.stringify({ graphId, runId, status: 'done', startedAt: '2026-01-01T00:00:00Z', path: [], nodes: [], executed: 0, dryRun: false }));
    }
    const result = runStatus(root, runId);
    const ok = result.status === 1 && result.stderr.includes('ambiguous run id');
    ctx.recorder.event('graph.run.named.ambiguous', { status: result.status, stderr: result.stderr });
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify(result) };
  },
}, {
  id: 'GRAPH-RUN-FOUND-BY-NAME-BROKEN',
  title: 'Missing, broken and identity-mismatched runs are refused',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'found-by-name-broken');
    const [graphId, otherGraphId] = ['graph-a', 'graph-b'];
    const dir = join(root, 'graph-runs', graphId!);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'broken-run.json'), '{');
    writeFileSync(join(dir, 'wrong-run.json'), JSON.stringify({ graphId, runId: 'another-run', status: 'done', startedAt: '2026-01-01T00:00:00Z', path: [], nodes: [], executed: 0, dryRun: false }));
    writeFileSync(join(dir, 'wrong-graph.json'), JSON.stringify({ graphId: otherGraphId, runId: 'wrong-graph', status: 'done', startedAt: '2026-01-01T00:00:00Z', path: [], nodes: [], executed: 0, dryRun: false }));
    const ids = ['missing-run', 'broken-run', 'wrong-run', 'wrong-graph'];
    const results = ids.map(id => ({ id, ...runStatus(root, id) }));
    const ok = results.every(({ id, status, stderr }) => status === 1 && stderr.includes(`no run: ${id}`) && (id === 'missing-run' ? !stderr.includes('못 읽은 원장') : stderr.includes('못 읽은 원장 1')));
    ctx.recorder.event('graph.run.named.refused', { results });
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify(results) };
  },
}];

function runStatus(root: string, id: string): { status: number | null; stdout: string; stderr: string } {
  const cli = resolve('src/graph-runner/graph-cli.ts');
  const script = `import { Command } from 'commander'; import { registerGraphCommands } from ${JSON.stringify(cli)}; const p = new Command().exitOverride(); registerGraphCommands(p, {root:${JSON.stringify(root)}}); await p.parseAsync(['node','elanous','graph','runs','status',${JSON.stringify(id)}]);`;
  const result = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', timeout: 30000 });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}
