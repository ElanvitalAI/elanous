import { join } from 'node:path';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-2DD6AE1C1FDDA0E60B0532E5-PROOF',
  title: 'Interrupted add preserves existing PCs',
  async run(ctx) {
    const root = ctx.universeRoot;
    const worker = join(root, 'office-worker.ts');
    const calls = join(root, 'calls.jsonl');
    const journal = join(root, 'sim-carrier.json');
    const unrelatedPr = join(root, 'unrelated-pr-change.txt');
    writeFileSync(unrelatedPr, 'Unrelated PR: preserve this change.\n');
    writeFileSync(worker, `import { appendFileSync } from 'node:fs';
import { officeFixture } from ${JSON.stringify(import.meta.resolve('./win-virtual-office-clones.js'))};
import { runOffice } from ${JSON.stringify(import.meta.resolve('../../../land-graph/win-office.js'))};
const f = officeFixture(${JSON.stringify(root)}, 'happy', process.env.OFFICE_CUT);
const run = f.d.run;
f.d.run = args => { appendFileSync(${JSON.stringify(calls)}, JSON.stringify(args) + '\\n'); return run(args); };
await runOffice(process.argv[2], 'sim-carrier', process.argv[2] === 'up' ? 3 : undefined, f.d);
`);
    const invoke = (action: string, cut = '') => Bun.spawnSync({ cmd: [process.execPath, worker, action], env: { ...process.env, OFFICE_CUT: cut }, stdout: 'pipe', stderr: 'pipe' });
    const up = invoke('up');
    if (up.exitCode !== 0) return simWorldFailure('initial office succeeds', new TextDecoder().decode(up.stderr));
    const before = JSON.parse(readFileSync(journal, 'utf8'));
    const ids = before.members.flatMap((m: { name: string; uuid: string }) => [m.name, m.uuid]);
    writeFileSync(calls, '');
    const cut = invoke('add', 'after-record');
    if (cut.exitCode === 0) return simWorldFailure('after-record interruption terminates add', 'add succeeded');
    rmSync(join(root, 'lock'), { recursive: true, force: true });
    const retry = invoke('add');
    if (retry.exitCode !== 0) return simWorldFailure('retry succeeds', new TextDecoder().decode(retry.stderr));
    const after = JSON.parse(readFileSync(journal, 'utf8'));
    if (after.readyCount !== 4 || before.members.length !== 3 || before.members.some((m: { name: string; uuid: string }) => !after.members.some((a: { name: string; uuid: string; phase: string }) => a.name === m.name && a.uuid === m.uuid && a.phase === 'prepared')))
      return simWorldFailure('three original PCs remain prepared and four ready', JSON.stringify(after));
    const recorded: string[][] = readFileSync(calls, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    if (recorded.some(args => args.some(arg => ids.includes(arg)))) return simWorldFailure('no original PC targeted', JSON.stringify(recorded));
    const devices = JSON.parse(readFileSync(join(root, 'vms.json'), 'utf8')) as [string, string][];
    if (!devices.some(([name]) => name === 'sim-unrelated')) return simWorldFailure('unrelated VM remains intact', JSON.stringify(devices));
    if (readFileSync(unrelatedPr, 'utf8') !== 'Unrelated PR: preserve this change.\n') return simWorldFailure('unrelated PR change remains intact', 'content changed');
    ctx.recorder.event('office.interrupted-add', { originalPrepared: 3, ready: 4, originalTargeted: false, unrelatedPresent: true, unrelatedPrIntact: true });
    return { ok: true };
  },
}];
