import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runReleaseLandGate } from '../../../../scripts/release-build.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-GATE-RUNS-RELEASE-BUILD-PROOF',
  title: 'Release bundle and port checks refuse broken landings',
  async run(ctx) {
    const root = join(ctx.universeRoot, `bundle-${ctx.seed}-${ctx.engine}`);
    mkdirSync(root, { recursive: true });
    const entry = join(root, 'entry.ts');
    const module = join(root, 'module.ts');
    writeFileSync(entry, "require('./module');\n");
    const build = () => Bun.spawnSync([process.execPath, 'build', entry, '--target', 'bun', '--outdir', join(root, 'out')], { stdout: 'pipe', stderr: 'pipe' });
    const run = (portStatus: number) => {
      let diagnostic = '';
      try {
        runReleaseLandGate((args) => {
          if (args[0] === 'build') {
            const result = build();
            diagnostic += result.stderr.toString();
            return { status: result.exitCode };
          }
          return { status: portStatus };
        });
        return { pass: true, diagnostic };
      } catch { return { pass: false, diagnostic }; }
    };
    writeFileSync(module, 'if (import.meta.main) { await Promise.resolve(); }\n');
    const broken = run(0);
    writeFileSync(module, 'if (import.meta.main) { void (async () => { await Promise.resolve(); })(); }\n');
    const repaired = run(0);
    const port = run(1);
    const unavailable = (() => { try { runReleaseLandGate(() => ({ status: null })); return false; } catch { return true; } })();
    const ok = !broken.pass && /top-level await/i.test(broken.diagnostic) && repaired.pass && !port.pass && unavailable;
    ctx.recorder.event('land.release-gates', { broken: broken.pass, diagnostic: broken.diagnostic, repaired: repaired.pass, port: port.pass, unavailable });
    return ok ? { ok: true } : { ok: false, diff: 'bundle, port, or unmeasured gate did not hold' };
  },
}];
