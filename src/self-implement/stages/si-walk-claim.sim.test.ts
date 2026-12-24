// HARNESS-ORCHESTRATE-GRAPH-RUNID-RACE sim (12-04 01:30 aws1 · `eln harness orchestrate <12 goals> --concurrency 8 --open-pr`):
// eight self-implement PROCESSES inherit ONE parent run id and each reserves its si-pipeline ledger id at the same moment.
// Before: «exists?» then «create» — two processes picked the same id → «run id already exists» → SELF_IMPL_FAILED (28/31 walks).
// Expect: 8 real processes released together through one barrier get 8 DIFFERENT ids, exactly the literal set below.
// Also: a failure stage returned by a step carries its cause into the node result (no «failed without a diagnostic»).
// Expectations are literals.
import { afterEach, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { driveSiPipeline, freeGraphRunId } from './si-engine.js';

const dirs: string[] = [];
const tmp = (p: string): string => { const d = mkdtempSync(join(tmpdir(), p)); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const ENGINE = resolve(import.meta.dir, 'si-engine.ts');

test('8 processes · one parent run id · released together → 8 distinct ledger ids (si-run-p, -2 … -8)', async () => {
  const root = tmp('si-claim-');
  const go = join(root, 'go');
  const script = join(root, 'child.ts');
  writeFileSync(script, [
    `import { existsSync } from 'node:fs';`,
    `import { freeGraphRunId } from ${JSON.stringify(ENGINE)};`,
    `while (!existsSync(${JSON.stringify(go)})) await new Promise((r) => setTimeout(r, 2));`,
    `process.stdout.write(freeGraphRunId('si-run-p', ${JSON.stringify(root)}));`,
  ].join('\n'));
  const outs = Array.from({ length: 8 }, () => new Promise<string>((res, rej) => {
    const c = spawn(process.execPath, [script], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; let err = '';
    c.stdout.on('data', (d: Buffer) => { out += d.toString(); });
    c.stderr.on('data', (d: Buffer) => { err += d.toString(); });
    c.once('close', (code) => (code === 0 ? res(out.trim()) : rej(new Error(`child exit ${code}: ${err}`))));
  }));
  await new Promise((r) => setTimeout(r, 400)); // every child is waiting on the barrier
  writeFileSync(go, '1');
  const ids = (await Promise.all(outs)).sort();
  expect(ids).toEqual(['si-run-p', 'si-run-p-2', 'si-run-p-3', 'si-run-p-4', 'si-run-p-5', 'si-run-p-6', 'si-run-p-7', 'si-run-p-8']);
  const claims = readdirSync(join(root, 'graph-runs', 'si-pipeline', '.walk-claims')).sort();
  expect(claims.length).toBe(8);
  expect(readFileSync(join(root, 'graph-runs', 'si-pipeline', '.walk-claims', 'si-run-p.claim'), 'utf8')).toMatch(/^\d+\n$/);
}, 30_000);

test('an id with a ledger on disk or a claim is skipped · a claim is never reused', () => {
  const root = tmp('si-claim-');
  expect(freeGraphRunId('si-a', root)).toBe('si-a');
  expect(freeGraphRunId('si-a', root)).toBe('si-a-2');
  writeFileSync(join(root, 'graph-runs', 'si-pipeline', 'si-a-3.json'), '{}');
  expect(freeGraphRunId('si-a', root)).toBe('si-a-4');
  expect(existsSync(join(root, 'graph-runs', 'si-pipeline', '.walk-claims', 'si-a-3.claim'))).toBe(false);
});

test('a step that ends on a failure stage carries its cause into the node result (no «failed without a diagnostic»)', async () => {
  const root = tmp('si-diag-');
  const result = await driveSiPipeline({
    runId: 'diag-1', graphStateRoot: root,
    hasMainSync: () => false,
    reworkStep: async () => 'implement',
    implementStep: async () => 'aborted',
    gateStep: async () => 'review', reviewStep: async () => 'land',
    enterLandPhase: () => { throw new Error('not reached'); },
    getIterationResult: () => ({ ok: false, stage: 'aborted', node: 'implement', detail: 'child exited 1: provider auth refused', branch: 'b' }) as never,
  });
  expect(result.stage).toBe('aborted');
  const ledger = JSON.parse(readFileSync(join(root, 'graph-runs', 'si-pipeline', `${result.graphRunId}.json`), 'utf8')) as { nodes: { nodeId: string; error?: string }[] };
  const impl = ledger.nodes.find((n) => n.nodeId === 'implement');
  // #48342 preserves the cause and adds the implementation-abort classification.
  expect(impl?.error).toBe('implement-abort=other · aborted: child exited 1: provider auth refused');
});
