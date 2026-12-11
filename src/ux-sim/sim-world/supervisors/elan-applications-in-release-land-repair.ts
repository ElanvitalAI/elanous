// ELAN-APPLICATIONS-IN-RELEASE-1 — land-repair-task elan run passes in the test universe and fails with a reason under one injected fault
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const HEAD_OID = 'abcdef0123456789abcdef0123456789abcdef01';
// Source: synthetic test-universe host matching src/loop-agent/v5/elan-templates.test.ts:97.
const SIM_HOST = { hostname: 'sim-host', totalRamMb: 65_536, freeRamMb: 65_536, cpus: 16, load1: 0 };
type SimHostSpec = { readonly hostname: string; readonly totalRamMb: number; readonly freeRamMb: number; readonly cpus: number; readonly load1: number };

function prepareConfig(root: string, name: string, opts: { fault?: { target: 'organ' | 'judge'; reason: string } | null; withGreen?: boolean; host?: SimHostSpec }) {
  const stateDir = join(root, `${name}-state`);
  const cfgDir = join(root, `${name}-cfg`);
  mkdirSync(stateDir, { recursive: true });
  mkdirSync(cfgDir, { recursive: true });
  const greenDir = join(stateDir, 'PREGATE-GREEN');
  if (opts.withGreen !== false) {
    const lane = join(greenDir, `1234-${HEAD_OID.slice(0, 12)}-sim-host`);
    mkdirSync(lane, { recursive: true });
    writeFileSync(join(lane, 'receipt.json'), JSON.stringify({ pr: 1234, head: HEAD_OID, steps: [{ name: 'focused', exit: 0 }] }));
  }
  writeFileSync(join(cfgDir, 'elan-test-sim.json'), JSON.stringify({
    locations: { train: join(stateDir, 'train.json'), gate: 'pregate@sim-host' },
    host: opts.host ?? SIM_HOST,
    prReady: { '1234': { state: 'OPEN', isDraft: false, headRefOid: HEAD_OID } },
    greenDir,
    ...(opts.fault ? { fault: opts.fault } : {}),
  }));
  return { stateDir, cfgDir };
}

export async function runLandRepairScenario(ctx: SimWorldScenarioContext, host: SimHostSpec = SIM_HOST): Promise<SimWorldScenarioOutcome> {
      const root = mkdtempSync(join(ctx.universeRoot, `elan-repair-s${ctx.seed}-${ctx.engine}-`));
      try {
        const passEnv = prepareConfig(root, 'pass', { withGreen: true, host });
        const passCli = await simCli(
          ['--test', passEnv.stateDir, '--config-dir', passEnv.cfgDir, 'elan', 'run', 'land-repair-task',
            '--goal', 'PR 1234 refused: stale-base — repair to ready',
            '--done-when', 'probe:pr-ready', '--item', '1234', '--json'],
          { allowPaths: [['elan', 'run']], stateRoot: passEnv.stateDir, configRoot: passEnv.cfgDir },
        );
        const passReceipt = JSON.parse(passCli.stdout.trim().split('\n').pop() ?? '{}') as {
          verdict?: string;
          template?: string;
          weight?: string;
          cleanse?: { residue: unknown[] };
        };
        if (passCli.exitCode !== 0 || passReceipt.verdict !== 'done' || passReceipt.template !== 'land-repair-task') {
          return { ok: false, reason: 'pass-run-failed', diff: `exit=${passCli.exitCode} receipt=${passCli.stdout} stderr=${passCli.stderr}` };
        }

        const faultReason = 'injected fault: pregate check red on PR 1234';
        const failEnv = prepareConfig(root, 'fail', {
          fault: { target: 'organ', reason: faultReason },
          host,
        });
        const failCli = await simCli(
          ['--test', failEnv.stateDir, '--config-dir', failEnv.cfgDir, 'elan', 'run', 'land-repair-task',
            '--goal', 'PR 1234 refused: stale-base — repair to ready',
            '--done-when', 'probe:pr-ready', '--item', '1234', '--json'],
          { allowPaths: [['elan', 'run']], stateRoot: failEnv.stateDir, configRoot: failEnv.cfgDir },
        );
        const failReceipt = JSON.parse(failCli.stdout.trim().split('\n').pop() ?? '{}') as {
          verdict?: string;
          template?: string;
          reason?: string;
        };
        if (failCli.exitCode === 0 || failReceipt.verdict !== 'failed' || !failReceipt.reason?.includes(faultReason)) {
          return { ok: false, reason: 'fail-run-missing-reason', diff: `exit=${failCli.exitCode} receipt=${failCli.stdout} stderr=${failCli.stderr}` };
        }

        ctx.recorder.event('elan.run.land-repair-task', {
          passVerdict: passReceipt.verdict,
          passWeight: passReceipt.weight,
          failVerdict: failReceipt.verdict,
          failReason: failReceipt.reason,
          hostRamMb: host.totalRamMb,
        });
        ctx.recorder.event('simkit.metric', {
          name: 'elan_land_repair_sim_verified',
          value: passReceipt.verdict === 'done' && failReceipt.verdict === 'failed' ? 1 : 0,
        });
        return { ok: true };
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ELAN-APPLICATIONS-IN-RELEASE-LAND-REPAIR',
    title: 'land-repair-task elan run passes in the test universe and fails with a reason under one injected fault',
    run: ctx => runLandRepairScenario(ctx),
  },
];
