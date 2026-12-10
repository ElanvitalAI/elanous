// OP-ELAN-SURFACES-ONE-SELF-1 — Real-entrypoint baseline probe (no production changes).
// Drives real `recordIntake` (`src/kit/cos-capacity/live.ts`) + real `bin/elanous.mjs` (`simCli` with temp `--config-dir`)
// for identical crown utterances across three surfaces (Claude / desktop chat / Telegram) and out-of-condition inputs.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { readIntake, recordIntake } from '../../../kit/cos-capacity/live.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

export interface SurfaceBaselineVerdict {
  readonly cell: 'OP-ELAN-SURFACES-ONE-SELF-1';
  readonly scopeStopIfProdRequired: '범위 밖';
  readonly seed: number;
  readonly crownSurfaceCount: number;
  readonly crownLedgerRowCount: number;
  readonly crownReportTargetSurfaces: readonly string[];
  readonly missingOpSubcommands: readonly string[];
  readonly c1Verdict: 'red' | 'green';
  readonly e1OutOfConditionUnchanged: boolean;
  readonly e1Verdict: 'green' | 'red';
  readonly routineRow: {
    readonly decision: string;
    readonly grade: string;
    readonly owner: string | null;
    readonly forwardedFrom: string;
    readonly reason: string;
  } | null;
  readonly purposeExitCode: number;
}

const SURFACE_SENDERS = [
  { surface: 'claude', sender: 'CLAUDE-OP', idPrefix: 'claude' },
  { surface: 'desktop-chat', sender: 'DESKTOP-OP', idPrefix: 'desktop' },
  { surface: 'telegram', sender: 'TG-OP', idPrefix: 'tg' },
] as const;

const REQUIRED_OP_SUBCOMMANDS = ['inbox', 'brief', 'prescribe', 'directive'] as const;

export async function probeSurfacesBaseline(
  configDir: string,
  seed: number,
): Promise<SurfaceBaselineVerdict> {
  mkdirSync(configDir, { recursive: true });
  const baseAt = Date.parse('2026-12-09T12:00:00Z') + seed * 60_000;
  const utterance = `crown-e3-seed-${seed}: 배포 동결 해제하고 C1 착지 우선 진행하라`;

  for (let i = 0; i < SURFACE_SENDERS.length; i += 1) {
    const entry = SURFACE_SENDERS[i]!;
    recordIntake(configDir, {
      id: `${entry.idPrefix}-s${seed}-${i}`,
      at: baseAt + i * 10_000,
      source: 'surface',
      sender: entry.sender,
      kind: 'crown-directive',
      msg_id: `${entry.idPrefix}-msg-s${seed}`,
      body: utterance,
    });
  }

  const routine = recordIntake(configDir, {
    id: `routine-s${seed}`,
    at: baseAt + 40_000,
    source: 'mail',
    sender: 'TRAIN-MANAGER',
    stage: 'lands_per_hour',
    kind: 'info',
    msg_id: `tm-routine-s${seed}`,
    body: `routine train status s${seed}`,
  });

  const ledgerRows = readIntake(configDir);
  const crownRows = ledgerRows.filter((row) => row.grade === 'crown');
  const reportTargets = Array.from(
    new Set(
      crownRows.flatMap((row) => {
        const extra = (row as { reportSurfaces?: unknown }).reportSurfaces;
        return Array.isArray(extra) ? extra.filter((v): v is string => typeof v === 'string') : [];
      }),
    ),
  );

  const cliOpts = {
    mode: 'spawn' as const,
    stateRoot: configDir,
    configRoot: configDir,
    allowPaths: [['op']] as const,
    timeoutMs: 30_000, // 출처: 내부 문서 `ELAN-COORDINATOR` · CLI 실측 2s (여유 상한)
  };
  const opHelp = await simCli(['--config-dir', configDir, 'op', '--help'], cliOpts);
  const missingOpSubcommands: string[] = [];
  for (const sub of REQUIRED_OP_SUBCOMMANDS) {
    const res = await simCli(['--config-dir', configDir, 'op', sub, '--json'], cliOpts);
    const listedInHelp = new RegExp(`^\\s+${sub}\\b`, 'm').test(opHelp.stdout);
    if (res.exitCode !== 0 || !listedInHelp) missingOpSubcommands.push(sub);
  }
  const purposeRes = await simCli(
    ['--config-dir', configDir, 'op', 'purpose', '--seat', 'OP', '--json'],
    cliOpts,
  );
  const purposeOk = purposeRes.exitCode === 0 && purposeRes.stdout.includes('"facts"');

  const routineRow = routine
    ? {
        decision: routine.decision,
        grade: routine.grade,
        owner: routine.owner,
        forwardedFrom: routine['forwarded-from'],
        reason: routine.reason,
      }
    : null;
  const e1OutOfConditionUnchanged = Boolean(
    purposeOk &&
      routineRow &&
      routineRow.decision === 'direct' &&
      routineRow.grade === 'info' &&
      routineRow.owner === 'TRAIN-MANAGER' &&
      routineRow.forwardedFrom === 'OP' &&
      routineRow.reason === 'over-budget',
  );
  const c1Satisfied =
    crownRows.length === 1 &&
    reportTargets.length === SURFACE_SENDERS.length &&
    missingOpSubcommands.length === 0;

  return {
    cell: 'OP-ELAN-SURFACES-ONE-SELF-1',
    scopeStopIfProdRequired: '범위 밖',
    seed,
    crownSurfaceCount: SURFACE_SENDERS.length,
    crownLedgerRowCount: crownRows.length,
    crownReportTargetSurfaces: reportTargets,
    missingOpSubcommands,
    c1Verdict: c1Satisfied ? 'green' : 'red',
    e1OutOfConditionUnchanged,
    e1Verdict: e1OutOfConditionUnchanged ? 'green' : 'red',
    routineRow,
    purposeExitCode: purposeRes.exitCode,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'OP-ELAN-SURFACES-ONE-SELF-BASELINE',
    title: 'Real-entrypoint baseline for repeated crown input across three surfaces and out-of-condition inputs',
    async run(ctx) {
      const configDir = join(ctx.universeRoot, `surfaces-baseline-s${ctx.seed}`);
      const verdict = await probeSurfacesBaseline(configDir, ctx.seed);
      ctx.recorder.event('op-elan-surfaces-one-self.baseline', { ...verdict });
      if (verdict.c1Verdict === 'green' && verdict.e1Verdict === 'green') return { ok: true };
      return {
        ok: false,
        reason: 'baseline-red',
        diff: `origin/main baseline red (범위 밖 if prod edits required): crownRows=${verdict.crownLedgerRowCount} reportTargets=${verdict.crownReportTargetSurfaces.length} missingOp=[${verdict.missingOpSubcommands.join(',')}] e1=${verdict.e1Verdict}`,
      };
    },
  },
];
