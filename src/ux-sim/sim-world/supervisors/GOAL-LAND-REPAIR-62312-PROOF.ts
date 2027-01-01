import { mkdirSync, writeFileSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runHostLiteralMetricsGate } from '../../../../scripts/ci-host-path-literal-gate.js';
import { runHarnessPolicyGates } from '../../../self-implement/harness-policy-gates.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-62312-PROOF',
  title: 'Preflight compatibility preserves host literal counts',
  async run(ctx) {
    const ledger = join(ctx.universeRoot, 'host-registry.jsonl');
    const actor = (kind: string, host: string) => JSON.stringify({ event: 'world-actor', at: '2026-12-24T00:00:00Z', by: 'SIM', actor: { id: `${kind}:${host}`, kind, mode: 'owner', registered: true, host } });
    writeFileSync(ledger, `${actor('host', 'orchid-node')}\n${actor('vm', 'indigo-vm')}\n`);
    {
    const root = join(ctx.universeRoot, 'preflight-compatibility');
    const put = (name: string, text: string) => {
      const path = join(root, name);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    };
    put('src/example.ts', "const host = 'gcp921';\n");
    const invoke = (args: string[]) => {
      const output: string[] = [];
      const rc = runHostLiteralMetricsGate({ cwd: root, ledgerPath: ledger, args, log: s => output.push(s), error: s => output.push(s) });
      return { rc, output };
    };
    const preflight = invoke(['--changed-files', 'src/example.ts']);
    if (preflight.rc !== 0 || preflight.output.length !== 0) return simWorldFailure(`preflight without metric baseline should pass silently: ${JSON.stringify(preflight)}`);
    put('scripts/host-name-literal-baseline.json', '{"metric":"v10-f37885f57de4","count":1,"owner":"GUARDIAN"}');
    const full = invoke([]);
    if (full.rc !== 0 || !full.output.includes('registered-host-name-literal-count: 1')) return simWorldFailure(`full scan must report one registered host: ${JSON.stringify(full)}`);
    put('src/example.ts', "const host = 'gcp921'; const home = '/home/simuser/work';\n");
    const rejected = invoke(['--changed-files', 'src/example.ts']);
    if (rejected.rc !== 1 || !rejected.output.some(line => line.includes('src/example.ts:1'))) return simWorldFailure(`preflight must reject new home path: ${JSON.stringify(rejected)}`);
    put('src/example.ts', "const a = 'gcp921'; const b = 'gcp922';\n");
    const growth = invoke([]);
    if (growth.rc !== 1 || !growth.output.includes('host-name-literal-increase: owner=GUARDIAN baseline=1 current=2 increase=1')) return simWorldFailure(`full scan must reject metric growth: ${JSON.stringify(growth)}`);
    ctx.recorder.event('preflight-compatibility', { preflight: preflight.rc, full: full.rc, rejected: rejected.rc, growth: growth.rc });
    }
    {
    const root = join(ctx.universeRoot, 'compatibility');
    const put = (file: string, text: string) => {
      const path = join(root, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    };
    const baseline = 'scripts/host-name-literal-baseline.json';
    put('graphs/policies/host-registry.yaml', 'hosts: [gcp921, gcp922]\n');
    put('src/example.ts', "const host = 'gcp921'; // gcp923\n");
    put('scripts/example.sh', 'ssh gcp922\n');
    put(baseline, '{"metric":"v10-f37885f57de4","count":2,"owner":"GUARDIAN"}');
    const full = () => {
      const output: string[] = [];
      const rc = runHostLiteralMetricsGate({ cwd: root, ledgerPath: ledger, log: s => output.push(s), error: s => output.push(s) });
      return { rc, output };
    };
    const before = full();
    if (before.rc !== 0 || !before.output.includes('registered-host-name-literal-count: 2') || !before.output.includes('registered-host-name-literal-metric: v10-f37885f57de4')) {
      return simWorldFailure(`full metric before preflight: ${before.rc} ${before.output.join('; ')}`);
    }
    // Unrelated gates are outside this scenario; the actual preflight and host path gate remain real.
    const pass = () => 0;
    const gates = { 'isolation-gate': pass, 'mock-module-restore-gate': pass, 'model-hardcode-gate': pass, 'daemon-port-gate': pass, 'public-export-leak': pass, 'public-export-import': pass };
    unlinkSync(join(root, baseline));
    const preflight = await runHarnessPolicyGates({ cwd: root, changedFiles: ['src/example.ts'], gates });
    if (!preflight.passed || preflight.skipped || preflight.failures.length !== 0) return simWorldFailure(`preflight without metric baseline: ${JSON.stringify(preflight)}`);
    const changedOutput: string[] = [];
    const changedRc = runHostLiteralMetricsGate({ cwd: root, args: ['--changed-files', 'src/example.ts'], log: s => changedOutput.push(s), error: s => changedOutput.push(s) });
    if (changedRc !== 0 || changedOutput.length !== 0) return simWorldFailure(`metrics entry preflight: ${changedRc} ${changedOutput.join('; ')}`);
    put(baseline, '{"metric":"v10-f37885f57de4","count":2,"owner":"GUARDIAN"}');
    const after = full();
    if (after.rc !== 0 || !after.output.includes('registered-host-name-literal-count: 2') || !after.output.includes('registered-host-name-literal-metric: v10-f37885f57de4')) return simWorldFailure(`full metric after preflight: ${after.rc} ${after.output.join('; ')}`);
    put('src/example.ts', "const home = '/home/simuser/work';\n");
    const rejected = await runHarnessPolicyGates({ cwd: root, changedFiles: ['src/example.ts'], gates });
    if (rejected.passed || rejected.failures.length !== 1 || rejected.failures[0]?.gate !== 'host-path-literal-gate' || !rejected.failures[0].lines.some(s => s.includes('src/example.ts:1'))) return simWorldFailure(`preflight missed host path: ${JSON.stringify(rejected)}`);
    ctx.recorder.event('host-literal-compatibility', { before: 2, after: 2, preflight: 'pass', violation: 'rejected' });
    }
    return { ok: true };
  },
}];
