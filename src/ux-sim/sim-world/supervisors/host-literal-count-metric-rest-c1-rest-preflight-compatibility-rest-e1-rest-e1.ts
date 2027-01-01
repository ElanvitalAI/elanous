import { hostLiteralTestRegistry } from './host-literal-test-registry.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runHostLiteralMetricsGate, scanHostPathSource } from '../../../../scripts/ci-host-path-literal-gate.js';
import { releasePreflight } from '../../../../scripts/release-loop/preflight.js';
import { setElanousConfigDir, resetElanousConfigDir } from '../../../elanous-config-dir.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOST-LITERAL-COUNT-METRIC-REST-C1-REST-PREFLIGHT-COMPATIBILITY-REST-E1-REST-E1',
  title: 'Preserve host literal gate and release preflight compatibility',
  async run(ctx) {
    const ledgerPath = hostLiteralTestRegistry(join(ctx.universeRoot, "registry-" + "host-literal-count-metric-rest-c1-rest-preflight-compatibility-rest-e1-rest-e1"));
    const home = ['', 'home', 'example', 'work'].join('/');
    const commentHits = scanHostPathSource(`const a = '${home}'; // ${home}\n/* ${home}\n${home}\n*/ const b = '${home}';`, 'src/example.ts');
    if (commentHits.length !== 2 || commentHits[0]?.lineNumber !== 1 || commentHits[1]?.lineNumber !== 4) return simWorldFailure(`E1: expected two code-only host paths on lines 1 and 4, got ${JSON.stringify(commentHits)}`);
    const root = join(ctx.universeRoot, 'compatibility');
    mkdirSync(join(root, 'src'), { recursive: true });
    mkdirSync(join(root, 'scripts'), { recursive: true });
    writeFileSync(join(root, 'scripts/host-name-literal-baseline.json'), '{"metric":"v10-f74eb86596af","count":1,"owner":"GUARDIAN"}');
    writeFileSync(join(root, 'src/a.ts'), "const host = 'gcp921'; // gcp922\n");
    const output: string[] = [];
    const gate = (args: string[] = []) => { output.length = 0; return runHostLiteralMetricsGate({ cwd: root, ledgerPath, args, log: m => output.push(m), error: m => output.push(m) }); };
    if (gate() !== 0 || !output.includes('registered-host-name-literal-count: 1')) return simWorldFailure(`C1: expected count 1 and pass: ${output.join('; ')}`);
    writeFileSync(join(root, 'src/a.ts'), "const host = 'gcp921'; const other = 'gcp922';\n");
    if (gate() !== 1 || !output.includes('host-name-literal-increase: owner=GUARDIAN baseline=1 current=2 increase=1')) return simWorldFailure(`E1: expected growth refusal: ${output.join('; ')}`);
    if (gate(['--changed-files', 'src/a.ts']) !== 0 || output.length !== 0) return simWorldFailure(`U1: changed-files compatibility lost: ${output.join('; ')}`);
    writeFileSync(join(root, 'src/a.ts'), "const home = '/home/simuser/work';\n");
    if (gate(['--changed-files', 'src/a.ts']) !== 1 || !output.some(line => line.includes('src/a.ts:1'))) return simWorldFailure(`changed-files failed to report host path: ${output.join('; ')}`);
    writeFileSync(join(root, 'scripts/host-name-literal-baseline.json'), '{broken');
    if (gate() !== 1 || !output.includes('host-name-literal-metric: baseline missing or invalid')) return simWorldFailure(`invalid baseline did not fail: ${output.join('; ')}`);
    const config = join(root, 'instance');
    mkdirSync(config, { recursive: true });
    setElanousConfigDir(config);
    try {
      const preflight = await releasePreflight('0.2.18', {
        now: new Date('2026-10-06T20:00:00.000Z'),
        runInput: async () => ({ input: { previousVersion: '0.2.17', gatePodPool: 'pool-test' } }),
        schedule: () => null,
        graphRunsRoot: join(config, 'graph-runs'),
        freeze: () => null,
        releaseRunDeps: { freezeRoot: config },
        exportCheck: async () => ({ mainSha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', files: 123, leaks: 0, codeLiterals: 2 }),
      });
      if (preflight.exportCheck?.files !== 123 || preflight.exportCheck.codeLiterals !== 2 || !preflight.findings.some(f => f.check === 'export' && f.level === 'warn' && f.message.includes('2'))) return simWorldFailure('preflight did not preserve the export literal warning');
    } finally { resetElanousConfigDir(); }
    ctx.recorder.event('compatibility', { baseline: 1, growth: 2, changedFiles: 'pass', preflightLiterals: 2 });
    return { ok: true };
  },
}];
