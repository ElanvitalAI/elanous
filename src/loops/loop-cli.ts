import { stageLabel } from '../org/stage-label.js';
import type { Command } from 'commander';
import { writeStdoutJson } from '../cli/stdout-json.js';
import { listAllLoops, listLoops, loopStatus, runLoop, runLoopCron, setLoopEnabled, unregisteredCronLoops, type AllLoopEntry, type LoopRegistryOptions } from './registry.js';
import { checkLoops, countLoopStates, entriesFromRegistry, LOOP_STATES, notifyOwners, observeLoopCheck, pruneJudgment, pruneText, publishJsonAtomic, type RegistryAdapterDeps } from './checker.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { verifyLoopPackage } from './package/verify.js';
import { loopActivity } from './activity.js';
import { registerTriggerCommands } from './trigger-cli.js';
import { enterMailDoor } from '../kit/mail-door/index.js';

async function output(value: unknown, json: boolean): Promise<void> {
  if (json) await writeStdoutJson(JSON.stringify(value) + '\n');
  else console.log(typeof value === 'string' ? value : JSON.stringify(value, null, 2));
}

function handle(action: () => Promise<void> | void): Promise<void> {
  return Promise.resolve().then(action).catch(error => {
    console.error(`loop: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}

function allLoopTable(entries: AllLoopEntry[]): void {
  console.log('id\t층\t주인 자리\t모드\t기대 주기\t호스트\t울타리 역할\t관측 카테고리\t마지막 실행\t메시지 주소\t답글 몸\t깨움\t깨움 출처\t안 읽은 글');
  for (const entry of entries) {
    const interval = entry.expectEveryMinutes === undefined ? '모름'
      : entry.cronIrregular ? `불규칙 · 최대 ${entry.expectEveryMinutes}분` : `${entry.expectEveryMinutes}분`;
    console.log([entry.id, entry.kind, entry.owner ?? '모름', entry.mode ?? '모름', interval,
      entry.host ?? '모름', entry.fenceRole ?? '모름', entry.observationCategory ?? '모름', entry.lastRunAt ?? '모름',
      entry.msgAddress ?? '—', entry.replyBody ?? 'none', entry.wake ?? 'none', entry.wakeSource === 'unresolved' ? '모름' : entry.wakeSource ?? '—', entry.unreadCount ?? '모름'].join('\t'));
  }
}

export function registerLoopCommands(program: Command, checkerDeps: RegistryAdapterDeps & { root?: string; registryOptions?: LoopRegistryOptions } = {}): void {
  const loop = program.command('loop').description('Inspect and control graph-backed loop agents');
  // LOOP-AGENT v2 generic shell (대표 11-27 «감독자들을 루프 에이전트 v2 로»): eln loop agent list | <id> card|status|tick|voice|memory|knowhow|lesson.
  (require('../loop-agent/cli.js') as typeof import('../loop-agent/cli.js')).registerAgentCommands(loop);
  // CORE-ELAN-DUTY-SLA-RECOVERY: eln loop homeostasis spec|gate|inner|outer|kit|status|ladder|probe (src/kit/homeostasis).
  (require('../kit/homeostasis/cli.js') as typeof import('../kit/homeostasis/cli.js')).registerHomeostasisCommands(loop);
  loop.command('list').option('--all', 'Show the full loop registry').option('--json', 'Print JSON')
    .action((opts: { all?: boolean; json?: boolean }) => handle(async () => {
      if (!opts.all) { await output(listLoops(checkerDeps.registryOptions), !!opts.json); return; }
      const registryOpts = checkerDeps.registryOptions ?? {};
      const entries = listAllLoops(registryOpts);
      if (opts.json) { await output(entries, true); return; }
      allLoopTable(entries);
      const missing = unregisteredCronLoops(entries, registryOpts);
      if (missing.length) console.log(`미등록 ${missing.length}: ${missing.map(row => `${row.id} (${row.command})`).join(', ')}`);
    }));
  loop.command('activity').description('Read loop and seat activity in a time window (default: last 24h)')
    .option('--since <duration-or-date>', 'Start of window: duration (e.g. 24h) or ISO date', '24h')
    .option('--json', 'Print JSON')
    .action((opts: { since: string; json?: boolean }) => handle(async () => {
      const activity = loopActivity({ since: opts.since, root: checkerDeps.root ?? effectiveInstanceRoot() });
      if (opts.json) { await output(activity, true); return; }
      console.log(`Loop activity ${activity.since} → ${activity.until}`);
      console.log(`${activity.nodes.length} nodes · ${activity.edges.length} edges`);
      console.log('Nodes (id · state · events · last activity)');
      for (const node of activity.nodes) console.log(`${node.id} · ${node.state ?? '—'} · ${node.events} · ${node.lastAt ?? '—'}`);
      console.log('Edges (from → to · kind · count · last activity)');
      for (const edge of activity.edges) console.log(`${edge.from} → ${edge.to} · ${edge.kind} · ${edge.count} · ${edge.lastAt}`);
    }));
  loop.command('status [id]').option('--all', 'Check all registered loops')
    .option('--json', 'Print JSON').option('--notify', 'Queue late/failing loops for their owners')
    .option('--prune', 'Judge idle retire · unregistered cleanup · sibling folding · alive ≤ 25')
    .option('--out <path>', 'With --all: publish the JSON report to this file atomically (temp + rename; never empty)')
    .action((id: string | undefined, opts: { all?: boolean; json?: boolean; notify?: boolean; prune?: boolean; out?: string }) => handle(async () => {
      if (!opts.all) {
        if (opts.out) throw new Error('loop status --out requires --all');
        if (!id) throw new Error('loop status requires an id or --all');
        await output(loopStatus(id), !!opts.json);
        return;
      }
      if (id) throw new Error('loop status --all does not take an id');
      const now = checkerDeps.now ?? new Date();
      const root = checkerDeps.root ?? effectiveInstanceRoot();
      const registryOpts = checkerDeps.registryOptions;
      const { entries, scope } = entriesFromRegistry({ ...checkerDeps, now,
        listAllLoops: checkerDeps.listAllLoops ?? (registryOpts ? () => listAllLoops(registryOpts) : undefined) });
      const results = checkLoops(entries, now);
      const counts = countLoopStates(results);
      const prune = pruneJudgment(results, { now });
      observeLoopCheck(results, scope, { root, now });
      if (opts.notify) notifyOwners(results, { root, now });
      if (opts.out) publishJsonAtomic(opts.out, { results, counts, scope, prune });
      if (opts.json) { await output({ results, counts, scope, prune }, true); return; }
      console.log('id\tstate\tlast run\texpected interval\towner\treason');
      for (const result of results) console.log(`${result.id}\t${result.state}\t${result.lastRunAt ?? '—'}\t${result.expectEveryMinutes === undefined ? '—' : `${result.expectEveryMinutes}m`}\t${stageLabel(result.owner ?? '—')}\t${result.reason}`);
      console.log(`${LOOP_STATES.map(state => `${state} ${counts[state]}`).join(' · ')} · scope ${scope}`);
      if (opts.prune) console.log(pruneText(prune));
    }));
  for (const [name, enabled] of [['start', true], ['stop', false]] as const) {
    loop.command(`${name} <id>`).option('--yes', 'Apply the crontab change (otherwise preview only)')
      .option('--json', 'Print JSON')
      .action((id: string, opts: { yes?: boolean; json?: boolean }) => handle(async () => {
        await output(await setLoopEnabled(id, enabled, !!opts.yes), !!opts.json);
      }));
  }
  // JUD #117698: crontab lines must not let the shell open the loop log (`>> … 2>&1`). The registered
  // line runs `… loop cron <id> --graph <file> --state-root <dir>` — this wrapper owns the guarded
  // open, pipes the graph child's stdout+stderr onto that descriptor, and propagates its exit status.
  loop.command('cron <id>').description('Run one loop graph cron through the guarded log open (crontab entry point)')
    .requiredOption('--graph <file>', 'Graph YAML path relative to the project root')
    .requiredOption('--state-root <dir>', 'Instance state root that owns loop-logs')
    .action((id: string, opts: { graph: string; stateRoot: string }) => handle(async () => {
      enterMailDoor(`loop-cron:${id}`); // OP-SILENCE-TURN-MAIL — a cron loop posts as an automatic door, never a turn.
      const status = runLoopCron(id, opts.graph, opts.stateRoot);
      if (status !== 0) process.exitCode = status;
    }));
  loop.command('run <id>').option('--dry-run', 'Walk the graph without executing commands')
    .option('--json', 'Print JSON')
    .action((id: string, opts: { dryRun?: boolean; json?: boolean }) => handle(async () => {
      const state = await runLoop(id, !!opts.dryRun);
      await output(state, !!opts.json);
      if (state.status !== 'done' && state.status !== 'awaiting-approval') process.exitCode = 1;
    }));
  loop.command('package').description('Inspect a loop package without installing it')
    .command('verify <dir>').option('--json', 'Print JSON')
    .action((dir: string, opts: { json?: boolean }) => handle(async () => {
      const result = verifyLoopPackage(dir);
      if (opts.json) await output(result, true);
      else {
        if (result.ok) console.log('OK');
        else for (const error of result.errors) console.log(error);
        console.log(`loop-package ${String(result.merged?.id ?? '?')} ${String(result.merged?.version ?? '?')} ${result.ok ? 'ok' : 'refused'} errors=${result.errors.length}`);
      }
      if (!result.ok) process.exitCode = 1;
    }));
  registerTriggerCommands(loop);
  (require('../kit/supervisor-index/cli.js') as typeof import('../kit/supervisor-index/cli.js')).registerIndexCommand(loop);
  (require('../kit/supervisor-index/cli.js') as typeof import('../kit/supervisor-index/cli.js')).registerOwnersCommand(loop);
  // LOOP-AGENT-SPACE (대표 11-30 08:2x) — one loop agent's live view (its els tab · `els loop open <agent>`).
  (require('../loop-agent/v3/loop-view-cli.js') as typeof import('../loop-agent/v3/loop-view-cli.js')).registerViewCommand(loop);
  // LOOP-DUMP (대표 12-01 17:0x «조율자·루프 에이전트 활동 덤프 · 탭 수준의 디버깅 정보») — every coordinator ⊕ loop agent, one page each.
  (require('../loop-agent/v3/loop-dump-cli.js') as typeof import('../loop-agent/v3/loop-dump-cli.js')).registerDumpCommand(loop);
  (require('../loop-agent/v3/coord-probe-cli.js') as typeof import('../loop-agent/v3/coord-probe-cli.js')).registerProbeCommand(loop);
  // 판정 집사 (JUD-BUTLER · 0.3.38) — first loop agent v2.
  (require('../judge-butler/butler-cli.js') as typeof import('../judge-butler/butler-cli.js')).registerButlerCommands(loop);
  // 수호자 (guardian · 0.3.38) — second loop agent v2.
  (require('../guardian-agent/guardian-cli.js') as typeof import('../guardian-agent/guardian-cli.js')).registerGuardianCommands(loop);
  // Consumer loop agent templates (MARKET-CORE-LOOP-TEMPLATES · 0.4.9 P1)
  const templates = loop.command('templates').description('Consumer loop agent templates (LLM Cost Guardian, Repo Quality Gatekeeper, Task Butler)');
  templates.command('list').option('--json', 'Print JSON').action((opts: { json?: boolean }) => handle(async () => {
    const { listLoopAgentTemplates } = await import('../market/loop-templates.js');
    const items = listLoopAgentTemplates();
    if (opts.json) { await output(items, true); return; }
    for (const t of items) console.log(`${t.id}\t${t.name}\t${t.kpi.name}\tstrict-4/4`);
  }));
  templates.command('show <id>').option('--json', 'Print JSON').action((id: string, opts: { json?: boolean }) => handle(async () => {
    const { getLoopAgentTemplate } = await import('../market/loop-templates.js');
    const tpl = getLoopAgentTemplate(id);
    if (!tpl) throw new Error(`unknown loop template: ${id}`);
    await output(tpl, !!opts.json);
  }));
  templates.command('chat <id> <message>').option('--channel <ch>', 'Channel name', 'chat').option('--kpi <n>', 'Observed KPI value', '0').option('--json', 'Print JSON')
    .action((id: string, message: string, opts: { channel: string; kpi: string; json?: boolean }) => handle(async () => {
      const { getLoopAgentTemplate, respondInTemplateChannel } = await import('../market/loop-templates.js');
      const tpl = getLoopAgentTemplate(id);
      if (!tpl) throw new Error(`unknown loop template: ${id}`);
      const res = respondInTemplateChannel({ templateId: tpl.id, channel: opts.channel, message, observedKpi: Number(opts.kpi) });
      await output(opts.json ? res : res.reply, !!opts.json);
    }));
}
