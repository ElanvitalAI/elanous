// ELAN-APPLICATIONS-IN-RELEASE — Verify land-repair-task, hq-mover, and mission templates in the test universe under a 16GB machine budget with out-of-bounds edge refusal
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';
import { runHqMoverScenario } from './elan-applications-in-release-hq-mover.js';
import { runLandRepairScenario } from './elan-applications-in-release-land-repair.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
// Single 16GB machine profile matching desktop-mem-budget.yaml and host-ram-aware 16GB scene.
const SIM_HOST_16GB = { hostname: 'sim-16gb', totalRamMb: 16_384, freeRamMb: 16_384, cpus: 8, load1: 0 };

function prepareMissionEnv(root: string, name: string, fault?: { target: 'organ' | 'judge'; reason: string } | null) {
  const stateDir = join(root, `${name}-state`);
  const cfgDir = join(root, `${name}-cfg`);
  mkdirSync(stateDir, { recursive: true });
  mkdirSync(cfgDir, { recursive: true });
  writeFileSync(
    join(cfgDir, 'elan-test-sim.json'),
    JSON.stringify({
      locations: {
        shell: 'pty@sim-16gb',
        window: 'eln-window@sim-16gb',
        train: join(stateDir, 'train.json'),
        gate: 'pregate@sim-16gb',
      },
      host: SIM_HOST_16GB,
      organs: ['subagent', 'hand'],
      summary: 'evidence: README summary ready in test universe · attach: none',
      ...(fault ? { fault } : {}),
    }),
  );
  return { stateDir, cfgDir };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ELAN-APPLICATIONS-IN-RELEASE',
    title: 'all three elan templates (land-repair-task, hq-mover, mission) verify PASS + injected FAIL receipts on a 16GB test universe',
    async run(ctx) {
      // 1. land-repair-task PASS + exact injected FAIL receipt under 16GB single-machine profile
      const landRepairResult = await runLandRepairScenario(ctx, SIM_HOST_16GB);
      if (!landRepairResult.ok) return landRepairResult;

      // 2. hq-mover R0/R0b + R1~R3 approval card halts + exact injected FAIL receipt + zero host writes under 16GB profile
      const hqMoverResult = await runHqMoverScenario(ctx, SIM_HOST_16GB);
      if (!hqMoverResult.ok) return hqMoverResult;

      const root = mkdtempSync(join(ctx.universeRoot, `elan-app-rel-s${ctx.seed}-${ctx.engine}-`));
      try {
        // 3. mission PASS + injected FAIL receipt on a 16GB single-machine test universe
        const passEnv = prepareMissionEnv(root, 'mission-pass');
        const passCli = await simCli(
          [
            '--test',
            passEnv.stateDir,
            '--config-dir',
            passEnv.cfgDir,
            'elan',
            'run',
            'mission',
            '--goal',
            'README 요약 한 줄',
            '--done-when',
            'probe:evidence-row',
            '--json',
          ],
          { allowPaths: [['elan', 'run']], stateRoot: passEnv.stateDir, configRoot: passEnv.cfgDir },
        );
        const passReceipt = JSON.parse(passCli.stdout.trim().split('\n').pop() ?? '{}') as {
          verdict?: string;
          template?: string;
          cleanse?: { residue?: unknown[] };
        };
        if (
          passCli.exitCode !== 0 ||
          passReceipt.verdict !== 'done' ||
          passReceipt.template !== 'mission' ||
          (passReceipt.cleanse?.residue?.length ?? 1) !== 0
        ) {
          return {
            ok: false,
            reason: 'mission-pass-failed',
            diff: `exit=${passCli.exitCode} receipt=${passCli.stdout} stderr=${passCli.stderr}`,
          };
        }

        const failEnv = prepareMissionEnv(root, 'mission-fail', {
          target: 'organ',
          reason: 'injected fault: mission shell aborted in test universe',
        });
        const failCli = await simCli(
          [
            '--test',
            failEnv.stateDir,
            '--config-dir',
            failEnv.cfgDir,
            'elan',
            'run',
            'mission',
            '--goal',
            'README 요약 한 줄',
            '--done-when',
            'probe:evidence-row',
            '--json',
          ],
          { allowPaths: [['elan', 'run']], stateRoot: failEnv.stateDir, configRoot: failEnv.cfgDir },
        );
        const failReceipt = JSON.parse(failCli.stdout.trim().split('\n').pop() ?? '{}') as {
          verdict?: string;
          template?: string;
          reason?: string;
        };
        if (
          failCli.exitCode === 0 ||
          failReceipt.verdict !== 'failed' ||
          !failReceipt.reason?.includes('injected fault')
        ) {
          return {
            ok: false,
            reason: 'mission-fault-missing-reason',
            diff: `exit=${failCli.exitCode} receipt=${failCli.stdout} stderr=${failCli.stderr}`,
          };
        }

        // 4. Out-of-bounds input edge (E1): unknown template refuses cleanly with permanent no-template reason.
        const oobEnv = prepareMissionEnv(root, 'oob');
        const oobCli = await simCli(
          [
            '--test',
            oobEnv.stateDir,
            '--config-dir',
            oobEnv.cfgDir,
            'elan',
            'run',
            'nonexistent-template-edge',
            '--goal',
            'oob boundary',
            '--done-when',
            'probe:evidence-row',
            '--json',
          ],
          { allowPaths: [['elan', 'run']], stateRoot: oobEnv.stateDir, configRoot: oobEnv.cfgDir },
        );
        const oobReceipt = JSON.parse(oobCli.stdout.trim().split('\n').pop() ?? '{}') as {
          verdict?: string;
          reason?: string;
        };
        if (
          oobCli.exitCode !== 1 ||
          oobReceipt.verdict !== 'failed' ||
          !oobReceipt.reason?.includes('no template nonexistent-template-edge')
        ) {
          return {
            ok: false,
            reason: 'oob-edge-mismatch',
            diff: `exit=${oobCli.exitCode} receipt=${oobCli.stdout} stderr=${oobCli.stderr}`,
          };
        }

        // 5. Read single-machine 16GB desktop budget policy from SSOT YAML.
        const memBudget = parse(
          readFileSync(join(REPO_ROOT, 'graphs/policies/desktop-mem-budget.yaml'), 'utf8'),
        ) as { desktop_mem_budget?: { target_mb?: number; els_cap_mb?: number } };
        if (
          memBudget.desktop_mem_budget?.target_mb !== 500 ||
          memBudget.desktop_mem_budget?.els_cap_mb !== 50
        ) {
          return {
            ok: false,
            reason: 'mem-budget-policy-mismatch',
            diff: JSON.stringify(memBudget),
          };
        }

        ctx.recorder.event('elan.run.applications-in-release', {
          landRepairOk: true,
          hqMoverOk: true,
          missionVerdict: passReceipt.verdict,
          missionFaultReason: failReceipt.reason,
          oobReason: oobReceipt.reason,
          targetMb: memBudget.desktop_mem_budget.target_mb,
          machineRamMb: SIM_HOST_16GB.totalRamMb,
        });
        ctx.recorder.event('simkit.metric', {
          name: 'elan_applications_in_release_verified',
          value: 1,
        });
        return {
          ok: true,
          reason: 'land-repair-task, hq-mover, and mission verify PASS/FAIL receipts under 16GB policy and refuse out-of-bounds template input',
        };
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
