import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import { winStore } from '../../../land-graph/win-real-machine.js';
import { acquireLock, appendLedger, type PrInfo } from '../../../land-graph/land-graph.js';
import { measureWindows, runOnce, runnerJournal, runnerPolicy } from '../../../land-graph/win-receipt-runner.js';
import { seedRunnerRepo } from '../land/win-receipt-auto-runner-repo.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-RECEIPT-NO-RESULT-LOOP',
  title: 'Windows receipt attempts retain no-result reasons and respect the runner lock',
  async run(ctx) {
    ctx.readProduct('src/land-graph/win-receipt-runner.ts');
    const root = ctx.universeRoot;
    const { repo, head } = seedRunnerRepo(root);
    let clock = Date.parse('2026-12-23T00:00:00Z');
    const options = {
      root, repo, now: () => clock, store: { inspect: () => 'missing' },
      open: () => [], hosts: () => [],
    } as unknown as Parameters<typeof measureWindows>[0];
    const item = { key: 'pr:123', topic: 'windows', number: 123, head, title: '', labels: [], files: [], state: 'MERGED', draft: false, base: '', author: '' };
    const lock = acquireLock(root, clock, undefined, 'win-receipt.lock');
    if (!lock) return simWorldFailure('could not acquire fixture lock', 'lock');
    let locked = '';
    let secondProcess = '';
    try {
      await measureWindows(options, [item]);
    } catch (error) {
      locked = String(error);
    }
    try {
      const child = spawnSync(process.execPath, ['-e', `import { runOnce } from './src/land-graph/win-receipt-runner.ts'; console.log(JSON.stringify(await runOnce({ root: process.env.SIM_ROOT, repo: process.env.SIM_REPO, open: () => [], store: {} })));`], {
        cwd: process.cwd(), encoding: 'utf8', timeout: 10_000,
        env: { ...process.env, SIM_ROOT: root, SIM_REPO: repo },
      });
      secondProcess = child.status === 0 ? child.stdout.trim() : `process failed: ${child.status}`;
    } finally { lock(); }
    ctx.recorder.event('locked-start', { locked, secondProcess });
    if (locked !== 'Error: win-receipt.lock busy' || secondProcess !== '{"reason":"locked"}' || existsSync(runnerJournal(root))) {
      return simWorldFailure(JSON.stringify({ locked, secondProcess, journal: existsSync(runnerJournal(root)) }), 'lock');
    }
    const first = await measureWindows(options, [item]);
    const waiting = await measureWindows(options, [item]);
    clock += runnerPolicy().backoff_sec * 1000;
    const retry = await measureWindows(options, [item]);
    const rows = readFileSync(runnerJournal(root), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const observed = rows.map(row => [row.pr, row.head, row.attempt, row.reason]);
    ctx.recorder.event('no-result-attempts', { first, waiting, retry, observed });
    if (JSON.stringify([first, waiting, retry, observed]) !== JSON.stringify([{}, {}, {}, [[123, head, 1, 'no-tests'], [123, head, 2, 'no-tests']]])) {
      return simWorldFailure(JSON.stringify({ first, waiting, retry, observed }), 'no-result-attempts');
    }
    const multiRoot = join(root, 'multiple-prs');
    const multi = await measureWindows({ ...options, root: multiRoot }, [item, { ...item, key: 'pr:124', number: 124 }]);
    const multiRows = readFileSync(runnerJournal(multiRoot), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const multiObserved = { results: multi, rows: multiRows.map(row => [row.pr, row.head, row.attempt, row.reason]) };
    ctx.recorder.event('multiple-attempts', multiObserved);
    if (JSON.stringify(multiObserved) !== JSON.stringify({ results: {}, rows: [[123, head, 1, 'no-tests'], [124, head, 1, 'no-tests']] })) {
      return simWorldFailure(JSON.stringify(multiObserved), 'multiple-attempts');
    }
    const cutRoot = join(root, 'interrupted');
    await measureWindows({ ...options, root: cutRoot }, [item]);
    const beforeCut = readFileSync(runnerJournal(cutRoot), 'utf8');
    const cut = spawnSync(process.execPath, ['-e', `import { acquireLock } from './src/land-graph/land-graph.ts'; if (!acquireLock(process.env.SIM_ROOT, Date.now(), undefined, 'win-receipt.lock')) process.exit(1);`], {
      cwd: process.cwd(), encoding: 'utf8', timeout: 10_000, env: { ...process.env, SIM_ROOT: cutRoot },
    });
    if (cut.status !== 0) return simWorldFailure(`lock holder exited with status ${cut.status}`, 'interrupted-lock');
    const resumed = await runOnce({ ...options, root: cutRoot });
    const cutObserved = { reason: resumed.reason, journalPreserved: readFileSync(runnerJournal(cutRoot), 'utf8') === beforeCut };
    ctx.recorder.event('interrupted-lock', cutObserved);
    if (JSON.stringify(cutObserved) !== JSON.stringify({ reason: 'idle', journalPreserved: true })) {
      return simWorldFailure(JSON.stringify(cutObserved), 'interrupted-lock');
    }
    const guestRoot = join(root, 'single-run');
    const carrierHome = join(guestRoot, 'carrier-home');
    mkdirSync(carrierHome, { recursive: true });
    const p = runnerPolicy();
    const carrier = 'carrier-win-sim';
    const vm = 'win11-sim';
    const snapshot = 'eln-base-sim';
    const vmId = '{AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE}';
    const snapshotId = '{11111111-1111-1111-1111-111111111111}';
    let vmState = 'suspended';
    let probes = 0;
    const pr: PrInfo = { number: 201, head, title: 'native', files: ['src/platform/win-device.ts'], author: 'OP', base: 'main', state: 'OPEN', draft: false };
    appendLedger(guestRoot, { pr: 201, head, at: new Date(clock).toISOString(), mode: 'live', event: 'decision', action: 'hold', why: 'win-real-machine-missing' });
    const store = winStore(guestRoot, () => null);
    const guestOptions = {
      root: guestRoot, repo, now: () => clock, open: () => [pr],
      store,
      hosts: () => [{ host: carrier, tags: [p.host_tag, 'role:' + p.host_role, `${p.prl.vm_tag}:${vm}`, `${p.prl.snapshot_tag}:${snapshot}`], roles: [], hq: false, paid: false, paidApproved: false, health: 'healthy' as const }],
      remote: (cmd, args) => {
        if (cmd === 'ssh' && args.length === 4) {
          const r = spawnSync('sh', ['-c', args[3]!], { encoding: 'utf8', env: { NODE_ENV: 'test', PATH: process.env.PATH ?? '', HOME: carrierHome } });
          return { status: r.status, stdout: r.stdout ?? '' };
        }
        return { status: 0, stdout: '' };
      },
      prl: () => args => {
        const verb = args[0];
        if (verb === 'list') return { status: 0, stdout: `ID: ${vmId}\nName: ${vm}\n` };
        if (verb === 'snapshot-list') return { status: 0, stdout: JSON.stringify({ [snapshotId]: { name: snapshot } }) };
        if (verb === 'snapshot-switch' || verb === 'resume' || verb === 'start') { vmState = 'running'; return { status: 0, stdout: '' }; }
        if (verb === 'suspend') { vmState = 'suspended'; return { status: 0, stdout: '' }; }
        if (verb === 'status') return { status: 0, stdout: `ID: ${vmId} ${vmState}` };
        if (verb === 'exec') { probes++; return { status: 1, stdout: '', stderr: 'PrlJob_GetResult: Invalid argument' }; }
        return { status: 0, stdout: '' };
      },
    } satisfies Parameters<typeof runOnce>[0];
    const outcome = await runOnce(guestOptions);
    const journal = readFileSync(runnerJournal(guestRoot), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const incidents = failures(guestRoot).filter(f => f.kind === 'host' && f.ref === carrier);
    const beforeWait = probes;
    const wait = await runOnce(guestOptions);
    const guestObserved = { reason: outcome.reason, rows: journal.map(row => [row.pr, row.attempt, row.reason]), incidents: incidents.map(f => [f.ref, f.count]), wait: wait.reason, probesUnchanged: probes === beforeWait };
    ctx.recorder.event('single-guest-failure', guestObserved);
    if (JSON.stringify(guestObserved) !== JSON.stringify({ reason: 'prl-guest', rows: [[201, 1, 'prl-guest']], incidents: [[carrier, 1]], wait: 'idle', probesUnchanged: true }) || probes < 2) {
      return simWorldFailure(JSON.stringify({ ...guestObserved, probes }), 'single-guest-failure');
    }
    clock += p.backoff_sec * 1000;
    const afterPause = await runOnce(guestOptions);
    const retryRows = readFileSync(runnerJournal(guestRoot), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const retryObserved = { reason: afterPause.reason, rows: retryRows.map(row => [row.pr, row.attempt, row.reason]), retried: probes > beforeWait };
    ctx.recorder.event('guest-after-pause', retryObserved);
    if (JSON.stringify(retryObserved) !== JSON.stringify({ reason: 'prl-guest', rows: [[201, 1, 'prl-guest'], [201, 2, 'prl-guest']], retried: true })) {
      return simWorldFailure(JSON.stringify(retryObserved), 'guest-after-pause');
    }
    const landedRoot = join(root, 'landed');
    appendLedger(landedRoot, { pr: 202, head, at: '2026-11-01T00:00:00.000Z', mode: 'live', event: 'decision', action: 'hold', why: 'win-real-machine-missing' });
    appendLedger(landedRoot, { pr: 202, head, at: '2026-11-02T00:00:00.000Z', mode: 'live', event: 'landed' });
    const landed = await runOnce({ ...guestOptions, root: landedRoot, store: winStore(landedRoot, () => null), open: () => [{ ...pr, number: 202, state: 'MERGED' }] });
    const landedObserved = { reason: landed.reason, journalExists: existsSync(runnerJournal(landedRoot)) };
    ctx.recorder.event('old-landed-pr', landedObserved);
    if (JSON.stringify(landedObserved) !== JSON.stringify({ reason: 'idle', journalExists: false })) {
      return simWorldFailure(JSON.stringify(landedObserved), 'old-landed-pr');
    }
    return simWorldFailure('HQ load brake, landed PR expiry boundary and operation suspension are not yet covered', 'missing-coverage');
  },
}];
