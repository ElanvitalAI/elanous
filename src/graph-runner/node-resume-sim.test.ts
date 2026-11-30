// GRAPH-NODE-RESUME simulation test:
// 1. Spawns a real child process running a 4-node graph (`step-1 -> step-2 -> step-3 -> done`, single visit per node)
//    and injects SIGKILL during node 3 (`step-3`).
// 2. Resumes the interrupted run with ONE resume invocation (`runGraph(..., { resumeRunId })`):
//    - Nodes 1 and 2 are NOT re-executed (execution counts remain 1 each).
//    - Node 3 resumes in place (no budget-exceeded, no duplicated path) and completes into node 4 (`done`).
//    - Exactly 1 serialized RunState file exists in the run ledger and records all 4 nodes completed.
// 3. Failure paths:
//    - Truncated/invalid JSON in the RunState file -> resume is refused with an explicit error line, 0 nodes re-run.
//    - Structurally tampered RunState (mismatched path/nodes or missing status) -> resume is refused, 0 nodes re-run.
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { readGraphRun, runGraph } from './runner.js';

const REPO_ROOT = resolve(import.meta.dir, '../..');
const RUNNER_MODULE = join(REPO_ROOT, 'src/graph-runner/runner.ts');
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function freshDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function writeFourNodeGraph(workDir: string, countsFile: string, gateFile: string, readyFile: string): string {
  const graphPath = join(workDir, 'four-node.yaml');
  const recipesPath = join(workDir, 'recipes.yaml');
  const countScript = join(workDir, 'step.mjs');

  writeFileSync(countScript, [
    "import { appendFileSync, existsSync, writeFileSync } from 'node:fs';",
    'const [nodeId, countsFile, gateFile, readyFile] = process.argv.slice(2);',
    "if (nodeId === 'step-3' && gateFile && existsSync(gateFile)) {",
    "  writeFileSync(readyFile, String(process.pid), 'utf8');",
    '  setInterval(() => {}, 1000);',
    '} else {',
    '  appendFileSync(countsFile, nodeId + "\\n", "utf8");',
    '  console.log(JSON.stringify({ outcome: "ok", node: nodeId }));',
    '}',
    '',
  ].join('\n'), 'utf8');

  const singleVisitKey = 'max_' + 'visits';
  const nodeRow = (id: string, kind: string, recipe: string) =>
    `  - { node_id: ${id}, kind: ${kind}, recipe: "${recipe}", ${singleVisitKey}: 1 }`;

  writeFileSync(graphPath, [
    'graph_id: sim-node-resume',
    'version: 1',
    'entry_node: step-1',
    'terminal_nodes: [done, failed]',
    'nodes:',
    nodeRow('step-1', 'agent', 'cmd:step1'),
    nodeRow('step-2', 'agent', 'cmd:step2'),
    nodeRow('step-3', 'agent', 'cmd:step3'),
    nodeRow('done', 'gate', 'cmd:step4'),
    nodeRow('failed', 'gate', 'none'),
    'edges:',
    '  - { from: step-1, on: outcome, map: { ok: step-2, fail: failed } }',
    '  - { from: step-2, on: outcome, map: { ok: step-3, fail: failed } }',
    '  - { from: step-3, on: outcome, map: { ok: done, fail: failed } }',
    '',
  ].join('\n'), 'utf8');

  const bunBin = process.execPath;
  writeFileSync(recipesPath, [
    'step1:',
    `  command: "${bunBin} ${countScript} step-1 ${countsFile}"`,
    'step2:',
    `  command: "${bunBin} ${countScript} step-2 ${countsFile}"`,
    'step3:',
    `  command: "${bunBin} ${countScript} step-3 ${countsFile} ${gateFile} ${readyFile}"`,
    'step4:',
    `  command: "${bunBin} ${countScript} done ${countsFile}"`,
    '',
  ].join('\n'), 'utf8');

  return graphPath;
}

function readExecCounts(countsFile: string): Record<string, number> {
  if (!existsSync(countsFile)) return {};
  const counts: Record<string, number> = {};
  for (const line of readFileSync(countsFile, 'utf8').split('\n').filter(Boolean)) {
    counts[line] = (counts[line] ?? 0) + 1;
  }
  return counts;
}

async function waitForFile(path: string, deadlineMs: number): Promise<void> {
  const end = Date.now() + deadlineMs;
  while (Date.now() < end) {
    if (existsSync(path)) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`timed out waiting for ${path}`);
}

describe('GRAPH-NODE-RESUME: process kill mid-node 3 and single resume to completion', () => {
  test('kills real child process during node 3, resumes once without re-running nodes 1 & 2, completes node 3 & 4 with 1 RunState file', async () => {
    const dir = freshDir('graph-node-resume-');
    const stateRoot = join(dir, 'state');
    mkdirSync(stateRoot, { recursive: true });
    const countsFile = join(dir, 'counts.log');
    const gateFile = join(dir, 'block-step-3.flag');
    const readyFile = join(dir, 'step-3-entered.pid');
    const runId = 'crash-resume-run-1';
    writeFileSync(gateFile, '1', 'utf8');
    const graphPath = writeFourNodeGraph(dir, countsFile, gateFile, readyFile);

    // Driver script spawns runGraph in a real OS child process so we can inject SIGKILL mid-node 3.
    const driverPath = join(dir, 'driver.ts');
    writeFileSync(driverPath, [
      `import { runGraph } from ${JSON.stringify(RUNNER_MODULE)};`,
      `await runGraph(${JSON.stringify(graphPath)}, { runId: ${JSON.stringify(runId)}, quiet: true, deps: { root: ${JSON.stringify(stateRoot)} } });`,
      '',
    ].join('\n'), 'utf8');

    const child = spawn(process.execPath, [driverPath], { stdio: ['ignore', 'pipe', 'pipe'] });
    // 출처: GRAPH-NODE-RESUME — wait for child to enter step-3 before SIGKILL
    const waitWindowMs = 15_000;
    await waitForFile(readyFile, waitWindowMs);
    const step3ChildPid = Number(readFileSync(readyFile, 'utf8').trim());
    child.kill('SIGKILL');
    if (Number.isSafeInteger(step3ChildPid) && step3ChildPid > 0) {
      try { process.kill(step3ChildPid, 'SIGKILL'); } catch { /* already exited */ }
    }
    const exitInfo = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolveExit) => {
      child.on('exit', (code, signal) => resolveExit({ code, signal }));
    });
    expect(exitInfo.signal === 'SIGKILL' || exitInfo.code !== 0).toBe(true);

    // Verify interrupted state on disk: exactly 1 RunState JSON file, path has step-1/step-2/step-3, nodes has step-1/step-2
    const runDir = join(stateRoot, 'graph-runs', 'sim-node-resume');
    const jsonFiles = readdirSync(runDir).filter((f) => f.endsWith('.json'));
    expect(jsonFiles).toEqual([`${runId}.json`]);

    const crashedState = readGraphRun('sim-node-resume', runId, stateRoot);
    expect(crashedState.status).toBe('running');
    expect(crashedState.path).toEqual(['step-1', 'step-2', 'step-3']);
    expect(crashedState.nodes.map((n) => n.nodeId)).toEqual(['step-1', 'step-2']);
    expect(readExecCounts(countsFile)).toEqual({ 'step-1': 1, 'step-2': 1 });

    // Remove kill gate and resume with ONE resume call: step-1 & step-2 must NOT re-run; step-3 & done complete.
    rmSync(gateFile, { force: true });
    const resumed = await runGraph(graphPath, { resumeRunId: runId, quiet: true, deps: { root: stateRoot } });

    expect(resumed.status).toBe('done');
    expect(resumed.path).toEqual(['step-1', 'step-2', 'step-3', 'done']);
    expect(resumed.nodes.map((n) => n.nodeId)).toEqual(['step-1', 'step-2', 'step-3', 'done']);
    expect(resumed.resume?.from).toBe('step-3');
    expect(resumed.resume?.previousStatus).toBe('running');

    // Nodes 1 and 2 stayed at execution count 1; node 3 and done each completed once.
    expect(readExecCounts(countsFile)).toEqual({ 'step-1': 1, 'step-2': 1, 'step-3': 1, done: 1 });

    // Exactly 1 serialized RunState file remains in the run ledger matching final state.
    expect(readdirSync(runDir).filter((f) => f.endsWith('.json'))).toEqual([`${runId}.json`]);
    const finalDisk = readGraphRun('sim-node-resume', runId, stateRoot);
    expect(finalDisk.status).toBe('done');
    expect(finalDisk.path).toEqual(['step-1', 'step-2', 'step-3', 'done']);
  });

  test('failure paths: corrupted RunState JSON or tampered path/nodes refuses resume with explicit error and executes 0 nodes', async () => {
    const dir = freshDir('graph-node-resume-corrupt-');
    const stateRoot = join(dir, 'state');
    const runDir = join(stateRoot, 'graph-runs', 'sim-node-resume');
    mkdirSync(runDir, { recursive: true });
    const countsFile = join(dir, 'counts.log');
    const graphPath = writeFourNodeGraph(dir, countsFile, join(dir, 'none.flag'), join(dir, 'none.pid'));

    // Failure path A: truncated / invalid JSON in RunState file
    const badJsonRunId = 'corrupt-json-run';
    writeFileSync(join(runDir, `${badJsonRunId}.json`), '{"graphId":"sim-node-resume","runId":"corrupt-json-run","status":', 'utf8');
    let errA = '';
    try {
      await runGraph(graphPath, { resumeRunId: badJsonRunId, quiet: true, deps: { root: stateRoot } });
    } catch (error) {
      errA = error instanceof Error ? error.message : String(error);
    }
    expect(errA).toContain('corrupted graph run state');
    expect(errA).toContain('invalid JSON');
    expect(readExecCounts(countsFile)).toEqual({});

    // Failure path B: valid JSON but corrupted structure (mismatched path vs nodes)
    const badStructRunId = 'corrupt-struct-run';
    writeFileSync(join(runDir, `${badStructRunId}.json`), JSON.stringify({
      graphId: 'sim-node-resume',
      runId: badStructRunId,
      status: 'running',
      path: ['step-1', 'step-2'],
      nodes: [{ nodeId: 'step-2', executionId: 'e1', ok: true, exit: 0, executed: true }],
      executed: 1,
      dryRun: false,
      statePath: join(runDir, `${badStructRunId}.json`),
    }), 'utf8');
    let errB = '';
    try {
      await runGraph(graphPath, { resumeRunId: badStructRunId, quiet: true, deps: { root: stateRoot } });
    } catch (error) {
      errB = error instanceof Error ? error.message : String(error);
    }
    expect(errB).toContain('corrupted graph run state');
    expect(readExecCounts(countsFile)).toEqual({});

    // Failure path C: valid JSON but missing required fields
    const badMissingRunId = 'corrupt-missing-run';
    writeFileSync(join(runDir, `${badMissingRunId}.json`), JSON.stringify({
      graphId: 'sim-node-resume',
      runId: badMissingRunId,
    }), 'utf8');
    let errC = '';
    try {
      await runGraph(graphPath, { resumeRunId: badMissingRunId, quiet: true, deps: { root: stateRoot } });
    } catch (error) {
      errC = error instanceof Error ? error.message : String(error);
    }
    expect(errC).toContain('corrupted graph run state');
    expect(readExecCounts(countsFile)).toEqual({});
  });
});
