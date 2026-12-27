// POST-LAND-CORE-59707-REST-REMAINING-REST-C1 — Standby mirror probe classifies non-255 ssh failures as no-answer rather than no-mirror
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadHqReadinessPolicy } from '../../../hq/standby-policy.js';
import { liveDrillIo, liveReadinessIo, readHqReady } from '../../../hq/standby-readiness-live.js';
import { runDrill, runReadinessTick, type HqDrillIo } from '../../../hq/standby-readiness.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const FED_YAML = [
  'hq:',
  '  authorityLocation: hq-host',
  '  standby:',
  '    cloud: cloud-sb',
  '    warm: warm-sb',
  '',
].join('\n');

const REMOTE_GREEN = 'agy✓ claude✓ codex✓|✓|promote --partial';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'POST-LAND-CORE-59707-REST-REMAINING-REST-C1',
    title: 'Standby mirror probe classifies non-255 ssh failures as no-answer rather than no-mirror',
    async run(ctx) {
      const root = join(ctx.universeRoot, `s-${ctx.seed}`);
      const cfgDir = join(root, 'cfg');
      const stateRoot = join(root, 'state');
      const ledgerDir = join(root, 'ledger');
      mkdirSync(cfgDir, { recursive: true });
      mkdirSync(stateRoot, { recursive: true });
      mkdirSync(ledgerDir, { recursive: true });
      writeFileSync(join(cfgDir, 'federation.yaml'), FED_YAML);
      const simScript = join(root, 'switch-sim.sh');
      writeFileSync(simScript, '#!/bin/bash\necho sim\n');

      const now = new Date(2026, 11, 13 + (ctx.seed - 1) * 7, 5, 30, 0);
      const appliedSec = Math.floor(now.getTime() / 1000) - 3 * 60;
      const policy = loadHqReadinessPolicy();

      // C1 + U1: cloud-sb fails ssh with status 1 (non-255, empty stdout), mid-sb answers without mirror (__NO_MIRROR__),
      // and warm-sb holds the applied mirror.
      const mirrorProbeScripts: string[] = [];
      const c1Ssh = (peer: string, script: string): { status: number | null; stdout: string } => {
        if (script.includes('.mirror-applied')) {
          mirrorProbeScripts.push(script);
          if (peer === 'cloud-sb') return { status: 1, stdout: '' };
          if (peer === 'mid-sb') return { status: 0, stdout: '__NO_MIRROR__\n' };
          return { status: 0, stdout: `${appliedSec} 20261213-052700\n` };
        }
        if (script.includes('KEEP=1 bash -s')) {
          return {
            status: 0,
            stdout: `universe=/tmp/hqsim-Ab12\nlease holder ${peer}\n3 msg post+readback rc=0 found=1\n4 checklist status 0.4.30 items=2 green=2\nmirror_age=3m\n`,
          };
        }
        return { status: 0, stdout: REMOTE_GREEN };
      };

      const drillIo = liveDrillIo({ stateRoot, ledgerDir, simScript }, policy, {
        peers: ['cloud-sb', 'mid-sb', 'warm-sb'],
        ssh: c1Ssh,
        now,
        fetchReturnDb: (_peer, _universe, localDbPath) => {
          const { Database } = require('bun:sqlite') as typeof import('bun:sqlite');
          const db = new Database(localDbPath);
          db.exec("CREATE TABLE msg_messages (body TEXT); INSERT INTO msg_messages (body) VALUES ('[HQ-SIM] ok');");
          db.close();
          return true;
        },
      });
      const drill = runDrill({ ...drillIo, mail: () => {} } satisfies HqDrillIo, now);
      if (drill.result !== 'OK' || drill.selectedPeer !== 'warm-sb') {
        return simWorldFailure('c1-drill-selection', `expected OK on warm-sb, got ${drill.result} peer=${drill.selectedPeer}`);
      }
      if (!drill.row.includes('skipped=cloud-sb:no-answer,mid-sb:no-mirror')) {
        return simWorldFailure('c1-non255-ssh-misclassified', `expected cloud-sb:no-answer,mid-sb:no-mirror, got row=${drill.row}`);
      }
      if (!drill.row.includes('candidates=cloud-sb=unreachable,mid-sb=no-applied-mirror,warm-sb=mirror-applied')) {
        return simWorldFailure('c1-candidates-detail', `expected unreachable/no-applied-mirror detail, got row=${drill.row}`);
      }
      if (!mirrorProbeScripts.length || !mirrorProbeScripts.every(s => s.includes('__NO_MIRROR__'))) {
        return simWorldFailure('c1-probe-script', `expected MIRROR_APPLIED_PROBE with __NO_MIRROR__ sentinel`);
      }

      // Failure is not a success: when liveReadinessIo's selected peer fails .mirror-applied with status 1, lagMin is null and 지연 is red.
      const lagFailState = join(root, 'lag-fail-state');
      const lagFailLedger = join(root, 'lag-fail-ledger');
      mkdirSync(lagFailState, { recursive: true });
      mkdirSync(lagFailLedger, { recursive: true });
      let probeCount = 0;
      const lagFailIo = liveReadinessIo({ stateRoot: lagFailState, ledgerDir: lagFailLedger }, policy, now, {
        dryRun: true,
        peers: ['warm-sb'],
        ssh: (_peer, script) => {
          if (script.includes('.mirror-applied')) {
            probeCount++;
            return probeCount === 1
              ? { status: 0, stdout: `${appliedSec} 20261213-052700\n` }
              : { status: 1, stdout: '' };
          }
          return { status: 0, stdout: REMOTE_GREEN };
        },
      });
      const lagFailTick = runReadinessTick(lagFailIo, policy, now);
      const lagFailReady = readHqReady(lagFailState);
      if (lagFailTick.readiness.lagMin !== null || !lagFailTick.readiness.red.includes('지연') || lagFailReady?.lagMin !== null) {
        return simWorldFailure('c1-lag-fail-not-red', `expected lagMin=null and 지연 red on status=1 probe, got ${JSON.stringify(lagFailTick.readiness)}`);
      }

      // E1: Existing POST-LAND-CORE-59707-REST-REMAINING behavior stays pinned (userConfigStandby fallback + no foreign peer evidence leak).
      const e1State = join(root, 'e1-state');
      const e1Ledger = join(root, 'e1-ledger');
      mkdirSync(e1State, { recursive: true });
      mkdirSync(e1Ledger, { recursive: true });
      writeFileSync(join(e1Ledger, 'LEDGER.tsv'), 'ts\tcmd\tmode\tresult\tseconds\tbytes\tfiles\tdbs_ok\tdetail\n20261213-052700\tt1\tt1\tOK\t1\t1\t1\t1/1\tpeer=cloud-sb mirror=applied dbs=13/13 lint=0\n');
      writeFileSync(join(e1Ledger, 'DRILL.tsv'), 'ts\tresult\tpromote_s\treturn_s\tdetail\n20261213-052700\tOK\t1\t1\tstandby=cloud-sb mirror_age=3m\n');
      const e1Ssh = (peer: string, script: string): { status: number | null; stdout: string } => {
        if (peer === 'env-sb') return { status: 255, stdout: '' };
        if (script.includes('.mirror-applied')) {
          return peer === 'cfg-sb' ? { status: 0, stdout: `${appliedSec} 20261213-052700\n` } : { status: 0, stdout: '__NO_MIRROR__\n' };
        }
        return { status: 0, stdout: REMOTE_GREEN };
      };
      const e1Io = liveReadinessIo({ stateRoot: e1State, ledgerDir: e1Ledger }, policy, now, {
        dryRun: true,
        peerSources: { env: { HQ_BACKUP_PEER: 'env-sb' }, configDir: cfgDir, userConfigStandby: () => 'cfg-sb' },
        ssh: e1Ssh,
      });
      const e1Tick = runReadinessTick(e1Io, policy, now);
      if (e1Io.peer !== 'cfg-sb' || e1Tick.readiness.verdict !== 'not-ready' || !e1Tick.readiness.red.includes('무결성') || !e1Tick.readiness.red.includes('연습')) {
        return simWorldFailure('e1-pinned-behavior', `expected cfg-sb not-ready without own evidence, got peer=${e1Io.peer} line=${e1Tick.readiness.line}`);
      }

      ctx.recorder.event('standby-c1-proof', {
        selected: drill.selectedPeer,
        drillRow: drill.row,
        lagFailRed: lagFailTick.readiness.red,
        e1Peer: e1Io.peer,
        e1Red: e1Tick.readiness.red,
      });
      return { ok: true };
    },
  },
];
