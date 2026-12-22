import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { checkpointPolicy, readChildCheckpoint } from '../../../worker/child-harness-checkpoint.js';

// L2 real graph entry + real SIGKILL, no model/network. Mutation: bypass runCheckpointedChildGraph
// in the live wrapper (call runGraph directly) => no durable checkpoint; all scenes fail.
async function world(edge: 'kill' | 'corrupt' | 'budget' | 'identity') {
  const root = mkdtempSync(join(tmpdir(), 'child-checkpoint-'));
  const script = join(root, 'child.ts'), graph = join(root, 'graph.yaml'), file = join(root, 'checkpoint.json');
  const trace = join(root, 'trace'), ready = join(root, 'ready'), done = join(root, 'result');
  const module = resolve(import.meta.dir, '../../../worker/child-harness-checkpoint.ts');
  const policy = { ...checkpointPolicy(), everyMs: 100 }; // Synthetic clock cadence; retry/summary limits use shipped policy.
  const git = (args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
  git(['init', '-q']); writeFileSync(join(root, 'work.txt'), 'before');
  git(['add', 'work.txt']); git(['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', 'commit', '-qm', 'base']);
  writeFileSync(join(root, 'recipes.yaml'), '{}\n');
  const nodeVisits = 1; // One visit in this synthetic graph makes prefix re-execution observable.
  writeFileSync(graph, `graph_id: checkpoint-proof
version: 1
entry_node: n1
terminal_nodes: [done]
nodes:
${[1, 2, 3, 4, 5].map(i => `  - { node_id: n${i}, kind: agent, recipe: 'handler:step', max_visits: ${nodeVisits} }`).join('\n')}
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
edges:
${[1, 2, 3, 4, 5].map(i => `  - { from: n${i}, to: ${i === 5 ? 'done' : `n${i + 1}`} }`).join('\n')}
`);
  writeFileSync(script, `import { runCheckpointedChildGraph } from ${JSON.stringify(module)};
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
const first = !existsSync(${JSON.stringify(ready)});
const state = await runCheckpointedChildGraph(${JSON.stringify(graph)}, { quiet: true, routeGraphEvents: false,
 deps: { root: ${JSON.stringify(join(root, 'state'))}, inProcessHandlers: { step: async ({ nodeId }) => {
  appendFileSync(${JSON.stringify(trace)}, nodeId + '\\n');
  if (nodeId === 'n2') writeFileSync(${JSON.stringify(join(root, 'work.txt'))}, 'completed node two');
  if (nodeId === 'n3' && first) { writeFileSync(${JSON.stringify(ready)}, 'ready'); await new Promise(() => { setInterval(() => {}, 1000); }); }
  return { ok: true, outcome: 'done', result: { summary: 'completed ' + nodeId } };
 } } } }, { file: ${JSON.stringify(file)}, workspace: ${JSON.stringify(root)}, policy: ${JSON.stringify(policy)} });
writeFileSync(${JSON.stringify(done)}, JSON.stringify(state));
`);
  let child: Bun.Subprocess<'ignore', 'ignore', 'pipe'> | undefined;
  try {
    child = Bun.spawn([process.execPath, script], { stdin: 'ignore', stdout: 'ignore', stderr: 'pipe', env: { ...process.env, TMPDIR: root } });
    const deadline = Date.now() + 20_000;
    while (!existsSync(ready) && child.exitCode === null && Date.now() < deadline) await Bun.sleep(20);
    if (!existsSync(ready) && child.exitCode !== null) throw new Error(await new Response(child.stderr).text());
    expect(existsSync(ready)).toBe(true);
    // Periodic snapshot, not only node-entry persistence.
    const at = readChildCheckpoint(file).at;
    while (readChildCheckpoint(file).at === at && Date.now() < deadline) await Bun.sleep(20);
    expect(readChildCheckpoint(file).at).toBeGreaterThan(at);
    child.kill('SIGKILL'); await child.exited;
    const checkpoint = readChildCheckpoint(file);
    expect(checkpoint.node).toBe('n3');
    expect(checkpoint.workspacePatch).toContain('+completed node two');
    expect(checkpoint.conversationSummary).toContain('completed n2');
    if (edge === 'corrupt') writeFileSync(file, '{');
    if (edge === 'budget') writeFileSync(file, JSON.stringify({ ...checkpoint, resumeCount: policy.maxResumes }));
    if (edge === 'identity') writeFileSync(file, JSON.stringify({ ...checkpoint, workspace: join(root, 'other') }));
    child = Bun.spawn([process.execPath, script], { stdin: 'ignore', stdout: 'ignore', stderr: 'pipe', env: { ...process.env, TMPDIR: root } });
    const err = new Response(child.stderr).text();
    const rc = await child.exited;
    const steps = readFileSync(trace, 'utf8').trim().split('\n');
    if (edge === 'kill') {
      expect(await err).toBe(''); expect(rc).toBe(0);
      expect(steps).toEqual(['n1', 'n2', 'n3', 'n3', 'n4', 'n5']);
      const receipt = JSON.parse(readFileSync(done, 'utf8'));
      expect(receipt.status).toBe('done'); expect(receipt.childCheckpoint.resumeCount).toBe(1);
      expect(receipt.childCheckpoint.lostMinutes).toBeGreaterThanOrEqual(0);
      expect(readFileSync(join(root, 'work.txt'), 'utf8')).toBe('completed node two');
    } else {
      expect(rc).not.toBe(0); expect(steps).toEqual(['n1', 'n2', 'n3']);
      expect(await err).toContain(edge === 'budget' ? 'resume budget exhausted' : edge === 'identity' ? 'identity changed' : 'JSON');
    }
  } finally {
    if (child?.exitCode === null) { child.kill('SIGKILL'); await child.exited; }
    rmSync(root, { recursive: true, force: true });
  }
}
for (const edge of ['kill', 'corrupt', 'budget', 'identity'] as const)
  test(`GOAL-CHILD-HARNESS-CHECKPOINT-RESUME-PROOF/${edge}`, () => world(edge), 30_000);
