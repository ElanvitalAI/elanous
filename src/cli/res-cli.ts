import { join } from 'node:path';
// RES-POLICY-GUARDIAN — `eln res …`: the RES kingdom's policy, guardian patrol, shadow comparison and judgment capsule.
//   res policy show|check   — the single policy every seat/tool reads; in-policy = no RES approval (`res.policy allowed {rule}`)
//                             `check --actual <v> --actor <who>` = a decision point records the pair (guardian ⊕ actual) itself
//   res patrol [--dry-run|--shadow-cards] — one guardian patrol tick (graphs/ops/res-patrol.yaml runs it every 5 minutes);
//                             --shadow-cards = no actions, findings card every 30 min + Federation Board row
//   res shadow record       — the RES tab records its actual call; the guardian's «would» is written next to it
//   res shadow-report       — agreement %, disagreements (LOOP-AGENTS §2 rule 10)
//   res capsule "<q>"       — dormant RES: a one-question judgment brief (policy ⊕ lease ledger), optionally spawned
// Domain modules load inside the actions so registering `res` adds nothing to the CLI boot path.
import type { Command } from 'commander';
import type { ResAction } from '../res-policy/policy.js';
import { writeStdoutJson } from './stdout-json.js';

const ACTIONS = ['test', 'pregate', 'vm-start', 'vm-stop', 'vm-keep-on'] as const;
type ActionKind = typeof ACTIONS[number];

interface ActionOpts { action: string; host: string; universe?: string; inflight?: string; idleMinutes?: string; pressure?: boolean; spentUsd?: string; excludePid?: string }

const VERDICTS = ['allow', 'deny', 'ask'] as const;

/** Decision-point form: live context (heartbeats · inflight minus the caller's own lock · patrol idleSince) ⊕ explicit flags. */
async function contextActionFromOpts(opts: ActionOpts): Promise<{ action: ResAction; policy: import('../res-policy/policy.js').ResPolicy }> {
  const kind = opts.action as ActionKind;
  if (!ACTIONS.includes(kind)) throw new Error(`--action must be one of ${ACTIONS.join('|')}`);
  const host = opts.host.trim();
  if (!host) throw new Error('--host is required');
  const num = (value: string | undefined, name: string): number | undefined => {
    if (value === undefined) return undefined;
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0) throw new Error(`${name} must be a non-negative number`);
    return n;
  };
  const excludePid = num(opts.excludePid, '--exclude-pid');
  const { contextAction, liveShadowContext } = await import('../res-policy/auto-record.js');
  const ctx = await liveShadowContext(excludePid !== undefined ? { excludePid } : {});
  const inflight = num(opts.inflight, '--inflight');
  const idleMinutes = num(opts.idleMinutes, '--idle-minutes');
  const spent = num(opts.spentUsd, '--spent-usd');
  const action = contextAction(kind, host, ctx, { ...(opts.universe === 'ops' ? { universe: 'ops' as const } : {}),
    ...(inflight !== undefined ? { inflight } : {}), ...(idleMinutes !== undefined ? { idleMinutes } : {}),
    ...(opts.pressure ? { pressure: true } : {}), ...(spent !== undefined ? { spentTodayUsd: spent } : {}) });
  return { action, policy: ctx.policy };
}

/** CLI flags → ResAction. `inflight` defaults to the live RES inflight count for the host. */
export function actionFromOpts(opts: ActionOpts, liveInflight: () => Record<string, number>): ResAction {
  const kind = opts.action as ActionKind;
  if (!ACTIONS.includes(kind)) throw new Error(`--action must be one of ${ACTIONS.join('|')}`);
  const host = opts.host.trim();
  if (!host) throw new Error('--host is required');
  const int = (value: string | undefined, name: string): number | undefined => {
    if (value === undefined) return undefined;
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0) throw new Error(`${name} must be a non-negative number`);
    return n;
  };
  if (kind === 'test') return { kind, host, universe: opts.universe === 'ops' ? 'ops' : 'test' };
  if (kind === 'pregate') {
    const byHost = liveInflight();
    return { kind, host, inflight: int(opts.inflight, '--inflight') ?? byHost[host] ?? 0, inflightByHost: byHost };
  }
  if (kind === 'vm-start') return { kind, host, pressure: opts.pressure === true, spentTodayUsd: int(opts.spentUsd, '--spent-usd') ?? 0 };
  if (kind === 'vm-stop') return { kind, host, idleMinutes: int(opts.idleMinutes, '--idle-minutes') ?? 0 };
  return { kind, host };
}

function actionOptions(cmd: Command): Command {
  return cmd
    .requiredOption('--action <kind>', ACTIONS.join('|'))
    .requiredOption('--host <host>', 'target host')
    .option('--universe <u>', 'test (default) | ops — for --action test')
    .option('--inflight <n>', 'pregate runs in flight on the host (default: live RES inflight locks)')
    .option('--idle-minutes <n>', 'for vm-stop')
    .option('--pressure', 'for vm-start: local hosts are saturated')
    .option('--spent-usd <n>', 'for vm-start: cloud spend so far today')
    .option('--exclude-pid <pid>', "pregate: don't count this pid's own inflight lock (the caller already holds its slot)");
}

async function liveInflightFn(): Promise<() => Record<string, number>> {
  const { defaultPatrolRunDeps, pregateInflight } = await import('../res-policy/patrol-run.js');
  const deps = defaultPatrolRunDeps();
  return () => pregateInflight(deps.inflightDir(), deps.alive);
}

export function registerResCommands(program: Command): void {
  const res = program.command('res').description('RES 왕국 — 정책(단일 원본) · 수호자 순찰 · 그림자 비교 · 판단 캡슐');

  res.command('backup').description('Offsite database backup receipts')
    .command('status <database>').description('Show the latest verified backup and restore rehearsal')
    .action(async (database: string) => {
      if (database !== 'members') { console.error('unsupported backup database'); process.exitCode = 2; return; }
      const { readFileSync } = await import('node:fs');
      const { join } = await import('node:path');
      const { nexusRootDir } = await import('../nexus/paths.js');
      const { APP_DB_BACKUP_SNAPSHOT_MS } = await import('../nexus/apps/app-db-backup.js');
      let receipt: { state?: string; reason?: string; latestBackupAt?: string; rowsVerified?: number };
      try { receipt = JSON.parse(readFileSync(join(nexusRootDir(), 'members', 'offsite-backup-status.json'), 'utf8')); }
      catch { receipt = { state: 'unhealthy', reason: 'backup-not-yet-verified' }; }
      const age = receipt.latestBackupAt ? Date.now() - Date.parse(receipt.latestBackupAt) : Infinity;
      const fresh = receipt.state === 'healthy' && Number.isFinite(age) && age >= 0 && age <= APP_DB_BACKUP_SNAPSHOT_MS;
      const result = { database, state: fresh ? 'healthy' : 'unhealthy',
        reason: fresh ? receipt.reason : receipt.state === 'healthy' ? 'backup-stale' : receipt.reason,
        ...(receipt.latestBackupAt ? { latestBackupAt: receipt.latestBackupAt } : {}),
        ...(fresh ? { rowsVerified: receipt.rowsVerified } : {}),
        nextAction: fresh ? 'continue-daily-backup' : 'check-remote-store-and-backup-key' };
      await writeStdoutJson(JSON.stringify(result) + '\n');
      if (!fresh) process.exitCode = 1;
    });

  const policy = res.command('policy').description('RES 자원 정책');
  policy.command('show').description('유효 정책(코드 기본값 ⊕ 설정 res.policy) 출력')
    .option('--json', 'JSON 출력')
    .action(async (opts: { json?: boolean }) => {
      const { resolveResPolicy } = await import('../res-policy/policy.js');
      const { getUserConfig } = await import('../user-config/reader.js');
      const cfg = getUserConfig().res;
      const effective = resolveResPolicy(cfg);
      if (opts.json) await writeStdoutJson(JSON.stringify({ mode: cfg?.mode ?? 'shadow', dormant: cfg?.dormant === true, policy: effective }, null, 2) + '\n');
      else {
        console.log(`res policy ${effective.version} · mode=${cfg?.mode ?? 'shadow'} · dormant=${cfg?.dormant === true}`);
        console.log(`  pre-approved test hosts: ${effective.preApprovedTestHosts.join(' ')} · forbidden: ${effective.forbiddenTestHosts.join(' ')}`);
        console.log(`  cloud: ${effective.cloudHosts.join(' ')} · budget $${effective.vm.dailyBudgetUsd}/day · start at local load1 ≥ ${effective.vm.startWhenLocalLoad1} · stop after ${effective.vm.stopAfterIdleMinutes}m idle`);
        console.log(`  pregate slots: default ${effective.defaultPregateSlots} ${JSON.stringify(effective.pregateSlots)}`);
        console.log(`  load1 warn ${effective.load.warnLoad1} / critical ${effective.load.criticalLoad1} · free mem ≥ ${effective.load.minMemoryAvailablePercent}% · bun ≤ ${effective.load.maxBunPerLivePane}× live panes · TUI chain > ${effective.load.maxTuiProcessesPerSession} / ${Math.round(effective.load.maxBunRssMb / 1024)} GB`);
      }
    });
  actionOptions(policy.command('check').description('행동이 정책 안인지 판정(allow=0 · ask=3 · deny=4) — 정책 안이면 RES 에 묻지 않는다'))
    .option('--actual <verdict>', 'allow | deny | ask — 결정 지점이 실제로 내린 판정: 수호자 판정과 짝(pairId)으로 그림자 기록')
    .option('--actor <who>', '실제 판정 주체(pregate.py · hosts-cli …) — --actual 과 함께', 'res-tab')
    .option('--ref <ref>', '근거(head · 우편 번호 등)')
    .option('--json', 'JSON 출력')
    .action(async (opts: ActionOpts & { json?: boolean; actual?: string; actor: string; ref?: string }) => {
      if (opts.actual !== undefined) {
        if (!(VERDICTS as readonly string[]).includes(opts.actual)) { console.error('res policy check: --actual must be allow|deny|ask'); process.exitCode = 2; return; }
        const { writeShadowPair } = await import('../res-policy/auto-record.js');
        const { logResDecision } = await import('../res-policy/policy.js');
        let built: Awaited<ReturnType<typeof contextActionFromOpts>>;
        try { built = await contextActionFromOpts(opts); }
        catch (error) { console.error(`res policy check: ${error instanceof Error ? error.message : String(error)}`); process.exitCode = 2; return; }
        const pair = writeShadowPair({ action: built.action, actual: opts.actual as 'allow' | 'deny' | 'ask', actor: opts.actor, ...(opts.ref ? { ref: opts.ref } : {}) }, built.policy);
        logResDecision(built.action, pair.guardian, { via: 'cli', actor: opts.actor, actual: opts.actual, pairId: pair.pairId });
        if (opts.json) await writeStdoutJson(JSON.stringify({ action: built.action, ...pair.guardian, actual: opts.actual, agree: pair.agree, pairId: pair.pairId }) + '\n');
        else console.log(`res shadow ${pair.agree ? 'agree' : 'DISAGREE'} · ${built.action.kind} ${built.action.host}: actual=${opts.actual} (${opts.actor}) guardian=${pair.guardian.verdict} (${pair.guardian.rule}) · pair ${pair.pairId}`);
        process.exitCode = pair.guardian.verdict === 'allow' ? 0 : pair.guardian.verdict === 'ask' ? 3 : 4;
        return;
      }
      const { decideResAction, logResDecision, resolveResPolicy } = await import('../res-policy/policy.js');
      const { getUserConfig } = await import('../user-config/reader.js');
      const { recordResDecision } = await import('../resource-ledger/resource-ledger.js');
      const effective = resolveResPolicy(getUserConfig().res);
      let action: ResAction;
      try { action = actionFromOpts(opts, await liveInflightFn()); }
      catch (error) { console.error(`res policy check: ${error instanceof Error ? error.message : String(error)}`); process.exitCode = 2; return; }
      const decision = decideResAction(effective, action);
      logResDecision(action, decision, { via: 'cli' });
      try {
        recordResDecision({ source: 'guardian', action: action.kind, host: action.host, decision: decision.verdict, rule: decision.rule,
          policyVersion: effective.version, ref: 'policy-check' });
      } catch { /* the verdict stands even if the ledger is unwritable */ }
      if (opts.json) await writeStdoutJson(JSON.stringify({ action, ...decision }) + '\n');
      else console.log(`res.policy ${decision.verdict === 'allow' ? 'allowed' : decision.verdict === 'deny' ? 'denied' : 'ask'} ${decision.rule} — ${decision.detail}${decision.alternatives?.length ? ` · alternatives: ${decision.alternatives.join(' ')}` : ''}`);
      process.exitCode = decision.verdict === 'allow' ? 0 : decision.verdict === 'ask' ? 3 : 4;
    });

  res.command('patrol').description('수호자 순찰 한 틱(체인·부하·메모리·자격·pregate 슬롯·VM 압력) — 정책 밖은 «[수호자 · RES]» 카드')
    .option('--dry-run', '판정만 — 거두기·VM·카드·상태 기록 없음')
    .option('--shadow-cards', '그림자 + 카드: 거두기·VM 행동 0 · 정책 밖 발견은 30분 묶음 카드(RES · 휴면이면 OP) + Federation Board 줄')
    .option('--json', 'JSON 출력')
    .action(async (opts: { dryRun?: boolean; shadowCards?: boolean; json?: boolean }) => {
      if (opts.dryRun && opts.shadowCards) { console.error('res patrol: --dry-run and --shadow-cards are exclusive'); process.exitCode = 2; return; }
      const { defaultPatrolRunDeps, runResPatrolWith } = await import('../res-policy/patrol-run.js');
      const { beatSafe } = await import('../kit/heartbeat/index.js');
      let result: Awaited<ReturnType<typeof runResPatrolWith>>;
      try { result = await runResPatrolWith(defaultPatrolRunDeps(), { dryRun: opts.dryRun === true, shadowCards: opts.shadowCards === true }); }
      catch (error) {
        // WATCHER-HEARTBEAT — a crashing patrol is BROKEN on the watchers board, not a silent /tmp line.
        if (!opts.dryRun) beatSafe({ name: 'res-patrol', saw: 0, everyMin: 5, err: error instanceof Error ? error.message : String(error) });
        throw error;
      }
      if (!opts.dryRun) beatSafe({ name: 'res-patrol', saw: result.findings.length, everyMin: 5, last: new Date().toISOString() });
      if (opts.json) await writeStdoutJson(JSON.stringify(result) + "\n");
      else {
        console.log(`res patrol ${result.outcome} · mode=${result.mode} · dormant=${result.dormant} · findings ${result.findings.length} (new ${result.fresh.length}, cleared ${result.cleared.length}) · reaped ${result.reaped.length} · vm ${result.vm.length} · card→${result.carded ?? '-'}${opts.dryRun ? ' · dry-run' : ''}${result.observeOnly ? ' · shadow-cards' : ''}${result.forcedShadow ? ` · forced shadow (${result.forcedShadow})` : ''}`);
        for (const finding of result.findings) console.log(`  ${result.fresh.includes(finding) ? 'NEW' : '   '} ${finding.severity} ${finding.rule} ${finding.subject}: ${finding.detail}`);
        for (const row of result.reaped) console.log(`  reap ${row.action} ${row.sessionId ?? '-'}: ${row.ok ? 'ok' : 'SKIP'} ${row.detail}`);
        for (const row of result.vm) console.log(`  vm ${row.action} ${row.host}: ${row.verdict} ${row.rule}${row.executed ? ' (executed)' : ''} — ${row.detail}`);
        for (const item of result.unmeasured) console.log(`  unmeasured: ${item}`);
      }
    });

  const shadow = res.command('shadow').description('그림자 — RES 탭 실제 판정과 수호자 «했을 판정» 짝 기록');
  actionOptions(shadow.command('record').description('RES 탭이 내린 판정을 기록(수호자 판정을 같은 pairId 로 옆에 기록)'))
    .requiredOption('--decision <verdict>', 'allow | deny | ask — RES 탭(또는 --actor)이 실제로 내린 판정')
    .option('--actor <who>', '실제 판정 주체(기본 res-tab)', 'res-tab')
    .option('--ref <ref>', '근거(우편 번호 등)')
    .option('--json', 'JSON 출력')
    .action(async (opts: ActionOpts & { decision: string; actor: string; ref?: string; json?: boolean }) => {
      if (!(VERDICTS as readonly string[]).includes(opts.decision)) { console.error('res shadow record: --decision must be allow|deny|ask'); process.exitCode = 2; return; }
      const { writeShadowPair } = await import('../res-policy/auto-record.js');
      let built: Awaited<ReturnType<typeof contextActionFromOpts>>;
      try { built = await contextActionFromOpts(opts); }
      catch (error) { console.error(`res shadow record: ${error instanceof Error ? error.message : String(error)}`); process.exitCode = 2; return; }
      const pair = writeShadowPair({ action: built.action, actual: opts.decision as 'allow' | 'deny' | 'ask', actor: opts.actor, ...(opts.ref ? { ref: opts.ref } : {}) }, built.policy);
      if (opts.json) await writeStdoutJson(JSON.stringify({ pairId: pair.pairId, agree: pair.agree, guardian: pair.guardian, res: opts.decision }) + '\n');
      else console.log(`res shadow ${pair.agree ? 'agree' : 'DISAGREE'} · ${built.action.kind} ${built.action.host}: res=${opts.decision} guardian=${pair.guardian.verdict} (${pair.guardian.rule}) · pair ${pair.pairId}`);
    });

  res.command('shadow-report').description('그림자 비교: 일치율 · 불일치 목록 · 표본(규칙 10)')
    .option('--hours <n>', '창(기본 24시간)', '24')
    .option('--accept-min-samples <n>', '수용 판정: 표본 ≥ n ∧ false-critical 0 ∧ missed-critical 0 ∧ 일치율 ≥ 80% → PASS(rc 0) · 아니면 FAIL(rc 1)')
    .option('--json', 'JSON 출력')
    .action(async (opts: { hours: string; acceptMinSamples?: string; json?: boolean }) => {
      const hours = Number(opts.hours);
      if (!Number.isFinite(hours) || hours <= 0) { console.error('res shadow-report: --hours must be positive'); process.exitCode = 2; return; }
      const minSamples = opts.acceptMinSamples === undefined ? undefined : Number(opts.acceptMinSamples);
      if (minSamples !== undefined && (!Number.isSafeInteger(minSamples) || minSamples < 1)) { console.error('res shadow-report: --accept-min-samples must be a positive integer'); process.exitCode = 2; return; }
      const { readResourceLedger } = await import('../resource-ledger/resource-ledger.js');
      const { formatShadowAcceptance, formatShadowReport, shadowAcceptance, shadowReport, shadowRows } = await import('../res-policy/shadow.js');
      const report = shadowReport(shadowRows(readResourceLedger()), new Date(Date.now() - hours * 3_600_000));
      const acceptance = minSamples === undefined ? null : shadowAcceptance(report, minSamples);
      if (opts.json) await writeStdoutJson(JSON.stringify(acceptance ? { ...report, acceptance } : report, null, 2) + '\n');
      else console.log(acceptance ? `${formatShadowReport(report)}\n${formatShadowAcceptance(acceptance)}` : formatShadowReport(report));
      if (acceptance && !acceptance.pass) process.exitCode = 1;
    });

  res.command('capsule <question>').description('RES 휴면 시 판단 캡슐 — 정책 ⊕ 임대 장부를 넣은 한 질문 브리프(--spawn 이면 미션으로 띄움)')
    .option('--spawn', '`eln mission run` 으로 서브에이전트를 띄운다')
    .option('--agent <agent>', 'codex | claude (기본 codex)', 'codex')
    .action(async (question: string, opts: { spawn?: boolean; agent: string }) => {
      const { mkdirSync, writeFileSync } = await import('node:fs');
      const { join } = await import('node:path');
      const { spawnElanousSync } = await import('../instance/spawn-elanous.js');
      const { effectiveInstanceRoot } = await import('../instance/resolve.js');
      const { readResourceLedger } = await import('../resource-ledger/resource-ledger.js');
      const { resolveResPolicy } = await import('../res-policy/policy.js');
      const { getUserConfig } = await import('../user-config/reader.js');
      const { buildResCapsuleBrief } = await import('../res-policy/capsule.js');
      const { defaultPatrolRunDeps, heartbeatHosts, pregateInflight } = await import('../res-policy/patrol-run.js');
      const { debug } = await import('../debug/log.js');
      const now = new Date();
      const events = readResourceLedger();
      const deps = defaultPatrolRunDeps();
      const brief = buildResCapsuleBrief({ question, policy: resolveResPolicy(getUserConfig().res), events,
        hosts: heartbeatHosts(events, now), pregateInflight: pregateInflight(deps.inflightDir(), deps.alive), now });
      const dir = join(effectiveInstanceRoot(), 'loops', 'res-patrol', 'capsules');
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const path = join(dir, `${now.toISOString().replace(/[:.]/g, '-')}.md`);
      writeFileSync(path, brief, { mode: 0o600 });
      const agent = opts.agent === 'claude' ? 'claude' : 'codex';
      const argv = ['mission', 'run', '--agent', agent, '--prompt-file', path, '--output-format', 'json'];
      debug.log('res.capsule', opts.spawn ? 'spawn' : 'brief', { path, agent });
      if (!opts.spawn) { console.log(`res capsule brief: ${path}\nspawn: eln mission run --agent ${agent} --prompt-file ${path}`); return; }
      const run = spawnElanousSync(argv, { encoding: 'utf8', timeout: 60_000 });
      process.stdout.write(String(run.stdout ?? ''));
      if (run.status !== 0) { process.stderr.write(String(run.stderr ?? '')); process.exitCode = run.status ?? 1; }
    });
  // RES-READY-POOL-RESERVATION: leases are records; the res-burst-lease graph starts, registers, drains and stops.
  const lease = res.command('lease').description('burst lease — the res-burst-lease graph starts/registers/drains/stops the host');
  const leaseRoot = async (opts: { root?: string }) => {
    const { resRoot } = await import('../res-graphs/burst.js');
    const { homedir } = await import('node:os');
    const { join: joinPath } = await import('node:path');
    return opts.root ?? resRoot(process.env.ELANOUS_SEAT_STATE ?? joinPath(homedir(), 'elanous-hq', 'seat-state'));
  };
  const spot = res.command('spot').description('spot fleet orders — a seat can end named machines through guardian watch');
  spot.command('end [hosts...]').description('order spot machines to end on the next guardian watch round')
    .option('--down-to <n>', 'end idle spots first, then least-work spots; ties end the most expensive until this count remains')
    .option('--by <seat>', 'OP | DIRECTOR | GUARDIAN | CROWN')
    .option('--reason <text>', 'why the machine should end')
    .option('--now', 'end after the force.save_min grace even when some work stays behind')
    .option('--plan', 'show the work, unsaved list and hourly price without writing an order')
    .option('--cancel <host>', 'cancel an order before the cloud was asked')
    .option('--root <dir>', 'state root (tests)')
    .option('--json', 'JSON output')
    .action(async (hosts: string[], opts: { downTo?: string; by?: string; reason?: string; now?: boolean; plan?: boolean; cancel?: string; root?: string; json?: boolean }) => {
      const sw = await import('../res-graphs/spot-workers.js');
      const root = await leaseRoot(opts); const policy = sw.loadSpotPolicy(undefined, root, new Date());
      const downTo = opts.downTo === undefined ? undefined : Number(opts.downTo);
      const result = sw.requestSpotEnd(root, policy, { hosts, ...(downTo === undefined ? {} : { downTo }), by: opts.by ?? '', reason: opts.reason ?? (opts.cancel ? 'cancel order' : ''), now: opts.now === true, plan: opts.plan === true, cancel: opts.cancel }, new Date());
      if (opts.json) await writeStdoutJson(JSON.stringify(result, null, 2) + '\n');
      else if (result.outcome === 'refused') { console.error(`spot end refused: ${Object.entries(result.refused ?? {}).map(([k, v]) => `${k}: ${v}`).join(' · ')}`); process.exitCode = 2; }
      else if (result.outcome === 'plan') { console.log(`spot end plan · ${result.hosts.length} machine(s)`); for (const row of result.rows) console.log(`  ${row.host} · work ${row.runningWork} · left ${row.unsaved.join(', ') || 'none known'} · $${row.hourlyUsd.toFixed(2)}/h`); }
      else console.log(`spot end ${result.changed ? 'ordered' : 'unchanged'} · ${result.hosts.join(' ') || 'no machine'}`);
      if (result.outcome === 'refused') process.exitCode = 2;
    });
  spot.command('orders').description('list spot end orders and their current progress')
    .option('--root <dir>', 'state root (tests)').option('--json', 'JSON output')
    .action(async (opts: { root?: string; json?: boolean }) => {
      const sw = await import('../res-graphs/spot-workers.js'); const root = await leaseRoot(opts);
      const orders = sw.listSpotEndOrders(root);
      if (opts.json) await writeStdoutJson(JSON.stringify({ orders }, null, 2) + '\n');
      else for (const row of orders) console.log(`${row.host} ${row.state} · by ${row.by} · ${row.reason}${row.hold ? ` · holds: ${row.hold}` : ''}`);
    });
  lease.command('start <host>').description('request a lease (the graph activates it on its next tick) · a vm lease id/RG: start it again (retry ⊕ tick)')
    .option('--reason <text>', 'why (shown on the board and receipts · required for a burst host)')
    .option('--ttl <dur>', 'lease length: 4h · 90m', '4h').option('--budget <usd>', 'stop when spend reaches this (USD)')
    .option('--requester <seat>', 'who asked', process.env.ELANOUS_TRACK ?? 'OP').option('--root <dir>', 'state root (tests)')
    .action(async (host: string, opts: { reason: string; ttl: string; budget?: string; requester: string; root?: string }) => {
      const vl = await import('../res-graphs/vm-lease.js');
      const root = await leaseRoot(opts);
      if (vl.loadVmLeases(root).some((x) => vl.isVmLive(x) && (x.id === host || x.resourceGroup === host))) { // a vm lease: start = retry ⊕ tick
        const l = vl.retryVm(root, host, new Date());
        if (!l) { console.error(`no live vm lease ${host}`); process.exitCode = 2; return; }
        console.log(`lease ${l.id} start · ${l.state}`); await vmTick(root); return;
      }
      const { requestLease, burstPoolHosts } = await import('../res-graphs/burst.js');
      const pool = burstPoolHosts();
      if (!opts.reason) { console.error('--reason is required for a burst host lease'); process.exitCode = 2; return; }
      if (!pool.includes(host)) throw new Error(`host must be a registry burst host (role burst · active): ${pool.join(' ') || 'none registered'}`);
      const l = requestLease(await leaseRoot(opts), { host, ttlMin: parseTtl(opts.ttl), budgetUsd: opts.budget === undefined ? null : Number(opts.budget),
        reason: opts.reason, requester: opts.requester }, new Date());
      console.log(`lease ${l.id} requested · ${l.host} ttl ${l.ttlMin}m — res-burst-lease activates it on the next trigger tick`);
    });
  // RES-CAPACITY-LEASE (대표 11-25 22:4x): ask for a SIZE, the planner picks the host and the lease graph readies it.
  const capacityRun = async (req: import('../res-graphs/capacity.js').CapacityRequest, opts: { json?: boolean; dryRun?: boolean; root?: string; discover?: boolean; regular?: boolean; provider?: string; apply?: boolean }) => {
    const cap = await import('../res-graphs/capacity.js');
    const r = await leaseRoot(opts); const now = new Date();
    if (opts.discover) cap.discoverCatalog(r, now);
    const d = cap.planCapacity(r, req, now);
    if (!(d.outcome === 'picked' && d.picks.every(p => p.tier === 1))) {
      if (req.count !== 1 || req.cpu || opts.apply === false) throw Error('Cloud supply requires one RAM-sized lifecycle request with apply enabled');
      const { readFileSync } = await import('node:fs'), supply = await import('../kit/capacity-door/spot-supply.js'), { jobKindsPath } = await import('../kit/gate-desk/live.js');
      // How long a made machine takes, before anything is made. No fleet file = no measurement, and the request still goes.
      const ready = (() => { try { return supply.readyTimes(supply.readSupplyInput(r, +now, supply.parseSupplyPolicy(readFileSync(jobKindsPath(), 'utf8')))); } catch { return null; } })();
      if (opts.dryRun) { console.log(JSON.stringify({ outcome: 'plan', order: 'local > spot > approved fixed', regular: !!opts.regular, ready })); return; }
      console.error(`있는 기계로는 안 됨(${d.rejected.map(x => `${x.host}: ${x.why}`).join(' · ') || '맞는 기계 없음'}) → 새로 만든다 · ${ready ? supply.startLine(ready, ready.closed) : '준비 시간 모름'}`);
      const sw = await import('../res-graphs/spot-workers.js');
      const vm = (await import('../res-graphs/vm-lease.js')).loadVmPolicy();
      const deps = sw.liveDeps(opts.root ? { input: { vars: { stateRoot: r, seatState: join(r, 'seat') } } } : {});
      deps.root = r;
      if (opts.provider && opts.provider !== 'auto') deps.policy = { ...deps.policy,
        offers: deps.policy.offers.filter(o => o.provider === opts.provider), replaceOffers: deps.policy.replaceOffers.filter(o => o.provider === opts.provider) };
      await sw.nodeFacts(deps);
      const out = await sw.nodeLaunch(deps, undefined, { ...req, localRefusals: d.rejected, regular: !!opts.regular, budgetUsd: req.budgetUsd ?? vm.caps.budgetUsdPerLease });
      if (out.outcome === 'ok' && typeof out.host === 'string') {
        if ((await sw.nodeJoin(deps, out.host)).outcome !== 'ok' || (await sw.nodeOnboard(deps, out.host)).outcome !== 'ok') {
          out.outcome = 'fail'; out.why = 'Readiness pending; GUARDIAN and HEAL retain the fleet row';
        }
      }
      console.log(JSON.stringify(out));
      if (out.outcome !== 'ok') process.exitCode = 2;
      return;
    }
    const leases = d.outcome === 'picked' && !opts.dryRun ? cap.commitCapacity(r, req, d, now) : [];
    if (opts.json) { await writeStdoutJson(JSON.stringify({ request: req, decision: d, leases }, null, 2) + '\n'); }
    else {
      console.log(cap.formatDecision(d));
      for (const l of leases) console.log(`lease ${l.id} requested · ${l.host} ttl ${l.ttlMin}m — res-burst-lease: start → ready checks → register → TTL stop`);
      if (d.outcome === 'picked' && opts.dryRun) console.log('(dry run — no lease written)');
    }
    const { debug } = await import('../debug/log.js');
    debug.log('res.capacity', d.outcome, { ramGiB: req.ramGiB, count: req.count, hosts: d.picks.map(p => p.host) });
  };
  // GUARDIAN-SERVICE-HOST (OP 12-10 16:0x): the door's service shape — request → reconcile (ensure steps) → active · stop → 잔재 0.
  const serviceDeps = async (log: (l: string) => void) => {
    const sh = await import('../res-graphs/service-host.js');
    const { serviceReconcileDeps } = await import('../res-graphs/service-host-gcp.js');
    return { sh, deps: { ...serviceReconcileDeps(), log } };
  };
  const serviceTick = async (root: string, json?: boolean) => {
    const { sh, deps } = await serviceDeps((l) => { if (!json) console.log(`  · ${l}`); });
    const moved = sh.reconcileServices(root, deps);
    if (json) {
      const ids = new Set((moved ?? []).map((m) => m.id));
      await writeStdoutJson(`${JSON.stringify({ busy: moved === null, moved: moved ?? [], services: sh.loadServices(root).filter((x) => ids.has(x.id)) })}\n`);
      if ((moved ?? []).some((m) => m.to === 'failed')) process.exitCode = 1;
      return;
    }
    if (moved === null) { console.log('another service reconcile is running — it will carry this request'); return; }
    for (const m of moved) console.log(`${m.id} ${m.from} → ${m.to}${m.error ? ` · ${m.error}` : ''}`);
    for (const l of sh.loadServices(root).filter((x) => moved.some((m) => m.id === x.id))) console.log(sh.serviceLine(l, deps.policy));
    if (moved.some((m) => m.to === 'failed')) process.exitCode = 1;
  };
  const serviceRequest = async (opts: { name?: string; dns?: string; secret?: string[]; reason: string; requester: string; root?: string; json?: boolean; apply?: boolean; dryRun?: boolean }) => {
    const sh = await import('../res-graphs/service-host.js');
    if (!opts.name) { console.error('--name is required for --kind service'); process.exitCode = 2; return; }
    const r = await leaseRoot(opts);
    if (opts.dryRun) {
      const g = sh.loadServicePolicy().gcp;
      const plan = { dryRun: true, name: opts.name, provider: 'gcp', project: g.project, zone: g.zone, machineType: g.machineType, dns: opts.dns ?? null, secrets: opts.secret ?? [], estMonthUsd: Math.round(g.estUsdPerHour * sh.loadServicePolicy().caps.hoursPerMonth * 100) / 100 };
      if (opts.json) await writeStdoutJson(`${JSON.stringify(plan)}\n`); else console.log(`(dry run) service ${plan.name} · ${plan.machineType} · ${plan.project}/${plan.zone} · dns ${plan.dns ?? '-'} · secrets ${plan.secrets.join(',') || '-'} · ~$${plan.estMonthUsd}/month`);
      return;
    }
    const out = sh.requestService(r, sh.loadServicePolicy(), { name: opts.name, dns: opts.dns ?? null, secrets: opts.secret ?? [], reason: opts.reason, requester: opts.requester }, new Date());
    if (!out.ok) {
      if (opts.json) await writeStdoutJson(`${JSON.stringify({ ok: false, code: out.code, message: out.message })}\n`); else console.error(`service request refused (${out.code}): ${out.message}`);
      process.exitCode = out.code === 'needs-ceo' ? 3 : 2; return;
    }
    if (opts.json) {
      const { deps } = await serviceDeps(() => {});
      const moved = opts.apply !== false ? sh.reconcileServices(r, deps) : [];
      const lease = sh.loadServices(r).find((x) => x.id === out.lease.id);
      await writeStdoutJson(`${JSON.stringify({ ok: true, estMonthUsd: out.estMonthUsd, moved, lease })}\n`);
      if ((moved ?? []).some((m) => m.to === 'failed')) process.exitCode = 1;
      return;
    }
    console.log(`lease ${out.lease.id} requested · service ${out.lease.name} · ~$${out.estMonthUsd}/month`);
    if (opts.apply !== false) await serviceTick(r, opts.json);
  };
  // LEASE-PROVIDER-ADAPTER-AZURE (대표 12-10 22:1x): the door's vm shape — provider adapter ⊕ --os · one lease = one resource group.
  const vmDeps = async (log: (l: string) => void) => {
    const vl = await import('../res-graphs/vm-lease.js');
    const { liveVmDeps } = await import('../res-graphs/vm-lease-tick.js');
    return { vl, deps: liveVmDeps(log) };
  };
  const vmTick = async (root: string, json?: boolean) => {
    const { vl, deps } = await vmDeps((l) => { if (!json) console.log(`  · ${l}`); });
    const moved = vl.tickVmLeases(root, deps);
    if (json) {
      const ids = new Set((moved ?? []).map((m) => m.id));
      await writeStdoutJson(`${JSON.stringify({ busy: moved === null, moved: moved ?? [], leases: vl.loadVmLeases(root).filter((x) => ids.has(x.id)) })}\n`);
    } else if (moved === null) console.log('another vm tick is running — it will carry this request');
    else {
      for (const m of moved) console.log(`${m.id} ${m.from} → ${m.to}${m.error ? ` · ${m.error}` : ''}`);
      for (const l of vl.loadVmLeases(root).filter((x) => moved.some((m) => m.id === x.id))) console.log(vl.vmLine(l));
    }
    if ((moved ?? []).some((m) => m.to === 'failed' || m.error)) process.exitCode = 1;
  };
  /** true = handled (vm path) · false = fall through to the capacity planner (no --provider, --os linux) */
  const vmRequest = async (opts: { provider?: string; os?: string; size?: string; regular?: boolean; adminFrom?: string[]; ttl: string; budget?: string; reason: string;
    requester: string; root?: string; json?: boolean; apply?: boolean; dryRun?: boolean; ram?: string }): Promise<boolean> => {
    const vl = await import('../res-graphs/vm-lease.js');
    const policy = vl.loadVmPolicy();
    const os = (opts.os ?? 'linux') as import('../res-graphs/vm-lease.js').VmOs;
    const refuse = async (code: string, message: string) => {
      if (opts.json) await writeStdoutJson(`${JSON.stringify({ ok: false, code, message })}\n`); else console.error(`vm lease refused (${code}): ${message}`);
      process.exitCode = code === 'needs-ceo' ? 3 : 2; return true;
    };
    if (!opts.provider) {
      if (!policy.osValues.includes(os)) return refuse('invalid', `--os must be one of ${policy.osValues.join(' · ')}`);
      if (os === 'linux') return false;
      const alt = Object.entries(policy.providers).filter(([, p]) => p.adapter === 'azure-cli' && p.images[os]).map(([n]) => n);
      return refuse('os-unsupported', `the capacity planner leases linux catalog hosts — --os ${os} needs --provider ${alt.join('|') || '(none configured)'}`);
    }
    const base = { provider: opts.provider, os, size: opts.size ?? null, regular: !!opts.regular, ttlMin: parseTtl(opts.ttl),
      budgetUsd: opts.budget === undefined ? null : Number(opts.budget), reason: opts.reason, requester: opts.requester, adminFrom: opts.adminFrom ?? [] };
    const pre = vl.planVm(policy, base);
    // the capacity planner picks across every catalog host — it takes no provider filter, so a named provider is refused, not ignored
    if (!pre.ok && pre.code === 'capacity') return refuse('capacity', `${pre.message} — drop --provider (the planner picks local/LAN → ready cloud → cheapest cloud) and give --ram`);
    if (!pre.ok) return refuse(pre.code, pre.message);
    if (opts.dryRun) {
      const out = { ok: true, dryRun: true, provider: base.provider, os, size: pre.size, image: pre.image, ratePerHourUsd: pre.rate, estUsd: pre.estUsd, adminSources: pre.sources };
      if (opts.json) await writeStdoutJson(`${JSON.stringify(out)}\n`); else console.log(`(dry run) ${base.provider} ${os} ${pre.size} ${pre.image} · $${pre.rate}/h · est $${pre.estUsd} · admin ← ${pre.sources.join(' ')}`);
      return true;
    }
    const { deps } = await vmDeps(() => {});
    const out = vl.requestVm(await leaseRoot(opts), policy, { ...base, subscription: deps.cloud.subscription(), egressIp: deps.cloud.egressIp() }, new Date());
    if (!out.ok) return refuse(out.code, out.message);
    if (!opts.json) console.log(`lease ${out.lease.id} requested · ${out.lease.provider} ${out.lease.os} ${out.lease.size} ${out.lease.priority} · RG ${out.lease.resourceGroup} · est $${out.estUsd}`);
    if (opts.apply !== false) await vmTick(await leaseRoot(opts), opts.json);
    else if (opts.json) await writeStdoutJson(`${JSON.stringify({ ok: true, lease: out.lease, estUsd: out.estUsd })}\n`);
    return true;
  };
  lease.command('extend <id>').description('extend an active VM lease within its policy and budget limits')
    .requiredOption('--until <timestamp>', 'new expiration (ISO timestamp)')
    .action(async (id: string, opts: { until: string }) => {
      const vl = await import('../res-graphs/vm-lease.js');
      try {
        const out = vl.extendVmLease(await leaseRoot({}), vl.loadVmPolicy(), id, opts.until, new Date());
        if (!out.ok) {
          console.error(`VM lease extension refused (${out.code}): ${out.message}`);
          process.exitCode = 2;
          return;
        }
        console.log(`lease ${out.lease.id} extended until ${out.lease.expiresAt}`);
      } catch (err) {
        console.error(`VM lease extension failed: ${err instanceof Error ? err.message : String(err)}`);
        process.exitCode = 2;
      }
    });
  lease.command('vm-tick').description('reconcile vm leases once (request → active · eviction → retry · expiry/stop → delete the group → 잔재 0) — the guardian trigger runs the same')
    .option('--json').option('--root <dir>')
    .action(async (opts: { json?: boolean; root?: string }) => { await vmTick(await leaseRoot(opts), opts.json); });
  // WIN-LEASE-SSH-ALIAS (0.4.18 P0): a leased VM answers to a ledger name over ssh — a managed block in <res root>/lease-ssh/config (`ssh -F`),
  // never ~/.ssh/config. The stop path removes it (잔재 0).
  lease.command('ssh-alias <leaseId>').description('write (or --remove) a managed ssh alias for an active vm lease — <res root>/lease-ssh/config · ~/.ssh/config untouched')
    .option('--host <name>', 'the ledger host name the alias answers to').option('--user <account>', 'the login account on the VM')
    .option('--identity <path>', 'IdentityFile (default: res-vm-providers.yaml providers.<p>.ssh_alias.identity_file)').option('--remove', 'remove the alias')
    .option('--json').option('--root <dir>')
    .action(async (id: string, opts: { host?: string; user?: string; identity?: string; remove?: boolean; json?: boolean; root?: string }) => {
      const vl = await import('../res-graphs/vm-lease.js'); const ls = await import('../kit/win-ps/lease-ssh.js');
      const root = await leaseRoot(opts); const path = ls.leaseSshPath(root);
      const fail = async (message: string) => {
        if (opts.json) await writeStdoutJson(`${JSON.stringify({ ok: false, message })}\n`); else console.error(`ssh-alias refused: ${message}`);
        process.exitCode = 2;
      };
      const l = vl.loadVmLeases(root).find((x) => vl.isVmLive(x) && (x.id === id || x.resourceGroup === id || x.resources.vm === id));
      if (!l) return fail(`no live vm lease ${id}`);
      try {
        // ownership check · file change · ledger save · receipt = one `vm-lease` lock (applyVmSshAlias) — a held lock refuses
        if (opts.remove) {
          const { lease: done, removed } = vl.applyVmSshAlias(root, l.id, null, new Date(), { expectHost: opts.host });
          const host = l.sshAlias?.host ?? opts.host;
          if (opts.json) await writeStdoutJson(`${JSON.stringify({ ok: true, lease: done.id, removed, host, path })}\n`); else console.log(`lease ${done.id} ssh alias ${host} ${removed ? 'removed' : 'was not there'} · ${path}`);
          return;
        }
        if (!opts.host || !opts.user) return fail('--host and --user are required');
        const shape = vl.loadVmPolicy().providers[l.provider];
        const identityFile = opts.identity ?? (shape && shape.adapter === 'azure-cli' ? shape.sshAlias?.identityFile : undefined);
        if (!identityFile) return fail(`--identity is required (no ssh_alias.identity_file for provider ${l.provider})`);
        const { lease: done } = vl.applyVmSshAlias(root, l.id, { host: opts.host, user: opts.user, identityFile }, new Date());
        const ip = done.resources.ip;
        if (opts.json) await writeStdoutJson(`${JSON.stringify({ ok: true, lease: done.id, host: opts.host, ip, path })}\n`);
        else console.log(`lease ${done.id} ssh alias ${opts.host} → ${ip} (${opts.user}) · ssh -F ${path} ${opts.host}`);
      } catch (e) { return fail(String((e as Error).message ?? e)); }
    });
  lease.command('retry <idOrName>').description('a vm lease (evicted/failed/stuck stop) or a service lease that used its attempts gets them back → one tick/reconcile')
    .option('--no-apply', 'vm: mark only').option('--json').option('--root <dir>')
    .action(async (id: string, opts: { apply?: boolean; json?: boolean; root?: string }) => {
      const vl = await import('../res-graphs/vm-lease.js'); const root = await leaseRoot(opts);
      const l = vl.retryVm(root, id, new Date());
      if (l) {
        if (!opts.json) console.log(`lease ${l.id} retry · ${l.state}`);
        if (opts.apply !== false) await vmTick(root, opts.json);
        return;
      }
      const sh = await import('../res-graphs/service-host.js');
      const svc = sh.requestServiceRetry(root, id, new Date());
      if (!svc) { console.error(`no live vm lease or failed service lease ${id}`); process.exitCode = 2; return; }
      console.log(`lease ${svc.id} retry · resumes at ${svc.step ?? 'start'}`);
      await serviceTick(root);
    });
  lease.command('service-tick').description('reconcile service leases once (request → active · stop → 잔재 0) — the guardian graph runs the same').option('--json').option('--root <dir>')
    .action(async (opts: { json?: boolean; root?: string }) => { await serviceTick(await leaseRoot(opts), opts.json); });
  lease.command('request').description('ask for capacity (RAM/cpu), not a host — the planner picks local/LAN → ready cloud → cheapest cloud · --kind service = a small always-on public service host (GUARDIAN-SERVICE-HOST)')
    .option('--ram <size>', 'RAM per machine: 128G · 64GB · 1T (capacity kind)')
    .option('--kind <kind>', 'capacity (default) | service').option('--name <name>', 'service: its name (resource names derive from it)')
    .option('--dns <fqdn>', 'service: the public A record (a Cloud DNS zone of the policy covers it)')
    .option('--secret <name...>', 'service: SSOT secret names the host identity may read (nothing else)').option('--no-apply', 'service: write the request only (the next tick applies it)').option('--cpu <n>', 'min cpus').option('--ttl <dur>', 'lease length: 4h · 90m', '4h')
    .option('--count <n>', 'machines', '1').option('--budget <usd>', 'cloud spend this request may use without a CEO card')
    .requiredOption('--reason <text>', 'why').option('--requester <seat>', 'who asked', process.env.ELANOUS_TRACK ?? 'OP')
    .option('--discover', 'refresh the host catalog (ssh/cloud map) first').option('--dry-run', 'decide only').option('--json').option('--root <dir>', 'state root (tests)')
    .option('--provider <name>', 'auto (default) | aws | gcp | azure; Windows uses the Azure VM adapter')
    .option('--os <os>', 'linux (default) | windows11 | windows-server — a provider without that image refuses by name')
    .option('--size <sku>', 'vm: a priced size from res-vm-providers.yaml (default: the provider default)').option('--regular', 'allow fixed fallback after spot exhaustion (explicit lifecycle request)')
    .option('--admin-from <cidr...>', 'vm: extra admin (RDP/ssh) source CIDRs (never wider than /8)')
    .action(async (opts: { ram?: string; cpu?: string; ttl: string; count: string; budget?: string; reason: string; requester: string; discover?: boolean; dryRun?: boolean; json?: boolean; root?: string;
      kind?: string; name?: string; dns?: string; secret?: string[]; apply?: boolean; provider?: string; os?: string; size?: string; regular?: boolean; adminFrom?: string[] }) => {
      if (opts.kind === 'service') { await serviceRequest(opts); return; }
      if ((opts.os && opts.os !== 'linux') && await vmRequest(opts)) return;
      if (opts.provider && !['auto', 'aws', 'gcp', 'azure'].includes(opts.provider)) throw Error('Unknown supply provider');
      if (opts.kind && opts.kind !== 'capacity') { console.error(`--kind must be capacity or service (got ${opts.kind})`); process.exitCode = 2; return; }
      if (opts.size || opts.adminFrom) throw Error('Linux supply uses --ram and policy-managed admin access');
      if (!opts.ram) { console.error('--ram is required for a capacity lease (or --kind service)'); process.exitCode = 2; return; }
      const { parseSize } = await import('../res-graphs/capacity.js');
      await capacityRun({ ramGiB: parseSize(opts.ram), cpu: opts.cpu ? Number(opts.cpu) : null, ttlMin: parseTtl(opts.ttl), count: Number(opts.count),
        budgetUsd: opts.budget === undefined ? null : Number(opts.budget), reason: opts.reason, requester: opts.requester }, opts);
    });
  lease.command('ask <line...>').description('natural-language capacity request («128GB 머신 하나 4시간») → structured fields → planner')
    .option('--reason <text>', 'why (else the line itself)').option('--requester <seat>', 'who asked', process.env.ELANOUS_TRACK ?? 'OP')
    .option('--budget <usd>', 'cloud spend cap for this request (the lower of this and the line\'s own budget) — over → needs-ceo')
    .option('--discover').option('--dry-run').option('--json').option('--root <dir>')
    .action(async (words: string[], opts: { reason?: string; requester: string; budget?: string; discover?: boolean; dryRun?: boolean; json?: boolean; root?: string }) => {
      const { classifyCapacityRequest } = await import('../res-graphs/capacity-intake.js');
      const line = words.join(' ');
      const f = await classifyCapacityRequest(line);
      if (!f) { console.error(`could not read a size and a duration from «${line}» — use: eln res lease request --ram 128G --ttl 4h --reason …`); process.exitCode = 2; return; }
      if (!opts.json) console.log(`intake: ${f.count}× ${f.ramGiB} GB${f.cpu ? `/${f.cpu} cpu` : ''} · ttl ${f.ttlMin}m${f.budgetUsd ? ` · budget $${f.budgetUsd}` : ''} · ${f.urgency}`);
      const cap = opts.budget === undefined ? null : Number(opts.budget);
      const budgetUsd = cap !== null && Number.isFinite(cap) && cap >= 0 ? (f.budgetUsd == null ? cap : Math.min(cap, f.budgetUsd)) : f.budgetUsd;
      await capacityRun({ ramGiB: f.ramGiB, cpu: f.cpu, ttlMin: f.ttlMin, count: f.count, budgetUsd, urgency: f.urgency,
        reason: opts.reason ?? f.reason ?? line, requester: opts.requester }, opts);
    });
  res.command('spend').description('this month\'s estimated machine spend (lease ledger) vs the monthly cap (graphs/policies/res-budget.yaml)')
    .option('--json').option('--root <dir>')
    .action(async (opts: { json?: boolean; root?: string }) => {
      const sp = await import('../res-graphs/spend.js'); const b = await import('../res-graphs/burst.js');
      const root = await leaseRoot(opts); const sh = await import('../res-graphs/service-host.js');
      const vl = await import('../res-graphs/vm-lease.js');
      const s = sp.monthSpend([...b.loadLeases(root), ...sh.serviceSpendRows(sh.loadServices(root)), ...vl.vmSpendRows(vl.loadVmLeases(root))], new Date(), sp.readResBudget());
      if (opts.json) { await writeStdoutJson(`${JSON.stringify(s)}\n`); return; }
      console.log(sp.spendLine(s));
    });
  res.command('mesh-status').description('Read current worker mesh membership and SSH addresses from the ledgers')
    .allowExcessArguments(false)
    .action(async () => {
      const { loadWorkerMeshPolicy, readWorkerMeshPeers } = await import('../res-graphs/worker-mesh.js');
      try {
        await writeStdoutJson(JSON.stringify({ peers: readWorkerMeshPeers(loadWorkerMeshPolicy()) }) + '\n');
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
      }
    });
  // WORKER-HOST-SSH-MESH-5-3: the door a policy YAML row names to run the shared worker mesh check (guardian host-baseline)
  const mesh = res.command('mesh-check').description('Shared worker mesh check (res-ops host-maint mesh-check) — run on the source worker to probe its peer · receipt in the res-ops ledger')
    .allowExcessArguments(false);
  const meshValueOnce = (flag: string) => (value: string, previous: string | undefined) => {
    if (previous !== undefined) mesh.error(`Duplicate worker mesh check argument: ${flag}`, { exitCode: 2 });
    return value;
  };
  mesh.requiredOption('--actor <actor>', 'Receipt actor', meshValueOnce('--actor'))
    .requiredOption('--host <worker>', 'Source worker', meshValueOnce('--host'))
    .requiredOption('--peer <worker>', 'Peer worker', meshValueOnce('--peer'))
    .option('--state-dir <dir>', 'Receipt state directory', meshValueOnce('--state-dir'))
    .action(async (opts: { actor: string; host: string; peer: string; stateDir?: string }) => {
      const { runSharedMeshCheck } = await import('../kit/res-ops/worker-ssh-mesh.js');
      const { elanousStateRoot } = await import('../autopilot/state-paths.js');
      const args = ['--actor', opts.actor, '--host', opts.host, '--peer', opts.peer, ...(opts.stateDir ? ['--state-dir', opts.stateDir] : [])];
      try {
        const result = runSharedMeshCheck(args, { stateRoot: elanousStateRoot() });
        await writeStdoutJson(JSON.stringify(result) + '\n');
        if (!result.ok) process.exitCode = 1;
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 2;
      }
    });
  const meshRepair = res.command('mesh-repair').description('Shared worker mesh repair (res-ops host-maint mesh-repair) — repair client-side mesh on existing rights · receipt in the res-ops ledger')
    .allowExcessArguments(false);
  meshRepair.requiredOption('--actor <actor>', 'Receipt actor', meshValueOnce('--actor'))
    .requiredOption('--host <worker>', 'Source worker', meshValueOnce('--host'))
    .requiredOption('--peer <worker>', 'Peer worker', meshValueOnce('--peer'))
    .option('--state-dir <dir>', 'Receipt state directory', meshValueOnce('--state-dir'))
    .action(async (opts: { actor: string; host: string; peer: string; stateDir?: string }) => {
      const { runSharedMeshRepair } = await import('../kit/res-ops/worker-ssh-mesh.js');
      const { elanousStateRoot } = await import('../autopilot/state-paths.js');
      const args = ['--actor', opts.actor, '--host', opts.host, '--peer', opts.peer, ...(opts.stateDir ? ['--state-dir', opts.stateDir] : [])];
      try {
        const result = runSharedMeshRepair(args, { stateRoot: elanousStateRoot() });
        await writeStdoutJson(JSON.stringify(result) + '\n');
        if (!result.ok) process.exitCode = 1;
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 2;
      }
    });
  res.command('catalog').description('host catalog: ram/cpu/kind/cost/ready/lease (world ledger ⊕ discovery ⊕ config)')
    .option('--discover', 'refresh by ssh sysctl/proc and cloud-vm.sh map').option('--json').option('--root <dir>')
    .action(async (opts: { discover?: boolean; json?: boolean; root?: string }) => {
      const cap = await import('../res-graphs/capacity.js'); const b = await import('../res-graphs/burst.js');
      const r = await leaseRoot(opts); const now = new Date();
      const failed = opts.discover ? cap.discoverCatalog(r, now).failed : [];
      const hosts = cap.loadCatalog(r); const leases = b.loadLeases(r); const rv = b.loadReservation(r); const pol = cap.loadPolicy(r);
      if (opts.json) { await writeStdoutJson(JSON.stringify({ hosts, failed, policy: pol }, null, 2) + '\n'); return; }
      if (rv?.active && !pol.releaseReservedHosts.length) console.log('No role:release-host tag, no hosts reserved for release');
      for (const h of hosts) {
        const l = b.liveLease(leases, h.host);
        const ready = h.kind === 'cloud' ? (b.isReady(r, h.host, b.READY_MAX_AGE_DAYS, now) ? 'ready' : 'not-ready') : 'n/a';
        console.log(`${h.host.padEnd(7)} ${h.kind.padEnd(5)} ${String(h.ramGiB).padStart(4)} GB ${String(h.cpu).padStart(3)} cpu  $${h.ratePerHourUsd.toFixed(2)}/h  ${ready}`
          + `${h.load1 != null ? `  load ${h.load1}` : ''}${l ? `  lease ${l.id}` : ''}${rv?.active && pol.releaseReservedHosts.includes(h.host) ? '  release-reserved' : ''}`
          + `${h.leasable === false ? `  (not leasable: ${h.notLeasableWhy})` : ''}  [${h.source}]`);
      }
      for (const f of failed) console.log(`discover ✗ ${f.host}: ${f.why}`);
    });
  lease.command('adopt <host>').description('adopt a host started by hand as an active lease (drained at --ends-at) · a machine outside the burst registry needs --provider --subscription --resource-group --os --size (the stop path deletes by them)')
    .option('--started-at <iso>').option('--ends-at <iso>').option('--reason <text>')
    .option('--provider <name>').option('--subscription <id>').option('--resource-group <name>').option('--os <os>').option('--size <sku>')
    .option('--budget <usd>').option('--requester <seat>', 'who asked', process.env.ELANOUS_TRACK ?? 'OP').option('--root <dir>')
    .action(async (host: string, opts: { startedAt: string; endsAt: string; reason: string; budget?: string; requester: string; root?: string;
      provider?: string; subscription?: string; resourceGroup?: string; os?: string; size?: string }) => {
      const { adoptLease, burstPoolHosts } = await import('../res-graphs/burst.js');
      if (opts.provider || !burstPoolHosts().includes(host)) {
        const vl = await import('../res-graphs/vm-lease.js');
        try {
          const l = vl.adoptVm(await leaseRoot(opts), vl.loadVmPolicy(), { provider: opts.provider, subscription: opts.subscription, resourceGroup: opts.resourceGroup, vm: host,
            os: opts.os, size: opts.size, startedAt: opts.startedAt, endsAt: opts.endsAt, reason: opts.reason, requester: opts.requester }, new Date());
          console.log(`lease ${l.id} adopted · ${l.provider}/${l.resourceGroup} vm ${host} active until ${l.expiresAt} · the guardian tick stops it then (group delete → 잔재 0)`);
        } catch (e) { console.error(String((e as Error).message)); process.exitCode = 2; }
        return;
      }
      for (const [k, flag] of [['startedAt', '--started-at'], ['endsAt', '--ends-at'], ['reason', '--reason']] as const) {
        if (!opts[k]) { console.error(`adopt refused: ${flag} is required`); process.exitCode = 2; return; }
      }
      const l = adoptLease(await leaseRoot(opts), { host, startedAt: opts.startedAt, endsAt: opts.endsAt, reason: opts.reason, requester: opts.requester,
        budgetUsd: opts.budget === undefined ? null : Number(opts.budget) }, new Date());
      console.log(`lease ${l.id} adopted · ${l.host} active until ${l.endsAt} · rail permit issued by the graph`);
    });
  // ONDEMAND-KEEP-LEASE-DOOR: a fixed on-demand host kept on purpose — keep lease (vm-roster: keep · expiry = cloud-vm stop, never a
  // delete) ⊕ world meta.justification read by the guardian's daily on-demand review.
  lease.command('keep <host>').description('keep a fixed on-demand host: a keep: lease until --until (expiry → vm-roster stops the VM · never deleted) ⊕ the world justification the daily on-demand review reads')
    .requiredOption('--until <iso>').requiredOption('--reason <text>')
    .requiredOption('--work-kind <kind>', 'what work needs it always on').requiredOption('--spot-unfit <measured>', 'the measured reason spot does not fit')
    .requiredOption('--review-date <YYYY-MM-DD>', 'review due (KST) — keep until then, drain proposal after')
    .option('--requester <seat>', 'who asked', process.env.ELANOUS_TRACK ?? 'OP').option('--root <dir>').option('--json')
    .action(async (host: string, opts: { until: string; reason: string; workKind: string; spotUnfit: string; reviewDate: string; requester: string; root?: string; json?: boolean }) => {
      const { keepLease } = await import('../res-graphs/keep-lease.js');
      const { resourceLedgerPath } = await import('../resource-ledger/resource-ledger.js');
      try {
        const r = keepLease(await leaseRoot(opts), resourceLedgerPath(), { host, until: opts.until, reason: opts.reason, requester: opts.requester,
          workKind: opts.workKind, spotUnfitReason: opts.spotUnfit, reviewDate: opts.reviewDate }, new Date());
        console.log(opts.json ? JSON.stringify({ lease: r.lease.id, host, endsAt: r.lease.endsAt, extended: r.extended, actor: r.actorId, justification: r.justification })
          : `lease ${r.lease.id} ${r.extended ? 'extended' : 'kept'} · ${host} until ${r.lease.endsAt} (expiry → vm-roster stop · not deleted) · justification on ${r.actorId} (review ${r.justification.reviewDate})`);
      } catch (e) { console.error(String((e as Error).message)); process.exitCode = 2; }
    });
  lease.command('stop <hostOrId>').description('requester done → the graph drains and stops on its next tick').option('--root <dir>')
    .option('--no-apply', 'service: mark only (the next tick tears down)')
    .action(async (hostOrId: string, opts: { root?: string; apply?: boolean }) => {
      const sh = await import('../res-graphs/service-host.js');
      const root = await leaseRoot(opts);
      const svc = sh.requestServiceStop(root, hostOrId, new Date());
      if (svc) { console.log(`lease ${svc.id} stop requested · service ${svc.name} → tear down → verify 잔재 0`); if (opts.apply !== false) await serviceTick(root); return; }
      const vl = await import('../res-graphs/vm-lease.js');
      const vm = vl.requestVmStop(root, hostOrId, new Date());
      if (vm) { console.log(`lease ${vm.id} stop requested · ${vm.provider}/${vm.resourceGroup} → delete the group → verify 잔재 0`); if (opts.apply !== false) await vmTick(root); return; }
      const { markRequesterDone } = await import('../res-graphs/burst.js');
      const l = markRequesterDone(root, hostOrId, new Date());
      console.log(`lease ${l.id} stop requested · res-burst-lease drains → stops → receipt`);
    });
  lease.command('list').description('leases, ready rows and the msb1 reservation').option('--json').option('--all', 'include stopped/failed').option('--root <dir>')
    .action(async (opts: { json?: boolean; all?: boolean; root?: string }) => {
      const { isLeaseLiveAt, loadLeases, loadReady, loadReservation, spentUsd } = await import('../res-graphs/burst.js');
      const r = await leaseRoot(opts); const now = new Date();
      const leases = loadLeases(r).filter(l => opts.all || isLeaseLiveAt(l, now));
      const vl = await import('../res-graphs/vm-lease.js');
      const vms = vl.loadVmLeases(r).filter((x) => opts.all || vl.isVmLive(x));
      if (opts.json) { const sh = await import('../res-graphs/service-host.js'); await writeStdoutJson(JSON.stringify({ leases, services: sh.loadServices(r).filter((x) => opts.all || sh.isServiceLive(x)), vms, ready: loadReady(r), reservation: loadReservation(r) }, null, 2) + '\n'); return; }
      const svc = await import('../res-graphs/service-host.js');
      const liveSvc = svc.loadServices(r).filter((x) => opts.all || svc.isServiceLive(x));
      if (!leases.length && !liveSvc.length && !vms.length) console.log('no live lease');
      for (const v of vms) console.log(vl.vmLine(v, now));
      for (const l of leases) {
        const spent = spentUsd(l, now);
        console.log(`${l.id} ${l.host} ${l.state} ttl ${l.ttlMin}m${l.endsAt ? ` → ${l.endsAt}` : ''}${spent !== null ? ` · $${spent.toFixed(2)}` : ''}${l.budgetUsd != null ? `/$${l.budgetUsd}` : ''} · ${l.requester} · ${l.reason}`);
      }
      const svcPolicy = (() => { try { return svc.loadServicePolicy(); } catch { return undefined; } })();
      for (const l of liveSvc) console.log(svc.serviceLine(l, svcPolicy));
      const rv = loadReservation(r);
      console.log(`reservation: ${rv?.active ? `msb1 release-only (${rv.phase} ${rv.version} until ${rv.until})` : 'none'}`);
    });
  // GUARDIAN-HOST-ONBOARD-DOOR: enroll a NEW machine that already runs — detect → sanitize → real-work PASS → ledger
  // (the resource door's `onboard` intent calls this; tests use --root + ELANOUS_RES_ACTUATOR).
  res.command('onboard [host]').description('Enroll a running host or select the next ready fixed VM from the world ledger')
    .requiredOption('--reason <text>', 'why (shown on the board and receipts)')
    .option('--requester <seat>', 'who asked', process.env.ELANOUS_TRACK ?? 'OP')
    .option('--root <dir>', 'state root (tests)')
    .option('--json', 'JSON 출력')
    .action(async (host: string | undefined, opts: { reason: string; requester: string; root?: string; json?: boolean }) => {
      const { onboardHost, elsHostsHumanLine } = await import('../res-graphs/onboard-door.js');
      const r = await leaseRoot(opts);
      const { onboardManagedSpot } = await import('../res-graphs/spot-workers.js');
      const { liveStore } = await import('../res-graphs/machine-prepare.js');
      const input = { requester: opts.requester, reason: opts.reason };
      const result = (host ? await onboardManagedSpot(r, host, input) : undefined) ?? await onboardHost(r, host, input, { store: h => liveStore(h, 60_000) });   // not-policy: one small file
      if (opts.json) { await writeStdoutJson(JSON.stringify(result, null, 2) + '\n'); }
      else if (result.outcome === 'registered') {
        console.log(`onboard ${result.host} registered · ${result.detection.os}/${result.detection.cpus}c/${result.detection.ramGiB}G · ready.json ⊕ BOARD.md ⊕ pregate pool ⊕ onboard-ledger`);
        for (const s of result.steps) console.log(`  ■ ${s.step}: ${s.tail}`);
        console.log(`  els/hosts.json (사람이 추가): ${elsHostsHumanLine(result.host, result.detection)}`);
      } else {
        console.error(`onboard ${result.host} FAILED at ${result.step} (exit ${result.rc}): ${result.reason}${result.tail ? `\n  마지막 줄: ${result.tail}` : ''}`);
        console.error('  fail-closed — ready.json 에 failed 로 남았다 · 원장 등록 없음');
      }
      if (result.outcome !== 'registered') process.exitCode = 1;
    });

  // 수호자 (guardian v2) — TEST-UNIVERSE-REAPER · PREGATE-HOST-BALANCE doors.
  (require('../guardian-agent/guardian-cli.js') as typeof import('../guardian-agent/guardian-cli.js')).registerReapCommands(res);
}

export function parseTtl(text: string): number {
  const m = /^(\d+(?:\.\d+)?)(h|m)$/.exec(text.trim());
  if (!m) throw new Error('--ttl must look like 4h or 90m');
  const min = Math.round(Number(m[1]) * (m[2] === 'h' ? 60 : 1));
  if (min <= 0 || min > 24 * 60) throw new Error('--ttl must be within (0, 24h]');
  return min;
}
