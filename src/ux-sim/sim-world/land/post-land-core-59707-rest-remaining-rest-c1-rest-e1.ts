// Preserve the delivered standby selection and probe classification through their real entry points.
// POST-LAND-CORE-59707-REST-REMAINING-REST-C1-REST-E1 — POST-LAND-CORE-59707-REST-REMAINING stays as it is when C1 is added
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadHqReadinessPolicy } from '../../../hq/standby-policy.js';
import { liveDrillIo, liveReadinessIo, readHqReady } from '../../../hq/standby-readiness-live.js';
import { runDrill, runReadinessTick, type HqDrillIo } from '../../../hq/standby-readiness.js';
import { simWorldScenarios as remaining } from './post-land-core-59707-rest-remaining.js';
import { simWorldScenarios as c1 } from './post-land-core-59707-rest-remaining-rest-c1.js';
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

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'POST-LAND-CORE-59707-REST-REMAINING-REST-C1-REST-E1',
  title: 'Existing standby readiness and mirror failure classification remain intact — POST-LAND-CORE-59707-REST-REMAINING stays as it is when C1 is added',
  async run(ctx) {
    // These existing scenes drive liveReadinessIo and runDrill with independent literal checks.
    // Separate universes keep their synthetic ledgers and readiness records independent.
    const previous = remaining.find(s => s.id === 'POST-LAND-CORE-59707-REST-REMAINING');
    if (!previous) return simWorldFailure('C1-missing-scene', 'The delivered standby selection scene is missing');
    const previousResult = await previous.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'remaining') });
    if (!previousResult.ok) return simWorldFailure(`C1: ${previousResult.diff}`, previousResult.reason);

    const delivered = c1.find(s => s.id === 'POST-LAND-CORE-59707-REST-REMAINING-REST-C1');
    if (!delivered) return simWorldFailure('E1-missing-scene', 'The delivered mirror classification scene is missing');
    const deliveredResult = await delivered.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'c1') });
    if (!deliveredResult.ok) return simWorldFailure(`E1: ${deliveredResult.diff}`, deliveredResult.reason);
    ctx.recorder.event('preserved-standby-behavior', { selection: 'passed', classification: 'passed' });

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

    // C1 + U1: POST-LAND-CORE-59707-REST-REMAINING behavior stays as it is when C1 is added:
    // 1) userConfigStandby fallback (env-sb unreachable 255, cfg-sb holds mirror) selects cfg-sb.
    // 2) Another peer's (cloud-sb) LEDGER.tsv/DRILL.tsv rows do NOT make cfg-sb ready.
    writeFileSync(
      join(ledgerDir, 'LEDGER.tsv'),
      'ts\tcmd\tmode\tresult\tseconds\tbytes\tfiles\tdbs_ok\tdetail\n20261213-052700\tt1\tt1\tOK\t1\t1\t1\t1/1\tpeer=cloud-sb mirror=applied dbs=13/13 lint=0\n',
    );
    writeFileSync(
      join(ledgerDir, 'DRILL.tsv'),
      'ts\tresult\tpromote_s\treturn_s\tdetail\n20261213-052700\tOK\t1\t1\tstandby=cloud-sb mirror_age=3m\n',
    );
    const peerSources = {
      env: { HQ_BACKUP_PEER: 'env-sb' },
      configDir: cfgDir,
      userConfigStandby: () => 'cfg-sb',
    };
    const c1Ssh = (peer: string, script: string): { status: number | null; stdout: string } => {
      if (peer === 'env-sb') return { status: 255, stdout: '' };
      if (script.includes('.mirror-applied')) {
        return peer === 'cfg-sb'
          ? { status: 0, stdout: `${appliedSec} 20261213-052700\n` }
          : { status: 0, stdout: '__NO_MIRROR__\n' };
      }
      return { status: 0, stdout: REMOTE_GREEN };
    };
    const c1Io = liveReadinessIo({ stateRoot, ledgerDir }, policy, now, { dryRun: true, peerSources, ssh: c1Ssh });
    const c1Tick = runReadinessTick(c1Io, policy, now);
    const c1Ready = readHqReady(stateRoot);
    if (c1Io.peer !== 'cfg-sb' || c1Ready?.peer !== 'cfg-sb') {
      return simWorldFailure('c1-user-config-standby-dropped', `expected cfg-sb, got io.peer=${c1Io.peer} ready=${c1Ready?.peer}`);
    }
    if (!c1Tick.readiness.line.startsWith('대기 본부 cfg-sb: ')) {
      return simWorldFailure('c1-readiness-line-peer', `expected line starting with 대기 본부 cfg-sb:, got ${c1Tick.readiness.line}`);
    }
    if (c1Tick.readiness.verdict !== 'not-ready' || !c1Tick.readiness.red.includes('무결성') || !c1Tick.readiness.red.includes('연습')) {
      return simWorldFailure('c1-foreign-peer-evidence-leak', `expected cfg-sb not-ready without own evidence, got ${c1Tick.readiness.line}`);
    }

    // C1b: liveDrillIo refuses promote when ssh returns status: null (no promote executed).
    let nullPromotes = 0;
    const nullDrillIo = liveDrillIo({ stateRoot, ledgerDir, simScript }, policy, {
      peerSources,
      now,
      ssh: (peer, script) => {
        if (peer === 'env-sb') return { status: 255, stdout: '' };
        if (script.includes('.mirror-applied')) {
          return peer === 'cfg-sb'
            ? { status: 0, stdout: `${appliedSec} 20261213-052700\n` }
            : { status: 0, stdout: '__NO_MIRROR__\n' };
        }
        if (script.includes('KEEP=1 bash -s')) {
          nullPromotes++;
          return { status: null, stdout: '' };
        }
        return { status: 0, stdout: '' };
      },
    });
    const nullDrill = runDrill({ ...nullDrillIo, mail: () => {} } satisfies HqDrillIo, now);
    if (nullDrill.result !== 'FAIL' || nullPromotes !== 1) {
      return simWorldFailure('c1-null-ssh-status-not-fail', `expected FAIL with 1 promote attempt, got ${nullDrill.result} promotes=${nullPromotes}`);
    }

    // E1: POST-LAND-CORE-59707-REST-REMAINING-REST-C1 behavior stays pinned when E1 is added:
    // non-255 ssh failure on .mirror-applied classifies as no-answer (unreachable), not no-mirror.
    const e1State = join(root, 'e1-state');
    const e1Ledger = join(root, 'e1-ledger');
    mkdirSync(e1State, { recursive: true });
    mkdirSync(e1Ledger, { recursive: true });
    const mirrorProbeScripts: string[] = [];
    const e1DrillIo = liveDrillIo({ stateRoot: e1State, ledgerDir: e1Ledger, simScript }, policy, {
      peers: ['cloud-sb', 'mid-sb', 'warm-sb'],
      now,
      ssh: (peer, script) => {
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
      },
      fetchReturnDb: (_peer, _universe, localDbPath) => {
        const { Database } = require('bun:sqlite') as typeof import('bun:sqlite');
        const db = new Database(localDbPath);
        db.exec("CREATE TABLE msg_messages (body TEXT); INSERT INTO msg_messages (body) VALUES ('[HQ-SIM] ok');");
        db.close();
        return true;
      },
    });
    const e1Drill = runDrill({ ...e1DrillIo, mail: () => {} } satisfies HqDrillIo, now);
    if (e1Drill.result !== 'OK' || e1Drill.selectedPeer !== 'warm-sb') {
      return simWorldFailure('e1-drill-selection', `expected OK on warm-sb, got ${e1Drill.result} peer=${e1Drill.selectedPeer}`);
    }
    if (!e1Drill.row.includes('skipped=cloud-sb:no-answer,mid-sb:no-mirror')) {
      return simWorldFailure('e1-non255-ssh-misclassified', `expected cloud-sb:no-answer,mid-sb:no-mirror, got row=${e1Drill.row}`);
    }
    if (!e1Drill.row.includes('candidates=cloud-sb=unreachable,mid-sb=no-applied-mirror,warm-sb=mirror-applied')) {
      return simWorldFailure('e1-candidates-detail', `expected unreachable/no-applied-mirror detail, got row=${e1Drill.row}`);
    }
    if (!mirrorProbeScripts.length || !mirrorProbeScripts.every(s => s.includes('__NO_MIRROR__'))) {
      return simWorldFailure('e1-probe-script', 'expected MIRROR_APPLIED_PROBE with __NO_MIRROR__ sentinel');
    }

    // E1b: liveReadinessIo probe status=1 yields lagMin=null and 지연 red.
    let probeCount = 0;
    const lagFailIo = liveReadinessIo({ stateRoot: e1State, ledgerDir: e1Ledger }, policy, now, {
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
    if (lagFailTick.readiness.lagMin !== null || !lagFailTick.readiness.red.includes('지연')) {
      return simWorldFailure('e1-lag-fail-not-red', `expected lagMin=null and 지연 red on status=1 probe, got ${JSON.stringify(lagFailTick.readiness)}`);
    }

    ctx.recorder.event('standby-c1-e1-proof', {
      c1Peer: c1Io.peer,
      c1Red: c1Tick.readiness.red,
      nullDrillResult: nullDrill.result,
      e1Selected: e1Drill.selectedPeer,
      e1Row: e1Drill.row,
      lagFailRed: lagFailTick.readiness.red,
    });
    return { ok: true };
  },
}];
