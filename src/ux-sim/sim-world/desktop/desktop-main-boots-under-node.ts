import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

// CUSTOMER-A-REHEARSAL-1208 · P0 — the desktop app's main process runs on Electron's Node, not Bun. mbpo (12-08 12:58 · signed
// 0.4.8-dev.0 from main 1ef7e7de): «A JavaScript error occurred in the main process» at launch, no window — main.js:64669
// `join(import.meta.dir, …)` in src/kit/compute-grant/policy.ts (Bun-only `import.meta.dir` is undefined on Node), pulled into
// the desktop bundle by COMPUTE-GRANT-DESKTOP-REDEEM. The scene loads the shared modules the desktop main imports from src/ the
// way Electron does — a plain Node process (type stripping) — and fails on any module-load throw.
const ROOT = resolve(new URL('../../../../', import.meta.url).pathname);
const MODULES = ['src/kit/compute-grant/policy.ts'];

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'DESKTOP-MAIN-BOOTS-UNDER-NODE', title: 'Shared modules the desktop main imports load on plain Node (Electron), not only on Bun',
    async run(ctx) {
      const results: Record<string, string> = {};
      for (const rel of MODULES) {
        const script = `await import(${JSON.stringify(resolve(ROOT, rel))}); console.log('LOADED');`;
        const p = Bun.spawn(['node', '--experimental-strip-types', '--no-warnings', '--input-type=module', '-e', script], { cwd: ROOT, stdout: 'pipe', stderr: 'pipe' });
        const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
        await p.exited;
        results[rel] = out.includes('LOADED') ? 'ok' : (err.split('\n').find(l => /Error/.test(l)) ?? err.slice(0, 200)).trim();
      }
      const ok = Object.values(results).every(v => v === 'ok');
      ctx.recorder.event('desktop.main-boots-under-node.check', { ok, results });
      return ok ? { ok: true } : { ok: false, diff: JSON.stringify(results) };
    } },
];
