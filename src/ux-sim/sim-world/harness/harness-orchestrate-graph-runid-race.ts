import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { driveSiPipeline } from '../../../self-implement/stages/si-engine.js';
import type { SimWorldScenario } from '../types.js';

const engineFile = resolve(import.meta.dir, '../../../self-implement/stages/si-engine.ts');
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

type ChildResult = { id?: string; executed: boolean; error?: string; code: number | null };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HARNESS-ORCHESTRATE-GRAPH-RUNID-RACE',
  title: 'Concurrent self-implement children use unique ledgers and preserve failure diagnostics',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'race');
    mkdirSync(root, { recursive: true });
    const script = join(root, 'child.ts');
    writeFileSync(script, `import { existsSync, writeFileSync } from 'node:fs';
import { driveSiPipeline } from ${JSON.stringify(engineFile)};
const [root, index] = process.argv.slice(2);
writeFileSync(root + '/ready-' + index, 'ready');
while (!existsSync(root + '/go')) await new Promise(r => setTimeout(r, 5));
let id; let executed = false;
try {
  await driveSiPipeline({ runId: 'run-p', graphStateRoot: root, onGraphRunId: x => { id = x; },
    hasMainSync: () => false, reworkStep: async () => 'implement',
    implementStep: async () => { executed = true; return 'aborted'; },
    gateStep: async () => 'review', reviewStep: async () => 'land',
    enterLandPhase: () => { throw new Error('unexpected landing'); },
    getIterationResult: () => ({ ok: false, stage: 'aborted', node: 'implement', detail: 'fake child stopped', branch: 'sim' }) });
  console.log(JSON.stringify({ id, executed }));
} catch (e) { console.log(JSON.stringify({ id, executed, error: String(e) })); process.exitCode = 1; }
`);
    const children = Array.from({ length: 8 }, (_, i) => {
      const child = spawn(process.execPath, [script, root, String(i)], { stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = ''; let stderr = '';
      child.stdout.on('data', (data: Buffer) => { stdout += data.toString(); });
      child.stderr.on('data', (data: Buffer) => { stderr += data.toString(); });
      const done = new Promise<ChildResult>((resolveDone, reject) => {
        child.once('error', reject);
        child.once('close', (code) => {
          try { resolveDone({ ...JSON.parse(stdout.trim().split('\n').at(-1) ?? ''), code }); }
          catch { resolveDone({ executed: false, error: stderr || stdout || 'child produced no result', code }); }
        });
      });
      return { child, done };
    });
    let results: ChildResult[];
    try {
      const deadline = Date.now() + 60000;
      while (!Array.from({ length: 8 }, (_, i) => existsSync(join(root, `ready-${i}`))).every(Boolean)) {
        if (Date.now() > deadline) throw new Error('children did not reach the start barrier');
        await delay(10);
      }
      writeFileSync(join(root, 'go'), 'go');
      results = await Promise.all(children.map((c) => c.done));
    } finally {
      for (const { child } of children) if (child.exitCode === null && child.signalCode === null) child.kill();
      await Promise.allSettled(children.map((c) => c.done));
    }
    const ledgerDir = join(root, 'graph-runs', 'si-pipeline');
    for (const [index, result] of results.entries()) ctx.recorder.event('race.child', { index, ...result });
    const acquired = results.filter((r) => r.code === 0 && r.id && existsSync(join(ledgerDir, `${r.id}.json`)));
    const ids = new Set(acquired.map((r) => r.id));
    // Verify the exclusive claim operation as well as the observed parallel outcome.
    const exclusive = /openSync\s*\(\s*join\(claims,\s*`\$\{id\}\.claim`\),\s*['"]wx['"]\s*\)/.test(readFileSync(engineFile, 'utf8'));
    ctx.recorder.step('eight exclusive ledgers and implement executions');
    ctx.recorder.event('race.ledgers', { acquired: acquired.length, unique: ids.size, executed: acquired.filter((r) => r.executed).length, exclusive });

    const diagnosticRoot = join(ctx.universeRoot, 'diagnostic');
    const result = await driveSiPipeline({ runId: 'diag', graphStateRoot: diagnosticRoot,
      hasMainSync: () => false, reworkStep: async () => 'implement',
      implementStep: async () => 'aborted', gateStep: async () => 'review', reviewStep: async () => 'land',
      enterLandPhase: () => { throw new Error('unexpected landing'); },
      getIterationResult: () => ({ ok: false, stage: 'aborted', node: 'implement', detail: 'simulated implement failure: run-id-race', branch: 'sim' }) as never,
    });
    const ledger = JSON.parse(readFileSync(join(diagnosticRoot, 'graph-runs', 'si-pipeline', `${result.graphRunId}.json`), 'utf8')) as { nodes: { nodeId: string; error?: string }[] };
    const diagnostic = Object.fromEntries(ledger.nodes.map((node) => [node.nodeId, node.error])).implement ?? '';
    ctx.recorder.step('implement failure diagnostic');
    ctx.recorder.event('race.diagnostic', { diagnostic });
    if (acquired.length !== 8 || ids.size !== 8 || acquired.filter((r) => r.executed).length !== 8 || !exclusive)
      return { ok: false, reason: 'eight children must acquire distinct exclusive ledgers and execute implement', diff: `expected 8 acquired, 8 unique, 8 executed and exclusive claims; got ${acquired.length}, ${ids.size}, ${acquired.filter((r) => r.executed).length}, ${exclusive}` };
    if (!diagnostic.includes('simulated implement failure: run-id-race'))
      return { ok: false, reason: 'implement node must retain the failure cause', diff: `implement node diagnostic: ${JSON.stringify(diagnostic)}` };
    return { ok: true };
  },
}];
