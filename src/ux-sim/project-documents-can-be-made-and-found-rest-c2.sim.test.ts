import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { simWorldScenarios } from './sim-world/nexus/project-documents-can-be-made-and-found-rest-c2.js';
import { runSimWorlds } from './sim-world/kernel.js';

async function exerciseIsolated(root: string, mode: 'slow' | 'fail'): Promise<{ exitCode: number; output: string }> {
  const harness = new URL('../../apps/pwa/sim/project-documents-can-be-made-and-found-rest-c2-harness.tsx', import.meta.url).href;
  const script = `
    import { exerciseProjectDocs } from ${JSON.stringify(harness)};
    try {
      const result = await exerciseProjectDocs(process.argv[1], async (_where, init) => {
        if (init?.method !== 'POST') return;
        if (process.argv[2] === 'fail') throw new Error('injected write failure');
        // Simulate a filesystem response slower than the old fixed settle time. source: #65518
        await new Promise(resolve => setTimeout(resolve, 1500));
      });
      console.log(JSON.stringify(result));
    } catch (error) { console.error(error); process.exitCode = 1; }
  `;
  const child = Bun.spawn([process.execPath, '-e', script, root, mode], { stdout: 'pipe', stderr: 'pipe' });
  const [output, error, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { exitCode, output: exitCode === 0 ? output : error };
}

const id = 'PROJECT-DOCUMENTS-CAN-BE-MADE-AND-FOUND-REST-C2';

test('harness relative imports stay inside this checkout and resolve', () => {
  const root = new URL('../../', import.meta.url);
  const harness = new URL('apps/pwa/sim/project-documents-can-be-made-and-found-rest-c2-harness.tsx', root);
  const imports = new Bun.Transpiler({ loader: 'tsx' }).scanImports(readFileSync(harness, 'utf8'));
  for (const entry of imports.filter((item) => item.path.startsWith('.'))) {
    const target = new URL(entry.path, harness);
    expect(target.pathname.startsWith(root.pathname)).toBe(true);
    expect(['', '.ts', '.tsx'].some((ext) => existsSync(fileURLToPath(target) + ext))).toBe(true);
  }
});

test('project documents proof loads its moved harness and passes the real nexus scene', async () => {
  expect(simWorldScenarios.map((scene) => scene.id)).toEqual([id]);
  const root = mkdtempSync(join(tmpdir(), 'project-documents-proof-'));
  try {
    const result = await runSimWorlds({ stateRoot: root, runId: 'project-documents-proof', worldId: 'nexus', only: id, seed: 1, engine: 'legacy', isolate: 'sandbox', expectBaseFile: null });
    expect(result.ok).toBe(true);
    expect(result.scenarios.map((row) => [row.scenario, row.actual, row.verdict])).toEqual([
      [id, 'pass', 'pass'],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000); // source: #65518

test('project documents proof waits for a slow document creation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'project-documents-slow-'));
  try {
    const result = await exerciseIsolated(root, 'slow');
    expect(result.exitCode).toBe(0);
    const actual = JSON.parse(result.output);
    expect(actual.created).toBe('docs/scene-new.md');
    expect(actual.listed).toBe(true);
    expect(actual.found).toBe('docs/notes.puml');
    expect(actual.table).toBe('| Name | 값  |\n| ---- | --- |\n| long | x   |');
    expect(actual.receiver?.split('|')).toContain('pdf');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000); // source: #65518

test('a rejected document creation is not reported as created', async () => {
  const root = mkdtempSync(join(tmpdir(), 'project-documents-failed-'));
  try {
    const result = await exerciseIsolated(root, 'fail');
    expect(result.exitCode).not.toBe(0);
    expect(result.output).toContain('injected write failure');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000); // source: #65518
