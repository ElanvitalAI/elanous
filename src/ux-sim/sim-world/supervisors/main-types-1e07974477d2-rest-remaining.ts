import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const fixtures = [
  'src/ux-sim/sim-world/desktop/win-git-bundle.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-git-worktree-scene.sim.test.ts',
  'src/ux-sim/sim-world/desktop/WIN-INSTALL-OFFLINE-DOCUMENTS.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-mission-native.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-native-banner-badges.sim.test.ts',
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-TYPES-1E07974477D2-REST-REMAINING',
  title: 'Desktop scenario contexts supply the required product reader',
  engines: ['legacy'],
  async run(ctx) {
    const config = join(ctx.universeRoot, 'focused-tsconfig.json');
    writeFileSync(config, JSON.stringify({
      extends: join(repo, 'tsconfig.json'),
      compilerOptions: { typeRoots: [join(repo, 'node_modules')] },
      include: fixtures.map(file => join(repo, file)),
    }));
    const child = Bun.spawn([process.execPath, join(repo, 'node_modules/typescript/bin/tsc'),
      '--noEmit', '--pretty', 'false', '--project', config], {
      cwd: repo, stdout: 'pipe', stderr: 'pipe',
      env: { ...process.env, NODE_OPTIONS: '--max-old-space-size=8192' },
    });
    const timer = setTimeout(() => child.kill(), 240_000);
    const [stdout, stderr, exit] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
    ]).finally(() => clearTimeout(timer));
    const output = stdout + stderr;
    const diagnostics = output.split('\n').filter(line => line.includes(': error TS'));
    const unexpected = diagnostics.filter(line =>
      !/^apps\/desktop\/src\/shell\/shell-dialog\.ts\(4,40\): error TS2307: Cannot find module 'electron'/.test(line)
      && !/^src\/llm\/acp-llm\/backends\.ts\(434,109\): error TS2345: Argument of type 'string \| import\("node:url"\)\.URL'/.test(line));
    if (unexpected.length) return simWorldFailure(`unexpected focused TypeScript diagnostic: ${unexpected.join('; ')}`);
    if (stderr.trim() || (exit !== 0 && (exit !== 2 || diagnostics.length === 0)))
      return simWorldFailure(`focused TypeScript failed: exit ${exit}; ${output.slice(0, 1000)}`);
    ctx.recorder.event('typecheck.readProduct', { fixtures: 5, unexpectedDiagnostics: 0, baselineDiagnostics: diagnostics.length });
    return { ok: true };
  },
}];
