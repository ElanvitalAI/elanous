// ELAN-APPLICATIONS-IN-RELEASE-2 — hq-mover elan run halts at the R0/R0b approval card and fails with a reason under one injected fault with zero host writes
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const { publicKey } = generateKeyPairSync('ed25519');
const TEST_GUARDIAN_PUB_PEM = publicKey.export({ format: 'pem', type: 'spki' }).toString();
// Source: synthetic test-universe host matching src/cli/elan-run-hq-mover.test.ts:36.
const SIM_HOST = { hostname: 'sim-host', totalRamMb: 65_536, freeRamMb: 65_536, cpus: 16, load1: 0 };
type SimHostSpec = { readonly hostname: string; readonly totalRamMb: number; readonly freeRamMb: number; readonly cpus: number; readonly load1: number };

interface HqMoverReceipt {
  verdict?: string;
  template?: string;
  steps?: number;
  reason?: string;
  needsApproval?: string[];
  cleanse?: { residue?: unknown[] };
}

function prepareHqMoverEnv(root: string, name: string, fault?: { target: 'organ' | 'judge'; reason: string } | null, host: SimHostSpec = SIM_HOST) {
  const stateDir = join(root, `${name}-state`);
  const cfgDir = join(root, `${name}-cfg`);
  const hostSentinelDir = join(root, `${name}-host-sentinel`);
  const hostWriteTarget = join(hostSentinelDir, 'prod-hq-marker.json');
  mkdirSync(stateDir, { recursive: true });
  mkdirSync(cfgDir, { recursive: true });
  mkdirSync(hostSentinelDir, { recursive: true });
  writeFileSync(
    join(cfgDir, 'elan-test-sim.json'),
    JSON.stringify({
      locations: {
        from: 'cloud-hq.sim.local',
        to: 'office-hq.sim.local',
        guardian: 'guardian@sim-host',
        guardian_public_key: TEST_GUARDIAN_PUB_PEM,
        train: join(stateDir, 'train.json'),
        gate: 'pregate@sim-host',
        prodWriteSentinel: hostWriteTarget,
      },
      host,
      summary: 'receipt: WRITE-FREEZE confirmed on sim · undo: rm -f WRITE-FREEZE',
      ...(fault ? { fault } : {}),
    }),
  );
  return { stateDir, cfgDir, hostSentinelDir, hostWriteTarget };
}

async function runHqMoverCli(env: { stateDir: string; cfgDir: string }, extraArgs: readonly string[]) {
  const res = await simCli(
    [
      '--test',
      env.stateDir,
      '--config-dir',
      env.cfgDir,
      'elan',
      'run',
      'hq-mover',
      '--goal',
      'handback: cloud HQ -> office HQ',
      '--done-when',
      'probe:step-receipt',
      ...extraArgs,
      '--json',
    ],
    { allowPaths: [['elan', 'run']], stateRoot: env.stateDir, configRoot: env.cfgDir },
  );
  const receipt = JSON.parse(res.stdout.trim().split('\n').pop() ?? '{}') as HqMoverReceipt;
  return { res, receipt };
}

const zeroHostWrites = (env: { hostWriteTarget: string; hostSentinelDir: string }): boolean =>
  !existsSync(env.hostWriteTarget) && readdirSync(env.hostSentinelDir).length === 0;

export async function runHqMoverScenario(ctx: SimWorldScenarioContext, host: SimHostSpec = SIM_HOST): Promise<SimWorldScenarioOutcome> {
      const root = mkdtempSync(join(ctx.universeRoot, `elan-hq-mover-s${ctx.seed}-${ctx.engine}-`));
      try {
        // 1. Without --approve: halts cleanly at R0/R0b approval card with steps=0 and zero host writes.
        const haltEnv = prepareHqMoverEnv(root, 'r0-halt', null, host);
        const haltRun = await runHqMoverCli(haltEnv, []);
        if (
          haltRun.res.exitCode !== 1 ||
          haltRun.receipt.verdict !== 'failed' ||
          haltRun.receipt.template !== 'hq-mover' ||
          haltRun.receipt.steps !== 0 ||
          !haltRun.receipt.needsApproval?.[0]?.includes('R0·R0b') ||
          !haltRun.receipt.reason?.includes('needs approval: R0·R0b') ||
          (haltRun.receipt.cleanse?.residue?.length ?? 1) !== 0 ||
          !zeroHostWrites(haltEnv)
        ) {
          return {
            ok: false,
            reason: 'r0-halt-mismatch',
            diff: `exit=${haltRun.res.exitCode} receipt=${haltRun.res.stdout} stderr=${haltRun.res.stderr}`,
          };
        }

        // 2. Approving ask-freeze advances 1 step and halts at R1~R3 approval card with zero host writes.
        const stepEnv = prepareHqMoverEnv(root, 'r1-halt', null, host);
        const stepRun = await runHqMoverCli(stepEnv, ['--approve', 'ask-freeze']);
        if (
          stepRun.res.exitCode !== 1 ||
          stepRun.receipt.verdict !== 'failed' ||
          stepRun.receipt.template !== 'hq-mover' ||
          stepRun.receipt.steps !== 1 ||
          !stepRun.receipt.needsApproval?.[0]?.includes('R1~R3') ||
          !stepRun.receipt.reason?.includes('needs approval: R1~R3') ||
          (stepRun.receipt.cleanse?.residue?.length ?? 1) !== 0 ||
          !zeroHostWrites(stepEnv)
        ) {
          return {
            ok: false,
            reason: 'r1-halt-mismatch',
            diff: `exit=${stepRun.res.exitCode} receipt=${stepRun.res.stdout} stderr=${stepRun.res.stderr}`,
          };
        }

        // 3. Injected organ fault after ask-freeze emits FAIL receipt carrying the exact fault reason and zero host writes.
        const faultReason = 'injected fault: hq-mover freeze step aborted in test universe';
        const faultEnv = prepareHqMoverEnv(root, 'fault', {
          target: 'organ',
          reason: faultReason,
        }, host);
        const faultRun = await runHqMoverCli(faultEnv, ['--approve', 'ask-freeze']);
        if (
          faultRun.res.exitCode !== 1 ||
          faultRun.receipt.verdict !== 'failed' ||
          faultRun.receipt.template !== 'hq-mover' ||
          !faultRun.receipt.reason?.includes(faultReason) ||
          faultRun.receipt.reason?.includes('needs approval') ||
          (faultRun.receipt.cleanse?.residue?.length ?? 1) !== 0 ||
          !zeroHostWrites(faultEnv)
        ) {
          return {
            ok: false,
            reason: 'fault-fail-mismatch',
            diff: `exit=${faultRun.res.exitCode} receipt=${faultRun.res.stdout} stderr=${faultRun.res.stderr}`,
          };
        }

        ctx.recorder.event('elan.run.hq-mover', {
          r0Steps: haltRun.receipt.steps,
          r0Approval: haltRun.receipt.needsApproval?.[0] ?? null,
          r1Steps: stepRun.receipt.steps,
          r1Approval: stepRun.receipt.needsApproval?.[0] ?? null,
          faultReason: faultRun.receipt.reason,
          hostRamMb: host.totalRamMb,
          zeroHostWrites: true,
        });
        ctx.recorder.event('simkit.metric', {
          name: 'elan_hq_mover_sim_verified',
          value: 1,
        });
        return { ok: true };
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ELAN-APPLICATIONS-IN-RELEASE-HQ-MOVER',
    title: 'hq-mover elan run halts at the R0/R0b approval card and never writes to production',
    run: ctx => runHqMoverScenario(ctx),
  },
];
