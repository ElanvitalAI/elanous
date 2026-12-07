import { readFile } from 'node:fs/promises';
import type { Database } from 'bun:sqlite';
import type { Command } from 'commander';
import * as ui from '../ui.js';
import { writeStdoutJson } from './stdout-json.js';

// ── cron (스케줄/크론 CRUD — claude code/codex 외부 접근용) ──
// dispatchScheduleManage(전 표면 공유 구현) 재사용 → schedule_registry·crontab·surface_events
// 메모리 루프까지 텔레그램/PWA와 동일 정합. schedules.db 직접 조작 금지(정합 깨짐).
interface ScheduleOpts { id?: string; category?: string; cron?: string; command?: string; apm?: string; json?: boolean; dryRun?: boolean; from?: string; to?: string; yes?: boolean; only?: string; repo?: string }
interface ScheduleRunsOpts { limit?: string; before?: string; json?: boolean }
interface ScheduleRunRow {
  run_id: string | null;
  fired_at: string;
  status: string;
  exit: number | null;
  duration_ms: number | null;
  via: string;
}
export type ScheduleRunsReader = (id: string, opts: { limit: number; before?: string }) => ScheduleRunRow[];

export type ScheduleDispatch = (args: Record<string, unknown>) => Promise<unknown>;
type ScheduleExit = (code: number) => void;
type SchedulePlanValue<T> = { found: T } | { missing: string };
type ScheduleCreatePlan = {
  schedule: SchedulePlanValue<string>;
  commands: SchedulePlanValue<string[]>;
  resultPath: SchedulePlanValue<string>;
  cron: SchedulePlanValue<string>;
};
type ParsedScheduleCreatePlan = { from: string; plan: ScheduleCreatePlan } | { error: string };

async function parseScheduleCreatePlan(from?: string): Promise<ParsedScheduleCreatePlan> {
  if (!from) return { error: '명세 문서 경로를 --from으로 지정해야 합니다.' };

  let specification: string;
  try {
    specification = await readFile(from, 'utf8');
  } catch {
    return { error: `명세 문서를 읽을 수 없음: ${from}` };
  }

  const schedule = specification.match(/^\s*-\s*\*\*주기:\*\*\s*(.+?)(?:\.|$)/m)?.[1]?.trim();
  const commands = [...specification.matchAll(/^\s*bun bin\/elanous\.mjs\s+(.+)$/gm)].map(match => match[1].trim());
  const resultPath = specification.match(/^(reports\/[^\s`]+)$/m)?.[1];
  const cron = specification.match(/^\s*(?:-\s*)?cron\s*:\s*`?([^`\n]+)`?\s*$/mi)?.[1]?.trim();
  return {
    from,
    plan: {
      schedule: schedule ? { found: schedule } : { missing: '주기' },
      commands: commands.length > 0 ? { found: commands } : { missing: '실행 명령' },
      resultPath: resultPath ? { found: resultPath } : { missing: '결과 경로' },
      cron: cron ? { found: cron } : { missing: '명세에 cron 식이 없음' },
    },
  };
}

export async function scheduleCreatePlan(opts: Pick<ScheduleOpts, 'dryRun' | 'from'>): Promise<unknown> {
  const parsed = await parseScheduleCreatePlan(opts.from);
  if ('error' in parsed) {
    return { error: opts.from ? parsed.error : 'dry-run에는 명세 문서 경로를 --from으로 지정해야 합니다.' };
  }
  const { from, plan } = parsed;
  if ('missing' in plan.schedule || 'missing' in plan.commands) {
    return { error: '명세에 등록 계획의 필수 주기 또는 실행 명령이 없음', from, plan };
  }
  return {
    dryRun: true,
    from,
    plan,
    note: '명세에서 등록 계획만 산출했습니다. 스케줄 저장소와 crontab은 변경하지 않았습니다.',
  };
}

export async function runSchedule(action: string, opts: ScheduleOpts, dispatch?: ScheduleDispatch, exit: ScheduleExit = process.exit): Promise<void> {
  let result: unknown;
  if (['migrate', 'adopt', 'release', 'delete'].includes(action) && opts.yes !== true) {
    result = { dryRun: true, action, id: opts.id, note: '적용하려면 --yes 를 붙인다' };
  } else if (action === 'retarget') {
    const { retargetScheduleFolders } = await import('../domains/schedule-retarget-action.js');
    result = retargetScheduleFolders({ from: opts.from, to: opts.to, yes: opts.yes === true, ...(opts.only ? { only: opts.only } : {}) });
  } else if (action === 'repair') {
    const { repairSchedules } = await import('../domains/schedule-repair.js');
    result = await repairSchedules({ yes: opts.yes === true, ...(opts.repo ? { repoRoot: opts.repo } : {}) });
  } else if (action === 'create' && opts.dryRun) {
    result = await scheduleCreatePlan(opts);
  } else if (action === 'create' && opts.from) {
    const parsed = await parseScheduleCreatePlan(opts.from);
    if ('error' in parsed) {
      result = parsed;
    } else {
      const requiredPlanFields = [
        ['schedule', parsed.plan.schedule],
        ['commands', parsed.plan.commands],
        ['resultPath', parsed.plan.resultPath],
        ['cron', parsed.plan.cron],
      ] as const;
      const missing = requiredPlanFields
        .filter(([, value]) => 'missing' in value)
        .map(([field]) => field);
      if (missing.length > 0) {
        result = { error: `명세 등록을 거부했습니다: ${missing.join(', ')}`, from: parsed.from, plan: parsed.plan };
      } else if (
        'found' in parsed.plan.schedule
        && 'found' in parsed.plan.commands
        && 'found' in parsed.plan.resultPath
        && 'found' in parsed.plan.cron
      ) {
        result = await (dispatch ?? (await import('../domains/schedule-manage-tool.js')).dispatchScheduleManage)({
          action,
          id: opts.id,
          category: opts.category,
          cron: parsed.plan.cron.found,
          command: parsed.plan.commands.found.map(command => `bun bin/elanous.mjs ${command}`).join(' && '),
          schedule: parsed.plan.schedule.found,
          resultPath: parsed.plan.resultPath.found,
          yes: true,
          ...(opts.apm ? { autopilotId: opts.apm } : {}),
        });
      } else {
        result = { error: '명세 등록 계획을 읽을 수 없음', from: parsed.from, plan: parsed.plan };
      }
    }
  } else {
    result = await (dispatch ?? (await import('../domains/schedule-manage-tool.js')).dispatchScheduleManage)({
      action, id: opts.id, category: opts.category, cron: opts.cron, command: opts.command,
      // 오토파일럿 계보(AL2) — --apm 으로 미션에 fan-in 태깅(관측성). dispatch 가 setScheduleMission.
      ...(opts.apm ? { autopilotId: opts.apm } : {}),
      // wrap/unwrap(P3 관측성 래핑) — --yes 로 적용(기본 dry-run).
      ...((opts as { yes?: boolean }).yes ? { yes: true } : {}),
    });
  }
  const isErr = !!result && typeof result === 'object' && 'error' in (result as object);
  if (opts.json) {
    await writeStdoutJson(JSON.stringify(result, null, 2) + '\n');
  } else if (isErr) {
    ui.error(String((result as { error: string }).error));
  } else if (action === 'list' && result && typeof result === 'object' && 'schedules' in result) {
    const r = result as { schedules: Array<{ id: string; name: string; cron: string | null; interval_ms: number | null; category: string; enabled: boolean; run_via: string; last_run: string | null }>; count: number };
    ui.header(`schedules (${r.count})`);
    for (const s of r.schedules) {
      const when = s.cron ?? (s.interval_ms ? `${Math.round(s.interval_ms / 1000)}s` : '?');
      const flag = s.enabled ? '' : ' [disabled]';
      console.log(`  ${s.id.padEnd(14)}  ${when.padEnd(18)}  [${s.category}·${s.run_via}]${flag}  ${s.name}`);
      if (s.last_run) console.log(`              last_run ${s.last_run}`);
    }
  } else {
    await writeStdoutJson(JSON.stringify(result, null, 2) + '\n');
  }
  exit(isErr ? 1 : 0);
}

export async function runScheduleRuns(
  id: string,
  opts: ScheduleRunsOpts,
  read?: ScheduleRunsReader,
): Promise<void> {
  const limit = opts.limit === undefined ? 20 : Number(opts.limit);
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('--limit에는 양의 정수가 필요합니다.');
  if (opts.before !== undefined) {
    const match = /^(\d{4})-(\d\d)-(\d\d)T\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.exec(opts.before);
    const year = Number(match?.[1]);
    const month = Number(match?.[2]);
    const day = Number(match?.[3]);
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if (!match || month < 1 || month > 12 || day < 1 || day > days[month - 1]! || !Number.isFinite(Date.parse(opts.before))) {
      throw new Error('--before에는 유효한 ISO 시각이 필요합니다.');
    }
  }
  let rows: ScheduleRunRow[];
  if (read) {
    rows = read(id, { limit, ...(opts.before !== undefined ? { before: opts.before } : {}) });
  } else {
    const { openSchedulesDb } = await import('../domains/schedule-registry.js');
    const { listScheduleRuns } = await import('../domains/schedule-runs.js');
    const db: Database = openSchedulesDb();
    try {
      rows = listScheduleRuns(db, id, { limit, ...(opts.before !== undefined ? { before: opts.before } : {}) });
    } finally {
      db.close();
    }
  }
  if (opts.json) {
    await writeStdoutJson(JSON.stringify(rows, null, 2) + '\n');
    return;
  }
  ui.header(`schedule runs ${id} (${rows.length})`);
  console.log('  KST                  상태    exit  소요      via       runId');
  for (const row of rows) {
    const kst = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(new Date(row.fired_at));
    const exit = row.exit === null ? '-' : String(row.exit);
    const duration = row.duration_ms === null ? '-' : `${row.duration_ms}ms`;
    console.log(`  ${kst}  ${row.status.padEnd(6)}  ${exit.padEnd(4)}  ${duration.padEnd(8)}  ${row.via.padEnd(8)}  ${row.run_id ?? '-'}`);
  }
}

/** HOST-SCHEDULE-INTERNAL: `schedule migrate --to-triggers` — classify a crontab into trigger candidates (dry-run only). */
async function runMigrateToTriggers(o: { crontabFile?: string; out?: string; apply?: boolean; json?: boolean }): Promise<void> {
  const { migrateCrontabToTriggers, loadHostSchedulePolicy } = await import('../loops/host-schedule-migrate.js');
  // HOST-SCHEDULE-APPLY: --apply writes every trigger YAML (repo ⊕ ops share) where the policy folders say — the ops trigger
  // folder {seatState}/OPS/triggers, never this checkout (they copy a real crontab). Host-neutral ({home} · {runtimeRoot}).
  // Still no registration, crontab untouched.
  let dirs: { repo: string; ops: string } | undefined;
  if (o.apply) {
    const { isAbsolute, join, resolve } = await import('node:path');
    const { seatStateRoot } = await import('../loops/trigger-cli.js');
    const root = resolve(import.meta.dir, '../..');
    const folders = loadHostSchedulePolicy(root).folders;
    const at = (folder: string): string => { const p = folder.replaceAll('{seatState}', seatStateRoot()); return isAbsolute(p) ? p : join(root, p); };
    dirs = { repo: at(folders.repo), ops: at(folders.ops) };
  }
  const crontab = o.crontabFile ? await readFile(o.crontabFile, 'utf8') : (await import('../domains/schedule-registry.js')).readCrontab();
  let registeredIds: Set<string> | undefined;
  try {
    const { openTriggerRegistry, listLiveTriggers } = await import('../loops/trigger-registry.js');
    const { effectiveInstanceRoot } = await import('../instance/resolve.js');
    const db = openTriggerRegistry(effectiveInstanceRoot());
    try { registeredIds = new Set(listLiveTriggers(db).map(r => r.graphId)); } finally { db.close(); }
  } catch { /* the registry is advisory here: without it nothing is marked «registered» */ }
  const { homedir } = await import('node:os');
  const report = migrateCrontabToTriggers({ crontab, ...(registeredIds ? { registeredIds } : {}), ...(o.out ? { out: o.out } : {}),
    // ids and payloads are always host-neutral ({home} · {runtimeRoot}) so the table, --out and --apply name the same graph ids
    home: homedir(), ...(dirs ? { dirs } : {}) });
  if (o.json) { await writeStdoutJson(JSON.stringify(report) + '\n'); return; }
  console.log('line\tbucket\trule\tfolder\tcron\tgraph\tpayload');
  for (const r of report.rows) console.log(`${r.line}\t${r.bucket}\t${r.rule}\t${r.folder ?? '-'}\t${r.cron}${r.timeZone ? ` (${r.timeZone})` : ''}\t${r.graphId ?? '-'}\t${r.payload.slice(0, 100)}`);
  const s = report.summary;
  console.log(`\n${s.lines} lines → hq ${s.hq} · host ${s.host} · outside ${s.outside} · retire ${s.retire} (repo ${s.repo} · ops ${s.ops}) — crontab untouched · nothing registered${report.written.length ? ` · ${report.written.length} trigger YAML written under ${dirs ? (dirs.repo === dirs.ops ? dirs.ops : `${dirs.repo} ⊕ ${dirs.ops}`) : o.out}` : ''}`);
}

export function registerScheduleCommands(program: Command): void {
  const scheduleCmd = program.command('schedule')
    .description('스케줄/크론 CRUD (registry·crontab·기억 정합). --json 으로 프로그래매틱 소비.');

scheduleCmd.command('verify-leftover-retirement <evidence-file> <approved-scopes-file>')
  .description('Verify OP approval, removal receipts, and a fresh schedule time map for the leftover retirement')
  .action(async (file: string, approvedScopesFile: string) => {
    const { verifyLeftoverScheduleRetirement } = await import('../loops/leftover-schedule-retirement.js');
    const [evidence, scopes] = await Promise.all([readFile(file, 'utf8'), readFile(approvedScopesFile, 'utf8')]);
    const result = verifyLeftoverScheduleRetirement(JSON.parse(evidence), JSON.parse(scopes));
    await writeStdoutJson(JSON.stringify(result) + '\n');
    if (!result.ok) process.exitCode = 1;
  });

scheduleCmd.command('list').description('전체 크론 조회(category 필터)')
  .option('--category <cat>', 'ingest|monitor|report|alert|digest|maintenance')
  .option('--json', 'JSON 출력(프로그래매틱)')
  .action((o: ScheduleOpts) => runSchedule('list', o));
scheduleCmd.command('inspect <id>').description('상세 + 최근발송(surface_events 회상·S3 폐루프)')
  .option('--json').action((id: string, o: ScheduleOpts) => runSchedule('inspect', { ...o, id }));
scheduleCmd.command('runs <id>').description('스케줄 실행 이력(최신순)')
  .option('--limit <N>', '최대 조회 수(기본 20)')
  .option('--before <ISO>', '이 시각 이전 실행만 조회')
  .option('--json', 'JSON 출력')
  .action((id: string, o: ScheduleRunsOpts) => runScheduleRuns(id, o));
scheduleCmd.command('create').description('신규 크론(cron 식 + command). 자동 백업·cd/bun/로그 보강.')
  .option('--cron <expr>', 'cron 식(예: "0 7 * * *")')
  .option('--command <cmd>', 'command(예: "scripts/foo.ts --x")')
  .option('--dry-run', '명세에서 등록 계획만 산출하고 등록하지 않음')
  .option('--from <path>', '명세 문서에서 등록 계획을 읽음(--dry-run이면 계획만 산출)')
  .option('--apm <id>', '오토파일럿 미션 fan-in 태깅(관측성·autopilot_id)')
  .option('--json').action((o: ScheduleOpts) => {
    if (!o.dryRun && !o.from && (!o.cron || !o.command)) throw new Error('create에는 --cron과 --command가 필요합니다.');
    return runSchedule('create', o);
  });
scheduleCmd.command('update <id>').description('cron 시간 변경')
  .requiredOption('--cron <expr>', '새 cron 식').option('--json')
  .action((id: string, o: ScheduleOpts) => runSchedule('update', { ...o, id }));
scheduleCmd.command('enable <id>').description('잡 켜기').option('--json')
  .action((id: string, o: ScheduleOpts) => runSchedule('enable', { ...o, id }));
scheduleCmd.command('disable <id>').description('잡 끄기(주석)').option('--json')
  .action((id: string, o: ScheduleOpts) => runSchedule('disable', { ...o, id }));
scheduleCmd.command('delete <id>').description('삭제(자동 백업·복구 가능). 기본 dry-run·--yes 적용').option('--yes', '적용(기본 dry-run)').option('--json')
  .action((id: string, o: ScheduleOpts) => runSchedule('delete', { ...o, id }));
scheduleCmd.command('wrap [id]').description('★관측성 래핑 — bun .ts 크론을 cron-run.ts 로 감싸 파이어 시 3계층(logs.db·레지스트리·자기기억) 기록. id 생략=전 .ts 크론. 기본 dry-run·--yes 적용(백업 자동·unwrap-aware id 승계·가역)').option('--yes', '적용(기본 dry-run)').option('--json')
  .action((id: string | undefined, o: ScheduleOpts) => runSchedule('wrap', { ...o, ...(id ? { id } : {}) }));
scheduleCmd.command('unwrap [id]').description('관측성 래퍼 제거(가역) — id 생략=전 래핑 크론. 기본 dry-run·--yes 적용').option('--yes', '적용(기본 dry-run)').option('--json')
  .action((id: string | undefined, o: ScheduleOpts) => runSchedule('unwrap', { ...o, ...(id ? { id } : {}) }));
scheduleCmd.command('migrate [id]').description('fabric Schedule Trigger 로 이관(elanous 데몬 발화·Mission Fabric B안). 기본 dry-run·--yes 적용 · --to-triggers = 호스트 crontab 전체를 트리거 후보(hq/host/폐기)로 분류(dry-run 전용)')
  .option('--yes', '적용(기본 dry-run)').option('--json')
  .option('--to-triggers', 'HOST-SCHEDULE-INTERNAL: crontab 줄마다 트리거 후보 표(읽기 전용 · crontab 은 건드리지 않는다)')
  .option('--crontab-file <path>', '--to-triggers: 이 파일을 crontab 대신 읽는다(픽스처·다른 호스트 사본)')
  .option('--out <dir>', '--to-triggers: 후보 트리거 YAML 을 이 폴더에 쓴다(graphs/ 아님 · 등록 안 함)')
  .option('--apply', '--to-triggers: 트리거 YAML 전부(저장소 몫 ⊕ 운영 몫)를 {seatState}/OPS/triggers 에 쓴다(저장소에 커밋하지 않음 · 등록·crontab 변경 없음)')
  .action(async (id: string | undefined, o: ScheduleOpts & { toTriggers?: boolean; crontabFile?: string; out?: string; apply?: boolean }) => {
    if (o.toTriggers) { await runMigrateToTriggers(o); return; }
    if (!id) throw new Error('migrate 에는 <id> 가 필요하다(또는 --to-triggers).');
    return runSchedule('migrate', { ...o, id });
  });
scheduleCmd.command('adopt <id>').description('=migrate 별칭(schedule-runner 은퇴로 통합). 기본 dry-run·--yes 적용').option('--yes', '적용(기본 dry-run)').option('--json')
  .action((id: string, o: ScheduleOpts) => runSchedule('adopt', { ...o, id }));
scheduleCmd.command('release <id>').description('crontab 실행으로 복원. 기본 dry-run·--yes 적용').option('--yes', '적용(기본 dry-run)').option('--json')
  .action((id: string, o: ScheduleOpts) => runSchedule('release', { ...o, id }));
scheduleCmd.command('retarget').description('크론 cd <folder> 일괄 교체 — --from 폴더를 --to 폴더로. 기본 dry-run·--yes 적용(백업 자동). 대상 폴더가 없으면 에러.')
  .option('--from <folder>', '바꿀 원본 폴더(cd 경로)')
  .option('--to <folder>', '새 대상 폴더(존재해야 함)')
  .option('--only <ids>', '이 잡들만(쉼표 구분 · schedule list 의 id 접두 또는 이름 · 각각 정확히 하나에 맞아야 함)')
  .option('--yes', '적용(기본 dry-run)')
  .option('--json')
  .action((o: ScheduleOpts) => runSchedule('retarget', o));
scheduleCmd.command('repair').description('실패(rc≠0) 잡 수리/✋ 격리 및 같은 분 충돌 분산(graphs/policies/schedule-repair.yaml). 기본 dry-run·--yes 적용.')
  .option('--repo <dir>', 'repo-audit-weekly 가 실행할 git 체크아웃 경로')
  .option('--yes', '적용(기본 dry-run)')
  .option('--json')
  .action((o: ScheduleOpts) => runSchedule('repair', o));
}
