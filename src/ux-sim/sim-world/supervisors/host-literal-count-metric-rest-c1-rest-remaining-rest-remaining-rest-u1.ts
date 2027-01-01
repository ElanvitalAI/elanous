import { mkdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { runHostLiteralMetricsGate } from '../../../../scripts/ci-host-path-literal-gate.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as previousMetric } from './host-literal-count-metric-rest-c1.js';
import { simWorldScenarios as previousCommentHandling } from './host-literal-count-metric-rest-e1.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOST-LITERAL-COUNT-METRIC-REST-C1-REST-REMAINING-REST-REMAINING-REST-U1',
  title: 'Report incomplete hostname measurement explicitly',
  async run(ctx) {
    // Run every assertion in the previously delivered metric and comment-handling scenes.
    const priorMetric = await previousMetric[0]!.run(ctx);
    if (!priorMetric.ok) return simWorldFailure('previous hostname metric scene regressed');
    const priorComments = await previousCommentHandling[0]!.run(ctx);
    if (!priorComments.ok) return simWorldFailure('previous host literal comment scene regressed');
    const root = join(ctx.universeRoot, 'host-literal-u1');
    const put = (file: string, text: string) => {
      const path = join(root, file);
      mkdirSync(dirname(path), { recursive: true });
      // ps1-encoding: not-ps1 fixture helper writes only yaml, TypeScript, shell, JSON and Markdown files
      writeFileSync(path, text);
    };
    put('graphs/policies/host-registry.yaml', 'hosts: [gcp921]\n');
    put('graphs/policies/a.yaml', 'host: gcp921\n');
    put('src/a.ts', "const host = 'gcp922';\n");
    put('scripts/a.sh', 'ssh gcp923\n');
    put('scripts/host-name-literal-baseline.json', '{"metric":"v9-93298879a441","count":3,"owner":"GUARDIAN"}');
    const run = () => {
      const out: string[] = [];
      const rc = runHostLiteralMetricsGate({ cwd: root, ledgerPath: join(root, 'missing-ledger'), log: s => out.push(s), error: s => out.push(s) });
      return { rc, out };
    };
    const first = run();
    if (!first.out.includes('host-name-literal-coverage: not-measured — live registry vocabulary and complete file coverage are not established')) return simWorldFailure('missing explicit not-measured coverage');
    if (first.rc !== 0 || !first.out.includes('registered-host-name-literal-count: 3')) return simWorldFailure(`existing count changed: ${first.out.join('; ')}`);
    put('src/b.ts', "const host = 'gcp924';\n");
    const growth = run();
    if (growth.rc !== 1 || !growth.out.includes('host-name-literal-increase: owner=GUARDIAN baseline=3 current=4 increase=1')) return simWorldFailure(`missing growth owner: ${growth.out.join('; ')}`);
    const ledger = join(root, 'scripts/u1-ledger.jsonl');
    const event = (kind: string, host: string) => JSON.stringify({ event: 'world-actor', at: '2026-12-24T00:00:00.000Z', by: 'SIM', actor: { id: `${kind}:${host}`, kind, mode: 'owner', registered: true, host } });
    // ps1-encoding: not-ps1 fixture host ledger JSONL
    writeFileSync(ledger, `${event('host', 'orchid-node')}\n${event('vm', 'indigo-vm')}\n`);
    put('graphs/policies/a.yaml', 'host: orchid-node\n');
    put('src/a.ts', "const host = 'indigo-vm';\n");
    put('scripts/a.sh', 'ssh orchid-node\n');
    put('src/b.ts', '');
    put('scripts/host-name-literal-baseline.json', '{"metric":"v10-f37885f57de4","count":3,"owner":"GUARDIAN"}');
    const liveRun = () => {
      const out: string[] = [];
      const rc = runHostLiteralMetricsGate({ cwd: root, ledgerPath: ledger, log: s => out.push(s), error: s => out.push(s) });
      return { rc, out };
    };
    const live = liveRun();
    if (live.rc !== 0 || !live.out.includes('registered-host-name-literal-count: 3')) return simWorldFailure(`live registry names omitted: ${live.out.join('; ')}`);
    put('graphs/policies/windows.md', 'route orchid-node\r\n');
    const policy = liveRun();
    if (!policy.out.includes('host-name-literal-increase: owner=GUARDIAN baseline=3 current=4 increase=1')) return simWorldFailure('policy markdown missing from count');
    // ps1-encoding: not-ps1 UTF-16LE fixture deliberately exercises encoding detection
    writeFileSync(join(root, 'scripts/start.ps1'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('# orchid-node\r\nssh indigo-vm\r\n', 'utf16le')]));
    const windows = liveRun();
    if (!windows.out.includes('host-name-literal-increase: owner=GUARDIAN baseline=3 current=5 increase=2')) return simWorldFailure('PowerShell UTF-16 or comment counted incorrectly');
    unlinkSync(join(root, 'graphs/policies/windows.md'));
    unlinkSync(join(root, 'scripts/start.ps1'));
    put('fixtures/link-target.ts', "const h = 'orchid-node';\n");
    put('graphs/policies/host-registry.yaml', 'host: orchid-node\n');
    symlinkSync('../fixtures/link-target.ts', join(root, 'src/link.ts'));
    symlinkSync('../graphs/policies/host-registry.yaml', join(root, 'src/registry.yaml'));
    const linked = liveRun();
    if (!linked.out.includes('host-name-literal-increase: owner=GUARDIAN baseline=3 current=4 increase=1')) return simWorldFailure('internal source link or registry exclusion was not counted correctly');
    unlinkSync(join(root, 'src/link.ts'));
    symlinkSync('missing.ts', join(root, 'src/link.ts'));
    const dangling = liveRun();
    if (dangling.rc !== 1 || !dangling.out.includes('host-name-literal-coverage: not-measured — file scan failed') || dangling.out.some(s => s.startsWith('registered-host-name-literal-count:'))) return simWorldFailure('dangling source link was treated as measured');
    unlinkSync(join(root, 'src/link.ts'));
    unlinkSync(join(root, 'src/registry.yaml'));
    symlinkSync('../fixtures', join(root, 'src/dirlink'));
    symlinkSync('../graphs/policies', join(root, 'src/policies'));
    const linkedDirs = liveRun();
    if (!linkedDirs.out.includes('host-name-literal-increase: owner=GUARDIAN baseline=3 current=5 increase=2')) return simWorldFailure('linked directories or nested registry exclusion was not counted correctly');
    symlinkSync('../fixtures', join(root, 'fixtures/loop'));
    const cyclic = liveRun();
    if (cyclic.rc !== 1 || !cyclic.out.includes('host-name-literal-coverage: not-measured — file scan failed') || cyclic.out.some(s => s.startsWith('registered-host-name-literal-count:'))) return simWorldFailure('cyclic link was treated as measured');
    unlinkSync(join(root, 'fixtures/loop'));
    unlinkSync(join(root, 'src/dirlink'));
    unlinkSync(join(root, 'src/policies'));
    // ps1-encoding: not-ps1 deliberately invalid TypeScript fixture bytes
    writeFileSync(join(root, 'src/invalid.ts'), Buffer.from([0x67, 0x00]));
    const invalid = liveRun();
    if (invalid.rc !== 1 || !invalid.out.includes('host-name-literal-coverage: not-measured — file scan failed') || invalid.out.some(s => s.startsWith('registered-host-name-literal-count:'))) return simWorldFailure('unsupported source encoding was treated as measured');
    unlinkSync(join(root, 'src/invalid.ts'));
    put('src/b.ts', "const x = 'orchid-node-extra'; const y = 'INDIGO-VM';\n");
    const liveGrowth = liveRun();
    if (liveGrowth.rc !== 1 || !liveGrowth.out.includes('host-name-literal-increase: owner=GUARDIAN baseline=3 current=4 increase=1')) return simWorldFailure(`live registry growth or boundaries wrong: ${liveGrowth.out.join('; ')}`);
    // ps1-encoding: not-ps1 fixture host ledger JSONL
    writeFileSync(ledger, `${event('host', 'orchid-node')}\n{broken\n`);
    const broken = liveRun();
    if (!broken.out.some(s => s.startsWith('host-name-literal-registry: not-measured — '))) return simWorldFailure('broken registry was not reported as not-measured');
    if (!first.out.some(s => s.startsWith('host-name-literal-registry: not-measured — '))) return simWorldFailure('missing registry was not reported as not-measured');
    // ps1-encoding: not-ps1 fixture host ledger JSONL
    writeFileSync(ledger, JSON.stringify({ event: 'world-actor', at: '2026-12-24T00:00:00.000Z', by: 'SIM', actor: { id: 'host:missing', kind: 'host', mode: 'owner', registered: true } }) + '\n');
    const incomplete = liveRun();
    if (!incomplete.out.includes('host-name-literal-registry: not-measured — empty or incomplete host registry')) return simWorldFailure('incomplete registry was not reported as not-measured');
    // ps1-encoding: not-ps1 fixture host ledger JSONL
    writeFileSync(ledger, `${event('host', 'orchid-node')}\n${event('vm', 'other-vm')}\n`);
    const changed = liveRun();
    if (changed.rc !== 1 || !changed.out.includes('host-name-literal-metric: incompatible or invalid baseline')) return simWorldFailure('changed vocabulary compared to stale baseline');
    // ps1-encoding: not-ps1 fixture host ledger JSONL
    writeFileSync(ledger, `${event('host', 'orchid-node')}\n${event('vm', 'indigo-vm')}\n`);
    put('src/race.ts', "const host = 'orchid-node';\n");
    const runner = join(ctx.universeRoot, 'host-race-runner.ts');
    // ps1-encoding: not-ps1 fixture host-race-runner.ts
    writeFileSync(runner, `
      import * as fs from 'node:fs';
      import { mock } from 'bun:test';
      const read = fs.readFileSync, write = fs.writeFileSync;
      const root = process.argv[2], ledger = process.argv[3], target = root + '/src/race.ts';
      let changed = false;
      mock.module('node:fs', () => ({ ...fs, readFileSync: (...args) => {
        const result = read(...args);
        if (!changed && String(args[0]) === target) { changed = true; write(target, "const host = 'indigo-vm'; const other = 'orchid-node';\\n"); }
        return result;
      } }));
      const { runHostLiteralMetricsGate } = await import(${JSON.stringify(new URL('../../../../scripts/ci-host-path-literal-gate.ts', import.meta.url).href)});
      const out = [];
      const rc = runHostLiteralMetricsGate({ cwd: root, ledgerPath: ledger, log: s => out.push(s), error: s => out.push(s) });
      console.log(JSON.stringify({ changed, rc, out }));
    `);
    const raced = JSON.parse(execFileSync(process.execPath, [runner, root, ledger], { encoding: 'utf8' }).trim());
    if (!raced.changed || raced.rc !== 1 || !raced.out.includes('host-name-literal-coverage: not-measured — file scan failed') || raced.out.some((s: string) => s.startsWith('registered-host-name-literal-count:'))) return simWorldFailure('concurrent source modification produced a measured count');
    unlinkSync(join(root, 'src/race.ts'));
    put('src/b.ts', "const home = '/home/simuser/work';\n");
    const path = liveRun();
    if (path.rc !== 1 || !path.out.some(s => s.includes('src/b.ts:1'))) return simWorldFailure('existing host-path gate did not flag the new path');
    const checkout = join(ctx.universeRoot, 'host-missing-checkout');
    mkdirSync(join(checkout, 'src'), { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: checkout });
    // ps1-encoding: not-ps1 fixture lost.ts
    writeFileSync(join(checkout, 'src/lost.ts'), "const h = 'orchid-node';\n");
    execFileSync('git', ['add', 'src/lost.ts'], { cwd: checkout });
    unlinkSync(join(checkout, 'src/lost.ts'));
    const missing: string[] = [];
    const missingRc = runHostLiteralMetricsGate({ cwd: checkout, ledgerPath: ledger, log: s => missing.push(s), error: s => missing.push(s) });
    if (missingRc !== 1 || !missing.includes('host-name-literal-coverage: not-measured — file scan failed') || missing.some(s => s.startsWith('registered-host-name-literal-count:'))) return simWorldFailure('missing tracked file was treated as a measured count');
    return { ok: true };
  },
}];
