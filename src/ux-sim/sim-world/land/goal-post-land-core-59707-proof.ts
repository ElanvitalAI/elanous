// GOAL-POST-LAND-CORE-59707-PROOF — evidence belongs to the selected standby.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { Database } from 'bun:sqlite';
import { join, resolve } from 'node:path';
import { loadHqReadinessPolicy } from '../../../hq/standby-policy.js';
import { liveReadinessIo, readHqReady } from '../../../hq/standby-readiness-live.js';
import { lastMirrorFragment, runDrill, runReadinessTick, type HqReadinessIo } from '../../../hq/standby-readiness.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-59707-PROOF',
  title: 'Standby readiness uses evidence belonging to the selected peer',
  async run(ctx) {
    const root = join(ctx.universeRoot, `${ctx.seed}-${ctx.engine}`);
    mkdirSync(root, { recursive: true });
    const now = new Date(2026, 11, 13, 5, 30, 0);
    const stamp = '20261213-052900';
    const mixed = `${stamp}\tt1\tt1\tOK\t1\t-\tpeer=first standby=second mirror=applied dbs=13/13 lint=0\n`;
    const legacy = `${stamp}\tt1\tt1\tOK\t1\t-\tpeer=second mirror=applied dbs=13/13 lint=0\n`;
    const nineColumn = `${stamp}\tt1\tt1\tOK\t1\t1\t1\t1/1\tpeer=second mirror=applied dbs=13/13 lint=0\n`;
    if (lastMirrorFragment(mixed, 'first') !== null || lastMirrorFragment(mixed, 'second') !== 'mirror=applied dbs=13/13 lint=0'
      || lastMirrorFragment(legacy, 'second') !== null || lastMirrorFragment(nineColumn, 'second') !== 'mirror=applied dbs=13/13 lint=0')
      return simWorldFailure('ledger-owner-formats', 'transport peer and selected standby must not be confused');
    const mirror = (peer: string) => `${stamp}\tt1\tt1\tOK\t1\t-\tevent=- standby=${peer} mirror=applied dbs=13/13 lint=0\n`;
    const drill = (peer: string) => `${stamp}\tOK\t1\t1\tstandby=${peer} mirror_age=1m\n`;
    const probes: string[] = [];
    const ssh = (peer: string, script: string) => {
      probes.push(peer);
      if (peer === 'first') return { status: 255, stdout: '' };
      if (script.includes('.mirror-applied')) return { status: 0, stdout: `${Math.floor(now.getTime() / 1000) - 60} 20261213-052900\n` };
      return { status: 0, stdout: 'agy✓ claude✓ codex✓|✓|promote --partial\n' };
    };
    const policy = loadHqReadinessPolicy();
    const tick = () => runReadinessTick(liveReadinessIo({ stateRoot: root, ledgerDir: root }, policy, now, { dryRun: true, peers: ['first', 'second'], ssh }), policy, now);
    writeFileSync(join(root, 'LEDGER.tsv'), mirror('first'));
    writeFileSync(join(root, 'DRILL.tsv'), drill('first'));
    // Recreate the reported pre-fix wiring in an isolated copy of the real entry
    // point, without copying its logic or modifying the checkout. Both variants
    // use liveReadinessIo with the same outside devices and synthetic ledgers.
    const source = readFileSync(resolve(import.meta.dir, '../../../hq/standby-readiness.ts'), 'utf8');
    const mirrorCall = 'lastMirrorFragment(io.readLedger(), io.peer)';
    const drillCall = 'lastOkDrillMs(io.readDrillLedger(), io.peer)';
    if (source.split(mirrorCall).length !== 2 || source.split(drillCall).length !== 2)
      return simWorldFailure('U1-mutation-precondition', 'expected exactly one of each selected-peer call');
    const historicalRoot = join(root, 'historical');
    mkdirSync(historicalRoot, { recursive: true });
    writeFileSync(join(historicalRoot, 'LEDGER.tsv'), mirror('first'));
    writeFileSync(join(historicalRoot, 'DRILL.tsv'), drill('first'));
    const historicalModule = join(historicalRoot, 'standby-readiness.ts');
    writeFileSync(historicalModule, source.replace(mirrorCall, 'lastMirrorFragment(io.readLedger())')
      .replace(drillCall, 'lastOkDrillMs(io.readDrillLedger())'));
    const historicalEntry: typeof import('../../../hq/standby-readiness.js') = await import(historicalModule);
    const historical = historicalEntry.runReadinessTick(liveReadinessIo({ stateRoot: historicalRoot, ledgerDir: historicalRoot }, policy, now,
      { dryRun: true, peers: ['first', 'second'], ssh }), policy, now);
    if (historical.readiness.verdict !== 'ready' || JSON.stringify(historical.readiness.red) !== '[]' || readHqReady(historicalRoot)?.peer !== 'second' || !probes.includes('first'))
      return simWorldFailure('U1-synthetic-reproduction', `pre-fix live tick must reproduce false ready: ${JSON.stringify(historical.readiness)}`);
    const foreign = tick();
    if (foreign.readiness.verdict !== 'not-ready' || JSON.stringify(foreign.readiness.red) !== '["무결성","lint","연습"]' || readHqReady(root)?.peer !== 'second')
      return simWorldFailure('C1-foreign-evidence', `expected second not-ready: ${JSON.stringify(foreign.readiness)}`);
    writeFileSync(join(root, 'LEDGER.tsv'), mirror('first') + mirror('second'));
    const integrityOnly = tick();
    if (JSON.stringify(integrityOnly.readiness.red) !== '["연습"]')
      return simWorldFailure('C1-drill-owner', JSON.stringify(integrityOnly.readiness));
    writeFileSync(join(root, 'LEDGER.tsv'), mirror('first'));
    writeFileSync(join(root, 'DRILL.tsv'), drill('first') + drill('second'));
    const drillOnly = tick();
    if (JSON.stringify(drillOnly.readiness.red) !== '["무결성","lint"]')
      return simWorldFailure('C1-mirror-owner', JSON.stringify(drillOnly.readiness));
    writeFileSync(join(root, 'LEDGER.tsv'), mirror('first') + mirror('second'));
    writeFileSync(join(root, 'DRILL.tsv'), drill('first') + drill('second'));
    const own = tick();
    if (own.readiness.verdict !== 'ready' || JSON.stringify(own.readiness.red) !== '[]')
      return simWorldFailure('E1-own-evidence', `expected second ready: ${JSON.stringify(own.readiness)}`);
    if (tick().readiness.verdict !== 'ready') return simWorldFailure('E1-repeat', 'repeat lost readiness');
    writeFileSync(join(root, 'DRILL.tsv'), '20261201-052900\tOK\t1\t1\tstandby=second\n');
    if (JSON.stringify(tick().readiness.red) !== '["연습"]') return simWorldFailure('E1-expired', 'old drill must be red');
    writeFileSync(join(root, 'LEDGER.tsv'), 'broken\n');
    writeFileSync(join(root, 'DRILL.tsv'), 'unknown\n');
    if (JSON.stringify(tick().readiness.red) !== '["무결성","lint","연습"]') return simWorldFailure('E1-broken', 'broken evidence must be red');
    // Upgrade an actual unchanged backup with legacy unlabelled rows. No guessed ownership.
    const migration = join(root, 'migration');
    const src = join(migration, 'source'), work = join(migration, 'work');
    mkdirSync(src, { recursive: true });
    const db = new Database(join(src, 'state.db'));
    db.exec('CREATE TABLE fixture (n INTEGER); INSERT INTO fixture VALUES (1)'); db.close();
    const graph = join(migration, 'backup.json');
    writeFileSync(graph, JSON.stringify([{ host: 'second', path: 'state.db', tags: ['backup', 't1', 'sqlite'] }]));
    const backup = (tag: string) => spawnSync('bash', [resolve(import.meta.dir, '../../../../scripts/hq-survival-backup.sh'), 't1'], {
      encoding: 'utf8', timeout: 30000, env: { ...process.env, HOME: migration, HQ_BACKUP_SRC: src, HQ_BACKUP_HQ: join(migration, 'hq'),
        HQ_BACKUP_PEER: 'second', HQ_BACKUP_GRAPH_FILE: graph, HQ_BACKUP_LOCAL_MODE: '1', HQ_BACKUP_WORK: work,
        HQ_BACKUP_STANDBY_ROOT: join(migration, 'standby'), HQ_BACKUP_MIRROR: join(migration, 'mirror'), HQ_BACKUP_TAG: tag,
        HQ_BACKUP_LEDGER: join(work, 'LEDGER.tsv'), HQ_FORCE_APPLY_MIRROR: '0' },
    });
    const initial = backup('initial');
    if (initial.status !== 0 || !initial.stdout.includes('mirror=applied')) return simWorldFailure('migration-initial', initial.stdout + initial.stderr);
    const ledgerPath = join(work, 'LEDGER.tsv'), drillPath = join(work, 'DRILL.tsv');
    writeFileSync(ledgerPath, readFileSync(ledgerPath, 'utf8').replace('standby=second ', ''));
    const actualNow = new Date();
    writeFileSync(drillPath, `${actualNow.getFullYear()}${String(actualNow.getMonth() + 1).padStart(2, '0')}${String(actualNow.getDate()).padStart(2, '0')}-${String(actualNow.getHours()).padStart(2, '0')}${String(actualNow.getMinutes()).padStart(2, '0')}${String(actualNow.getSeconds()).padStart(2, '0')}\tOK\t1\t1\tmirror_age=1m\n`);
    const migrationSsh = (_peer: string, script: string) => script.includes('.mirror-applied')
      ? { status: 0, stdout: readFileSync(join(migration, 'mirror/.mirror-applied'), 'utf8') }
      : { status: 0, stdout: 'agy✓ claude✓ codex✓|✓|promote --partial\n' };
    const migrationTick = () => runReadinessTick(liveReadinessIo({ stateRoot: migration, ledgerDir: work }, policy, actualNow,
      { dryRun: true, peers: ['second'], ssh: migrationSsh }), policy, actualNow);
    if (JSON.stringify(migrationTick().readiness.red) !== '["무결성","lint","연습"]')
      return simWorldFailure('migration-unattributed', 'legacy evidence must remain unknown');
    const refreshed = backup('refreshed');
    if (refreshed.status !== 0 || !refreshed.stdout.includes('mirror=applied'))
      return simWorldFailure('migration-refresh', refreshed.stdout + refreshed.stderr);
    if (JSON.stringify(migrationTick().readiness.red) !== '["연습"]')
      return simWorldFailure('migration-mirror', JSON.stringify(migrationTick().readiness));
    const drillResult = runDrill({ peer: 'second', selectStandby: () => ({ selected: 'second', appliedSec: 1, rejected: [] }),
      promote: () => 'universe=/tmp/hqsim-Ab12\nlease holder second\n3 msg post+readback rc=0 found=1\n4 checklist status 0.4.30 items=2 green=2\nmirror_age=1m\n',
      back: () => 1, clockMs: () => 0, appendDrill: row => appendFileSync(drillPath, `${row}\n`),
      appendLedger: () => {}, mail: () => {} }, actualNow);
    if (drillResult.result !== 'OK' || migrationTick().readiness.verdict !== 'ready')
      return simWorldFailure('migration-drill', JSON.stringify({ drillResult, readiness: migrationTick().readiness }));
    const repeated = backup('repeat');
    if (repeated.status !== 0 || !repeated.stdout.includes('SAME-CONTENT')) return simWorldFailure('migration-repeat', repeated.stdout + repeated.stderr);
    appendFileSync(ledgerPath, '20261213-052900\tt1\tt1\tFAIL\t1\t-\tstandby=second mirror=applied dbs=1/1\n');
    if (JSON.stringify(migrationTick().readiness.red) !== '["무결성","lint"]')
      return simWorldFailure('migration-failed-row', JSON.stringify(migrationTick().readiness));
    const recovered = backup('recovered');
    if (recovered.status !== 0 || !recovered.stdout.includes('mirror=applied') || migrationTick().readiness.verdict !== 'ready')
      return simWorldFailure('migration-recovery', recovered.stdout + recovered.stderr);
    ctx.recorder.event('standby-evidence', { foreign: foreign.readiness.verdict, own: own.readiness.verdict, migrated: 'ready' });
    return await mainScenarios[0]!.run(ctx);
  },
}];

const mainScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-POST-LAND-CORE-59707-PROOF',
    title: "Standby readiness never reuses another peer's evidence",
    async run(ctx) {
      const root = join(ctx.universeRoot, `readiness-${ctx.seed}`);
      mkdirSync(root, { recursive: true });
      const now = new Date(2026, 11, 13, 5, 30);
      const applied = Math.floor(now.getTime() / 1000) - 3 * 60;
      const calls: string[] = [];
      const io: HqReadinessIo = {
        peer: 'warm-sb',
        probeMirrorAppliedSec: () => applied,
        probeRemote: () => 'agy✓ claude✓ codex✓|✓|promote --partial',
        readLedger: () => 'ts\tcmd\tmode\tresult\tseconds\tbytes\tfiles\tdbs_ok\tdetail\n20261213-052700\tt1\tt1\tOK\t1\t1\t1\t1/1\tpeer=cloud-sb mirror=applied dbs=13/13 lint=0\n',
        readDrillLedger: () => 'ts\tresult\tpromote_s\treturn_s\tdetail\n20261213-052700\tOK\t1\t1\tstandby=cloud-sb mirror_age=3m\n',
        readState: () => ({ lagAlertedAtMs: 0 }), writeState: () => {},
        writeReady: (record) => writeFileSync(join(root, 'ready.json'), JSON.stringify(record)),
        appendLedger: (row) => calls.push(row), mail: () => {}, raiseIncident: () => 'opened', resolveIncident: () => 'none',
      };
      const tick = runReadinessTick(io, loadHqReadinessPolicy(), now);
      if (tick.readiness.verdict !== 'not-ready') return simWorldFailure('warm-sb became ready', tick.readiness.line);
      if (!tick.readiness.red.includes('무결성') || !tick.readiness.red.includes('연습')) return simWorldFailure('missing peer-specific red checks', JSON.stringify(tick.readiness.red));
      const greenIo = { ...io, readLedger: () => 'ts\tcmd\tmode\tresult\tseconds\tbytes\tfiles\tdbs_ok\tdetail\n20261213-052700\tt1\tt1\tOK\t1\t1\t1\t1/1\tpeer=warm-sb mirror=applied dbs=13/13 lint=0\n', readDrillLedger: () => 'ts\tresult\tpromote_s\treturn_s\tdetail\n20261213-052700\tOK\t1\t1\tstandby=warm-sb mirror_age=3m\n' };
      const green = runReadinessTick(greenIo, loadHqReadinessPolicy(), now);
      if (green.readiness.verdict !== 'ready') return simWorldFailure('selected peer evidence did not pass', `${green.readiness.line} red=${JSON.stringify(green.readiness.red)}`);
      ctx.recorder.event('peer-evidence', { unresponsive: 'cloud-sb', selected: 'warm-sb', red: tick.readiness.red, green: green.readiness.verdict, ledgerWrites: calls.length });
      return { ok: true };
    },
  },
];
