// POST-LAND-CORE-59707-REST-REMAINING — Standby candidate list and drill ssh port honor all standby sources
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
    id: 'POST-LAND-CORE-59707-REST-REMAINING',
    title: 'Standby candidate list and drill ssh port honor all standby sources',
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
      const peerSources = {
        env: { HQ_BACKUP_PEER: 'env-sb' },
        configDir: cfgDir,
        userConfigStandby: () => 'cfg-sb',
      };

      // C1: env-sb is unreachable, cfg-sb (userConfig) holds the mirror; liveReadinessIo must select cfg-sb, not skip to cloud-sb.
      const sshCalls: Array<{ peer: string; cmd: string }> = [];
      const ssh = (peer: string, script: string): { status: number | null; stdout: string } => {
        sshCalls.push({ peer, cmd: script });
        if (peer === 'env-sb') return { status: 255, stdout: '' };
        if (script.includes('.mirror-applied')) {
          return peer === 'cfg-sb' ? { status: 0, stdout: `${appliedSec} 20261213-052700\n` } : { status: 0, stdout: '__NO_MIRROR__\n' };
        }
        if (script.includes('KEEP=1 bash -s')) {
          return {
            status: 0,
            stdout: `universe=/tmp/hqsim-Ab12\nlease holder ${peer}\n3 msg post+readback rc=0 found=1\n4 checklist status 0.4.30 items=2 green=2\nmirror_age=3m\n`,
          };
        }
        if (script.includes('.backup')) return { status: 1, stdout: '' };
        return { status: 0, stdout: REMOTE_GREEN };
      };

      const policy = loadHqReadinessPolicy();
      const readyIo = liveReadinessIo({ stateRoot, ledgerDir }, policy, now, { dryRun: true, peerSources, ssh });
      const tick = runReadinessTick(readyIo, policy, now);
      const readyRec = readHqReady(stateRoot);
      if (readyIo.peer !== 'cfg-sb' || readyRec?.peer !== 'cfg-sb') {
        return simWorldFailure('user-config-standby-dropped', `expected cfg-sb, got io.peer=${readyIo.peer} ready=${readyRec?.peer}`);
      }
      if (!tick.readiness.line.startsWith('대기 본부 cfg-sb: ')) {
        return simWorldFailure('readiness-line-peer', `expected cfg-sb in line, got ${tick.readiness.line}`);
      }

      // U1: synthetic input at the real liveDrillIo + runDrill entry point — injected ssh (without fetchReturnDb) routes promote & cleanup through ssh, not raw spawnSync ssh.
      const drillIo = liveDrillIo({ stateRoot, ledgerDir, simScript }, policy, { peerSources, ssh, now });
      const drill = runDrill({ ...drillIo, mail: () => {} }, now);
      if (!sshCalls.some(c => c.peer === 'cfg-sb' && c.cmd.includes('KEEP=1 bash -s')) || !sshCalls.some(c => c.peer === 'cfg-sb' && c.cmd.includes('hq lease release'))) {
        return simWorldFailure('drill-ssh-port-bypassed', `expected promote and cleanup via injected ssh for cfg-sb, got ${JSON.stringify(sshCalls)}`);
      }
      if (!drill.row.includes('standby=cfg-sb')) {
        return simWorldFailure('drill-row-peer', `expected standby=cfg-sb in drill row, got ${drill.row}`);
      }

      // C1c: runDrill with null peer and no selectStandby must fail closed without calling promote.
      let promotedNull = 0;
      const nullDrillIo: HqDrillIo = {
        peer: null,
        promote: () => { promotedNull++; return ''; },
        back: () => 0,
        clockMs: () => now.getTime(),
        appendDrill: () => {},
        appendLedger: () => {},
        mail: () => {},
      };
      const nullDrill = runDrill(nullDrillIo, now);
      if (nullDrill.result !== 'FAIL' || promotedNull !== 0) {
        return simWorldFailure('null-peer-promoted', `expected FAIL and 0 promotes, got result=${nullDrill.result} promotes=${promotedNull}`);
      }

      // E1: #59707/#60078 pinned behavior — another peer's ledger/drill rows still do not make warm-sb ready.
      const e1State = join(root, 'e1-state');
      const e1Ledger = join(root, 'e1-ledger');
      mkdirSync(e1State, { recursive: true });
      mkdirSync(e1Ledger, { recursive: true });
      writeFileSync(join(e1Ledger, 'LEDGER.tsv'), 'ts\tcmd\tmode\tresult\tseconds\tbytes\tfiles\tdbs_ok\tdetail\n20261213-052700\tt1\tt1\tOK\t1\t1\t1\t1/1\tpeer=cloud-sb mirror=applied dbs=13/13 lint=0\n');
      writeFileSync(join(e1Ledger, 'DRILL.tsv'), 'ts\tresult\tpromote_s\treturn_s\tdetail\n20261213-052700\tOK\t1\t1\tstandby=cloud-sb mirror_age=3m\n');
      const e1Ssh = (peer: string, script: string): { status: number | null; stdout: string } => {
        if (peer === 'cloud-sb') return { status: 255, stdout: '' };
        if (script.includes('.mirror-applied')) return { status: 0, stdout: `${appliedSec} 20261213-052700\n` };
        return { status: 0, stdout: REMOTE_GREEN };
      };
      const e1Io = liveReadinessIo({ stateRoot: e1State, ledgerDir: e1Ledger }, policy, now, { dryRun: true, peerSources: { env: {}, configDir: cfgDir, userConfigStandby: () => undefined }, ssh: e1Ssh });
      const e1Tick = runReadinessTick(e1Io, policy, now);
      if (e1Tick.readiness.verdict !== 'not-ready' || !e1Tick.readiness.red.includes('무결성') || !e1Tick.readiness.red.includes('연습')) {
        return simWorldFailure('e1-peer-evidence-leak', `expected warm-sb not-ready without own evidence, got ${e1Tick.readiness.line}`);
      }

      ctx.recorder.event('standby-remaining-proof', {
        selected: readyIo.peer,
        drillRow: drill.row,
        nullDrillResult: nullDrill.result,
        e1Red: e1Tick.readiness.red,
      });
      return { ok: true };
    },
  },
];
