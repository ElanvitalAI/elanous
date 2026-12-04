import { test, expect } from 'bun:test';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { runGraph } from './runner';

test('crash in third node resumes without revisiting prior nodes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'graph-crash-resume-'));
  const graph = join(root, 'graph.yaml');
  writeFileSync(join(root, 'recipes.yaml'), ['one', 'two', 'three', 'four'].map(n => `${n}:\n  command: ${n}\n`).join(''));
  // Fixture node visit limit: each graph node runs at most once per attempt.
  const visitLimit = 1;
  writeFileSync(graph, `graph_id: crash-resume\nversion: 1\nentry_node: one\nterminal_nodes: [done, failed]\nnodes:\n${['one','two','three','four'].map(n => `  - { node_id: ${n}, kind: agent, recipe: 'cmd:${n}', max_visits: ${visitLimit} }`).join('\n')}\n  - { node_id: done, kind: gate, max_visits: ${visitLimit} }\n  - { node_id: failed, kind: gate, max_visits: ${visitLimit} }\nedges:\n${[['one','two'],['two','three'],['three','four'],['four','done']].map(([a,b]) => `  - from: ${a}\n    on: outcome\n    map: { ok: ${b}, fail: failed }`).join('\n')}\n`);
  const helper = join(root, 'child.ts');
  writeFileSync(helper, `import { runGraph } from ${JSON.stringify(join(import.meta.dir, 'runner.ts'))};\nimport { appendFileSync } from 'node:fs';\nawait runGraph(${JSON.stringify(graph)}, {runId:'crash', deps:{root:${JSON.stringify(root)}, runBash: async command => { appendFileSync(${JSON.stringify(join(root, 'counts'))}, command+'\\n'); if (command==='three') process.kill(process.pid, 'SIGKILL'); return {stdout:'original-output-'+command,stderr:'',exitCode:0}; }}});`);
  const child = spawnSync(process.execPath, [helper], { encoding: 'utf8', timeout: 30000 });
  expect(child.status).toBeNull();
  expect(child.signal).toBe('SIGKILL');
  const statePath = join(root, 'graph-runs', 'crash-resume', 'crash.json');
  const original = readFileSync(statePath, 'utf8');
  const saved = JSON.parse(original);
  expect(saved.nodes.map((node: { output: string }) => node.output)).toEqual(['original-output-one', 'original-output-two']);
  const ledgerPath = join(root, 'graph-runs', 'crash-resume', 'crash.events.jsonl');
  const ledgerBefore = readFileSync(ledgerPath, 'utf8');
  for (const damaged of ['{broken', JSON.stringify({ ...JSON.parse(original), runId: 'wrong' })]) {
    writeFileSync(statePath, damaged);
    await expect(runGraph(graph, { resumeRunId: 'crash', deps: { root, runBash: async () => { throw new Error('must not execute'); } } })).rejects.toThrow();
    expect(readFileSync(statePath, 'utf8')).toBe(damaged);
  }
  writeFileSync(statePath, original);
  const resumed = await runGraph(graph, { resumeRunId: 'crash', deps: { root, runBash: async command => { writeFileSync(join(root, 'counts'), command+'\n', { flag:'a' }); return { stdout:'', stderr:'', exitCode:0 }; } } });
  expect(resumed.status).toBe('done');
  expect(readFileSync(join(root, 'counts'), 'utf8').trim().split('\n')).toEqual(['one','two','three','three','four']);
  const persisted = JSON.parse(readFileSync(statePath, 'utf8'));
  expect(persisted.nodes.slice(0, 2)).toEqual(saved.nodes);
  const ledgerAfter = readFileSync(ledgerPath, 'utf8');
  expect(ledgerAfter.startsWith(ledgerBefore)).toBe(true);
  const events = ledgerAfter.trim().split('\n').map(line => JSON.parse(line));
  expect(new Set(events.map(event => event.eventId)).size).toBe(events.length);
  expect(events.every((event, i) => i === 0 || event.sequence > events[i - 1].sequence)).toBe(true);
});
