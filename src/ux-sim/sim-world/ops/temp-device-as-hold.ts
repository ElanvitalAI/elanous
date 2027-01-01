import { Database } from 'bun:sqlite';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveHygienePorts, loadHygienePolicy, sweepHygiene } from '../../../commitment/hygiene.js';
import { CommitmentLedger } from '../../../commitment/ledger.js';
import { addHold, holdEventsPath, liftHold, readHoldEvents } from '../../../hold-ledger/hold-ledger.js';
import { defaultHqMovePorts, promoteLockRelease, runHqMoveGraph } from '../../../hq/promote.js';
import { DEVICES_RECONCILE_NODE } from '../../../hq/temporary-devices.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OPS-TEMP-DEVICE-AS-HOLD',
  title: 'HQ move preserves ledger-backed pauses and finds no legacy PID devices',
  async run(ctx) {
    const source = join(ctx.universeRoot, 'source');
    const targetRoot = join(ctx.universeRoot, 'target');
    const mirror = join(targetRoot, '.elanous-hqstate-mirror');
    const destination = join(targetRoot, '.elanous-hqstate');
    const target = 'sim-destination';
    const start = new Date('2026-12-06T00:00:00Z');
    const now = new Date('2026-12-06T01:00:00Z');
    const write = { now: start, fact: () => {} };
    addHold(source, { owner: 'OP', by: 'OP', cells: ['COMMITMENT-HYGIENE'], ttlMs: 7_200_000,
      reason: 'Pause the hygiene sweep', unlock: 'Lift after review' }, write);
    addHold(source, { owner: 'OP', by: 'OP', cells: ['RAIL'], ttlMs: 1_800_000,
      reason: 'Pause canary rollback', unlock: 'Lift after review' }, write);

    mkdirSync(join(source, 'release'));
    using features = new Database(join(source, 'release', 'features.sqlite'));
    features.run('create table features (id integer primary key)');
    writeFileSync(join(source, 'federation.yaml'), 'version: 1\n');
    const targetBin = join(targetRoot, 'bin');
    mkdirSync(targetBin, { recursive: true });
    writeFileSync(join(targetBin, 'elanous'), '#!/bin/sh\n[ "$1 $2" = "federation lint" ] && echo "[]"\n', { mode: 0o700 });
    writeFileSync(join(targetBin, 'eln'), '#!/bin/sh\necho "[]"\n', { mode: 0o700 }); // the backup asks it about the declaration, not the program of this machine
    const targetConfig = join(targetRoot, '.elanous-hqcfg');
    mkdirSync(targetConfig);
    // A standby has its own configuration; the move refuses a host that has none from either side.
    mkdirSync(join(targetRoot, '.elanous-hqstate'), { recursive: true }); writeFileSync(join(targetRoot, '.elanous-hqstate', 'config.json'), '{}\n', { mode: 0o600 });
    writeFileSync(join(targetConfig, 'config.json'), JSON.stringify({ hq: { hostName: target } }));

    // The operator runs tier-1 sync before the move. Local mode uses real staging and mirror application with no SSH.
    const backup = spawnSync('bash', [join(import.meta.dir, '../../../../scripts/hq-survival-backup.sh'), 't1', '--event', 'promote'], {
      cwd: source,
      env: {
        NODE_ENV: 'test',
        PATH: `${targetBin}:${process.env.PATH}`,
        HQ_BACKUP_SRC: '.',
        HQ_BACKUP_HQ: '.',
        HQ_BACKUP_LOCAL_MODE: '1',
        HQ_BACKUP_STANDBY_ROOT: join(targetRoot, 'backup'),
        HQ_BACKUP_MIRROR: mirror,
        HQ_BACKUP_WORK: join(ctx.universeRoot, 'backup-work'),
        HQ_BACKUP_TAG: 'sim-cutover',
      },
      encoding: 'utf8',
      timeout: 15_000,
    });
    if (backup.status !== 0) return { ok: false, diff: `Tier-1 sync failed: ${backup.stderr || backup.stdout || backup.error}` };

    let holder = 'sim-source';
    const ok = (measurement: string) => ({ ok: true, measurement });
    const response = (stdout = '') => ({ status: 0, stdout, stderr: '' });
    const ports = defaultHqMovePorts({
      lease: () => ({ holder, generation: 2, expired: false }),
      run(host, command) {
        if (host !== target) throw new Error('Unexpected destination');
        if (/^HQ_PROMOTE_(?:MAX_AGE_SECONDS|MIRROR_TAG|HOST)=/.test(command) || command.startsWith('test -d') && command.includes('/hold-ledger/events.jsonl')) {
          // Run the production state operations as the simulated SSH target, rooted entirely in this universe.
          const local = command.replaceAll('pathlib.Path.home()', 'pathlib.Path(os.environ["HQ_SIM_TARGET_ROOT"])')
            .replaceAll('$HOME', '$HQ_SIM_TARGET_ROOT');
          const check = spawnSync('bash', ['-c', local], {
            env: { NODE_ENV: 'test', PATH: `${targetBin}:${process.env.PATH}`, HQ_SIM_TARGET_ROOT: targetRoot },
            encoding: 'utf8',
            timeout: 15_000,
          });
          return { status: check.status, stdout: check.stdout ?? '', stderr: check.stderr ?? '' };
        }
        if (command === 'true' || command === promoteLockRelease || command.includes('decisions signer rotate-guardian')) return response();
        if (command.includes('apps/pwa/out/index.html')) return response('index.html present');
        if (command.includes('codex mcp list')) return response('MCP entries=0');
        if (command.includes('hq promote --help')) return response(`host=${target}`);
        if (command.includes('promote lock held:')) return response(command.match(/port=\d+ available/)?.[0]);
        const nexusPort = command.match(/nexus run --port (\d+)/)?.[1];
        if (nexusPort) return response(`health=200 port=${nexusPort} pid=8 listener_pid=8`);
        if (command.includes('steward mode rescue')) return response('{"mode":"rescue"}');
        if (command === 'ps -axww -o pid= -o command=') return response('1 init\n8 elanous loop tick rail-canary\n');
        throw new Error('Unexpected remote command');
      },
    }, () => ({ events: readHoldEvents(source), processes: '1 init\n17 elanous loop status\n' }));

    const run = await runHqMoveGraph({ to: target, apply: true, now: () => now, runsRoot: join(ctx.universeRoot, 'runs'),
      ports: {
        ...ports,
        leaseSwitch: () => { holder = target; return ok('Destination acquired the lease'); },
        rollback: () => { holder = 'sim-source'; return ok('Synthetic lease restored'); },
      },
    });
    const finalSync = run.receipts.find(row => row.phase === 'A1 final sync');
    const promotion = run.receipts.find(row => row.phase === 'A3 promote services');
    const receipt = run.receipts.find(row => row.nodeId === DEVICES_RECONCILE_NODE);
    ctx.recorder.event('temporary-devices.reconciled', { receipt, holder });
    const expected = { sourcePids: [], destinationPids: [], activeHoldIds: ['H-1'], holdsMatch: true };
    if (!run.ok || finalSync?.status !== 'done' || !finalSync.measurement.includes('mirror tag=sim-cutover')
      || promotion?.status !== 'done' || !promotion.measurement.includes('copy to promotion universe:done')
      || receipt?.status !== 'done' || receipt.measurement !== JSON.stringify(expected)) {
      return { ok: false, diff: `Expected a verified tier-1 mirror and matching holds without legacy PIDs: ${run.receipts.map(row => `${row.nodeId}: ${row.measurement}`).join('; ')}` };
    }
    if (readFileSync(holdEventsPath(destination), 'utf8') !== readFileSync(holdEventsPath(source), 'utf8')) {
      return { ok: false, diff: 'Tier-1 sync must preserve the complete hold event stream at the destination' };
    }

    const policy = loadHygienePolicy();
    if (!policy) return { ok: false, diff: 'Commitment hygiene policy unavailable' };
    const ledger = new CommitmentLedger({ root: join(destination, 'commitments') });
    const { holdOn } = liveHygienePorts(destination);
    const sweep = () => sweepHygiene('OP', { ledger, policy, nowMs: now.getTime(), ...(holdOn ? { holdOn } : {}), post: () => null, raise: () => '' });
    const pausedBy = sweep().heldBy;
    liftHold(destination, 'H-1', { by: 'OP', reason: 'Review completed' }, { ...write, now });
    const resumed = sweep().heldBy === undefined;
    ctx.recorder.event('temporary-devices.hygiene', { pausedBy, resumed });
    return pausedBy === 'H-1' && resumed ? { ok: true } : { ok: false, diff: 'The destination pause must be reversible through the hold ledger' };
  },
}];
