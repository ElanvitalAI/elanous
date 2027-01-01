import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Workers share port leases just as services on the same host share a runtime root.
let runtimeRoot: string | undefined;
function sharedRuntimeRoot(): string {
  if (!runtimeRoot) {
    runtimeRoot = realpathSync(mkdtempSync(join(tmpdir(), 'app-hooks-runtime-')));
    const cleanup = runtimeRoot;
    process.once('exit', () => rmSync(cleanup, { recursive: true, force: true }));
  }
  return runtimeRoot;
}
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-RUN-HOOKS',
  title: 'App service hooks carry values, output and exit safely',
  async run(ctx) {
    const worker = Bun.spawn([process.execPath, join(import.meta.dir, 'apps-run-hooks-worker.ts'), ctx.universeRoot, String(ctx.seed), sharedRuntimeRoot()], {
      stdout: 'pipe', stderr: 'pipe', env: { ...process.env },
    });
    const [stdout, stderr, code] = await Promise.all([new Response(worker.stdout).text(), new Response(worker.stderr).text(), worker.exited]);
    if (code !== 0) return { ok: false, diff: `Expected simulator worker exit 0; observed ${code}: ${stderr}` };
    try { return JSON.parse(stdout); }
    catch { return { ok: false, diff: `Expected simulator worker result JSON; observed ${stdout} ${stderr}` }; }
  },
}];
