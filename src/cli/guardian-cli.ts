import type { Command } from 'commander';
import type { Database } from 'bun:sqlite';
import type { GuardianPlan } from '../domains/guardian-tick.js';
import { getUserConfig } from '../user-config/reader.js';
import { writeStdoutJson } from './stdout-json.js';
import { registerHostChangeCommands } from '../resource-ledger/host-change-cli.js';

// Domain modules (schedules.db · schedule-runner → node-cron) load lazily inside the actions,
// so registering `guardian` adds no static dependency to the CLI boot path.
async function guardianPlan(): Promise<{ db: Database; plan: GuardianPlan }> {
  const { listSchedules, openSchedulesDb } = await import('../domains/schedule-registry.js');
  const db = openSchedulesDb();
  try {
    return { db, plan: { jobs: listSchedules(db) } };
  } catch (error) {
    db.close();
    throw error;
  }
}

export function registerGuardianCommands(program: Command, leverPorts?: {
  stateRoot: string;
  now: Date;
  resolve: typeof import('../kit/elan-organ/guardian-levers.js').liveGuardianLever;
  output(line: string, ok: boolean): void;
}): void {
  const guardian = program.command('guardian').description('크론 수호자 그림자 관측(기존 크론·알림 무변경)');
  guardian.command('maint-window').description('Manage the Guardian maintenance rotation')
    .command('apply').description('Enable the two-hour maintenance rotation')
    .requiredOption('--duration <duration>', 'Window duration (2h)')
    .action(async ({ duration }: { duration: string }) => {
      const { effectiveInstanceRoot } = await import('../instance/resolve.js');
      const { applyMaintWindowLive } = await import('../kit/maint-window/live.js');
      const receipt = applyMaintWindowLive(effectiveInstanceRoot(), duration);
      await writeStdoutJson(JSON.stringify(receipt) + '\n');
      if (receipt.status === 'apply-failed') process.exitCode = 1;
    });
  guardian.command('doctor-shadow')
    .description('기록된 admit-starved 진료 요청을 재평가 처방으로 기록(집행 없음)')
    .requiredOption('--run <runId>', '진료 요청이 기록된 런')
    .option('--json', 'JSON 출력')
    .action(async (opts: { run: string; json?: boolean }) => {
      const { recordShadowDoctorReevaluation } = await import('../self-implement/doctor-visit.js');
      const result = recordShadowDoctorReevaluation(opts.run);
      if (opts.json) await writeStdoutJson(JSON.stringify(result) + '\n');
      else console.log(`doctor shadow: runId=${opts.run} status=${result.status} rx=${result.rx ?? 'none'} outcome=${result.outcome ?? 'none'} executed=0`);
    });
  guardian.command('grok-expiry').description('현재 호스트 Grok 구독 만료 시각과 4시간 경보 상태 출력')
    .action(async () => {
      const { readGrokSubscriptionExpiry } = await import('../grok/credential.js');
      const { grokExpiryAlertLine, grokExpiryStatusLine } = await import('../domains/guardian-tick.js');
      const now = new Date();
      const expiresAt = readGrokSubscriptionExpiry();
      console.log(grokExpiryStatusLine({ now, expiresAt }));
      const alert = grokExpiryAlertLine({ now, expiresAt });
      if (alert) console.log(alert);
    });
  guardian.command('tick').description('현재 시각에 발화했을 잡을 관측(잡은 실행하지 않음)')
    .action(async () => {
      const { guardianTick } = await import('../domains/guardian-tick.js');
      const { db, plan } = await guardianPlan();
      try {
        const cfg = getUserConfig();
        // Live activation (and crontab retirement) is a separate operational change.
        if (cfg.guardian?.mode === 'live') throw new Error('guardian live activation is outside GUARD-ONE-a');
        // The shadow observation is for the tick's entry time, however long the GC's evidence collection takes.
        const tickAt = new Date();
        // Local orphan GC is separate from the guardian's shadow-only schedule execution.
        const orphanGc = cfg.guardian?.orphanGc ?? 'shadow';
        try {
          // off never loads the collector, so no ps snapshot is taken.
          if (orphanGc !== 'off') {
            // Loading the collector is inside the guard too: a GC that cannot even load only observes.
            const { runMachineHeartbeat } = await import('../ops/machine-heartbeat.js');
            await runMachineHeartbeat(plan.jobs.filter((job): job is typeof job & { command: string; cron: string } =>
              job.source === 'crontab' && job.run_via === 'crontab' && !!job.enabled
              && typeof job.command === 'string' && typeof job.cron === 'string')
              .map(job => ({ command: job.command, cron: job.cron })), { timeZone: plan.timeZone, mode: orphanGc });
          } else {
            // Still one decision line per tick, so «switched off» is distinguishable from «tick never ran».
            const { debug } = await import('../debug/log.js');
            debug.log('ops.orphan-cli', 'decision', { mode: 'off', candidates: 0, collected: 0, alreadyEvidenced: 0, killed: 0 });
          }
        } catch (error) {
          // The logger import is inside the guard as well: if it is the failing module, the shadow tick still runs.
          try {
            const { debug } = await import('../debug/log.js');
            debug.log('ops.orphan-cli', 'observation-failed', { error: String(error) });
          } catch { /* guardian shadow still runs */ }
        }
        const result = await guardianTick(tickAt, plan, { config: cfg,
          doctorShadow: async () => { (await import('../self-implement/doctor-visit.js')).recordPendingShadowDoctorReevaluations(); },
        });
        await writeStdoutJson(JSON.stringify(result, null, 2) + '\n');
      } finally { db.close(); }
    });
  // HOST-CHANGE-RECORD (대표 12-06 18:0x): machine changes in the guardian's namespace — the same actions as `eln world host record ·
  // changes · react · reconcile` (src/resource-ledger/host-change-cli.ts · its domain modules load lazily inside each action).
  const vm = guardian.command('vm').description('Machine change ledger: record (any machine · any person/agent) · changes · react · reconcile');
  registerHostChangeCommands(vm, { reconcile: true });
  // GUARDIAN-ACT-BODY (대표 12-17 20:4x): one pull of a guardian act door (coordinator-authority.yaml organs.guardian) — the mail door
  // `lever:<id>` (doors/guardian-levers.yaml) runs this · undo snapshot first · hourly cap · refusal memory · immediate verify read
  guardian.command('lever').description('수호자 지렛대 한 번 당김 — rail-downgrade-guard · review-bin-supply (undo 먼저 · 시간당 상한) · Pod 풀은 pod-pool-plan(observe)')
    .argument('<id>', 'lever id (coordinator-authority.yaml organs.guardian.decisions)')
    .option('--arg <value>', 'lever argument (review-bin-supply: the reviewer)')
    .option('--from <address>', 'who asked (the mail sender)')
    .option('--msg <id>', 'the mail id that asked')
    .option('--reason <text>', 'why (the mail line)')
    .option('--json', 'JSON 출력')
    .action(async (id: string, opts: { arg?: string; from?: string; msg?: string; reason?: string; json?: boolean }) => {
      const g = await import('../kit/elan-organ/guardian-levers.js');
      const { elanousStateRoot } = await import('../autopilot/state-paths.js');
      const stateRoot = leverPorts?.stateRoot ?? elanousStateRoot();
      const now = leverPorts?.now ?? new Date();
      const why = `${opts.msg ? `msg:${opts.msg} ` : ''}${opts.from ?? 'manual'}: ${opts.reason ?? ''}`.trim();
      let lever: import('../kit/elan-organ/guardian-levers.js').GuardianLever | null = null;
      let refused: string | null = null;
      try { lever = (leverPorts?.resolve ?? g.liveGuardianLever)(id, opts.arg ?? null, why, now, stateRoot); } catch (e) { refused = e instanceof Error ? e.message : String(e); }
      const r = refused ? { lever: id, ok: false, why: refused, undo: null, row: null, verify: null } : g.pullGuardianLever({ stateRoot, id, lever, now, why });
      const line = g.guardianPullLine(r);
      if (leverPorts) return leverPorts.output(line, r.ok);
      if (opts.json) await writeStdoutJson(JSON.stringify(r) + '\n');
      else console.log(line);
      if (!r.ok) { console.error(line); process.exitCode = 1; }
    });
  // #47535 r1d: the undo door of a guardian lever pull — the undo file the pull wrote (eln guardian lever … prints it)
  guardian.command('lever-undo').description('수호자 지렛대 되돌림 — 당김이 남긴 undo 파일로(review-bin-supply = 잠금 안 applied 기록만 · 없으면 거절)')
    .argument('<undo-file>', 'the undo file a pull wrote (<state>/elan/organs/guardian/undo/<lever>-…-snapshot.json)')
    .action(async (file: string) => {
      const g = await import('../kit/elan-organ/guardian-levers.js');
      const { elanousStateRoot } = await import('../autopilot/state-paths.js');
      const stateRoot = elanousStateRoot();
      const pg = await import('../kit/elan-organ/guardian-pod-pool-gate.js');
      const { userConfigPath } = await import('../user-config/path.js');
      const r = g.undoGuardianPull(file, { mix: () => g.liveReviewMixPorts(stateRoot), gate: () => pg.livePoolGatePorts(stateRoot, userConfigPath()) });
      console.log(`${r.ok ? '■ 되돌림' : '✗ 되돌림 거절'} — ${r.why}`);
      if (!r.ok) process.exitCode = 1;
    });
  // #47535 r1f (OP scope cut): the Pod pool is observe-only — measured and proposed, never written
  guardian.command('pod-pool-plan').description('하니스 Pod 풀 제안(observe · 쓰기 없음) — 역압·대기 깊이·상한 범위로 한 줄')
    .action(async () => {
      const g = await import('../kit/elan-organ/guardian-levers.js');
      const r = g.podPoolProposal(g.livePodPoolPorts(), g.loadGuardianLeverPolicy().podPool);
      console.log(r.why);
    });
  guardian.command('compare').description('하루의 예정 발화와 기록된 실제 발화 비교')
    .requiredOption('--day <YYYY-MM-DD>', '비교할 달력 날짜')
    .option('--json', 'JSON 출력')
    .action(async (opts: { day: string; json?: boolean }) => {
      const { guardianShadowDay } = await import('../domains/guardian-tick.js');
      const { db, plan } = await guardianPlan();
      try {
        const result = guardianShadowDay(opts.day, { db, plan });
        if (opts.json) await writeStdoutJson(JSON.stringify(result, null, 2) + '\n');
        else {
          console.log(`guardian ${result.day}: ${result.same ? 'same' : 'diff'} (현재 레지스트리 cron·활성 기준 재계산 · alertsActual=null: 발송 수 미측정)`);
          for (const row of result.jobs) console.log(`  ${row.job}: would=${row.would} actual=${row.actual} alertsActual=${row.alertsActual ?? '미측정'}`);
        }
      } finally { db.close(); }
    });
}
