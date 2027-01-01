import { mkdirSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { liveDeps, loadFleetConductorPolicy, missionStartRead, missionStartupFailure } from '../../../kit/fleet-conductor/graph-nodes.js';
import { classifyEnvelope } from '../../../kit/fleet-conductor/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CASE-REPAIR-5535CDB6-22247-1-REST-OPEN',
  title: 'Startup failure retains every conflict',
  async run(ctx) {
    const work = join(ctx.universeRoot, 'mission');
    mkdirSync(work, { recursive: true });
    writeFileSync(join(work, 'failed'), '');
    writeFileSync(join(work, 'launch.log'), "CONFLICT (content): Merge conflict in src/alpha.ts\nCONFLICT (modify/delete): src/beta.ts deleted in HEAD and modified in main.\n" + "Recorded preimage for 'unrelated.ts'\n".repeat(50));
    const raw = execFileSync('sh', ['-c', missionStartRead(work)], { encoding: 'utf8' }).trim();
    const summary = missionStartupFailure(raw) ?? '';
    ctx.recorder.event('startup-summary', { summary });
    if (!summary.includes('CONFLICT (content): Merge conflict in src/alpha.ts') || !summary.includes('CONFLICT (modify/delete): src/beta.ts deleted in HEAD and modified in main.'))
      return simWorldFailure(summary, 'all conflict lines survive a verbose rerere tail');
    if (!summary.includes("Recorded preimage for 'unrelated.ts'"))
      return simWorldFailure(summary, 'the original launch tail remains visible');
    writeFileSync(join(work, 'receipt.tmp'), '{"refused":"PrinciplesRefusedError"}');
    const refused = missionStartupFailure(execFileSync('sh', ['-c', missionStartRead(work)], { encoding: 'utf8' }).trim()) ?? '';
    if (!refused.includes('PrinciplesRefusedError')) return simWorldFailure(refused, 'receipt refusal remains visible');
    if (classifyEnvelope(refused, loadFleetConductorPolicy()).cls !== 'launch-contract-refused') return simWorldFailure(refused, 'existing refusal classification remains launch-contract-refused');
    const race = missionStartupFailure("failed\nerror: cannot lock ref 'refs/remotes/origin/main': is at 57d0 but expected 44e4\nfleet checkout: ~/fleet-repo could not move to origin/main") ?? '';
    if (classifyEnvelope(race, loadFleetConductorPolicy()).cls !== 'checkout-race') return simWorldFailure(race, 'existing checkout-race classification remains retryable');
    writeFileSync(join(work, 'receipt.json'), '{"missionId":"existing-receipt"}');
    const existingReceipt = execFileSync('sh', ['-c', missionStartRead(work)], { encoding: 'utf8' }).trim();
    if (existingReceipt !== '{"missionId":"existing-receipt"}') return simWorldFailure('receipt replaced by failure', 'existing receipt retains precedence over failure');
    if (!(existingReceipt === '{"missionId":"existing-receipt"}' && summary.includes("Recorded preimage for 'unrelated.ts'") && refused.includes('PrinciplesRefusedError') && classifyEnvelope(refused, loadFleetConductorPolicy()).cls === 'launch-contract-refused' && classifyEnvelope(race, loadFleetConductorPolicy()).cls === 'checkout-race')) return simWorldFailure('prior startup behavior changed', 'E1 prior startup behavior remains intact');
    unlinkSync(join(work, 'receipt.json'));

    // Populate the real Git index with different unresolved stages, without relying on this checkout's history.
    const tree = join(work, 'tree');
    mkdirSync(tree, { recursive: true });
    const git = (args: string[], input?: string) => execFileSync('git', args, { cwd: tree, input, encoding: 'utf8' });
    git(['init', '-q']);
    const blob = git(['hash-object', '-w', '--stdin'], 'independent test content\n').trim();
    git(['update-index', '--index-info'], [
      `100644 ${blob} 1\tsrc/alpha.ts`, `100644 ${blob} 2\tsrc/alpha.ts`, `100644 ${blob} 3\tsrc/alpha.ts`,
      `100644 ${blob} 1\tsrc/beta.ts`, `100644 ${blob} 2\tsrc/beta.ts`,
      `100644 ${blob} 2\tsrc/renamed file.ts`, `100644 ${blob} 3\tsrc/renamed file.ts`,
      `100644 ${blob} 3\tsrc/한글.ts`,
      ...Array.from({ length: 40 }, (_, i) => `100644 ${blob} 2\tbulk/conflict-${i}.ts`), '',
    ].join('\n'));
    // The only fake is the SSH transport: execute the actual remote command in this universe.
    const ssh = join(ctx.universeRoot, 'ssh');
    writeFileSync(ssh, '#!/bin/sh\nshift\nexec sh -c "$*"\n', { mode: 0o755 });
    const base = loadFleetConductorPolicy();
    const policy = { ...base, placement: { ...base.placement, sshArgv: [ssh], remoteWork: ctx.universeRoot } };
    const { ports } = liveDeps({ input: { vars: { seatState: ctx.universeRoot, stateRoot: ctx.universeRoot } } } as never, { policy });
    const answer = ports.readMission!('sim-host', 'mission');
    if (!('status' in answer) || answer.status !== 'failed' || !answer.summary) return simWorldFailure(JSON.stringify(answer), 'shipped mission reader returns failure with conflict list');
    const indexed = answer.summary;
    ctx.recorder.event('indexed-summary', { summary: indexed });
    for (const expected of ['unmerged file: src/alpha.ts', 'unmerged file: src/beta.ts', 'unmerged file: src/renamed file.ts', 'unmerged file: src/한글.ts']) {
      if (!indexed.includes(expected)) return simWorldFailure(indexed, `unmerged index file missing: ${expected}`);
    }
    const allBulk = ['0','1','2','3','4','5','6','7','8','9','10','11','12','13','14','15','16','17','18','19','20','21','22','23','24','25','26','27','28','29','30','31','32','33','34','35','36','37','38','39'];
    for (const number of allBulk) {
      if (!indexed.includes(`unmerged file: bulk/conflict-${number}.ts`)) return simWorldFailure(indexed, `shipped reader lost unmerged file bulk/conflict-${number}.ts`);
    }
    if (indexed.includes('unmerged file: unrelated.ts')) return simWorldFailure(indexed, 'preimages are not unmerged index files');
    if (!(summary.includes('CONFLICT (content): Merge conflict in src/alpha.ts') && summary.includes('CONFLICT (modify/delete): src/beta.ts deleted in HEAD and modified in main.') && allBulk.every(number => indexed.includes(`unmerged file: bulk/conflict-${number}.ts`)) && !indexed.includes('unmerged file: unrelated.ts'))) return simWorldFailure(indexed, 'C1 verbose conflict list is complete and excludes preimages');
    if (!(answer.status === 'failed' && ['unmerged file: src/alpha.ts', 'unmerged file: src/beta.ts', 'unmerged file: src/renamed file.ts', 'unmerged file: src/한글.ts'].every(path => indexed.includes(path)) && allBulk.every(number => indexed.includes(`unmerged file: bulk/conflict-${number}.ts`)))) return simWorldFailure(indexed, 'U1 shipped mission reader returns every unmerged path');
    const broken = join(ctx.universeRoot, 'broken');
    mkdirSync(join(broken, 'tree'), { recursive: true });
    writeFileSync(join(broken, 'failed'), '');
    const unread = missionStartupFailure(execFileSync('sh', ['-c', missionStartRead(broken)], { encoding: 'utf8' }).trim()) ?? '';
    if (!unread.includes('unmerged files could not be read')) return simWorldFailure(unread, 'unread index is not an empty conflict list');
    const repeated = ports.readMission!('sim-host', 'mission');
    if (!('status' in repeated) || repeated.status !== 'failed' || repeated.summary !== indexed) return simWorldFailure(JSON.stringify(repeated), 'repeated reads retain the same failure and conflicts');
    const empty = join(ctx.universeRoot, 'empty');
    mkdirSync(empty, { recursive: true });
    writeFileSync(join(empty, 'failed'), '');
    const emptyFailure = missionStartupFailure(execFileSync('sh', ['-c', missionStartRead(empty)], { encoding: 'utf8' }).trim());
    if (emptyFailure !== 'mission startup failed before receipt') return simWorldFailure(String(emptyFailure), 'empty failure stays a failure');
    return { ok: true };
  },
}];
