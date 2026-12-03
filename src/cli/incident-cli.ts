// INCIDENT-MODE CLI surface (`eln incident open | status | assign | report | close`).
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Command } from 'commander';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { debug } from '../debug/log.js';
import {
  assignIncidentEmergencyCells,
  checkIncidentReportDue,
  closeIncident,
  defaultIncidentModePolicyPath,
  inspectActiveIncidentState,
  loadIncidentModePolicy,
  openIncident,
  postIncidentReport,
  type IncidentMailSink,
  type IncidentNotifySink,
} from '../ops/incident-mode.js';
import { openMsgStore } from '../msg/msg-store.js';
import { resolveSeatId } from '../tui/seat-mail-boot.js';
import { sendTelegramReport } from '../telegram-report.js';
import { getUserConfig } from '../user-config.js';

export interface IncidentCliDeps {
  readonly stateRoot: string;
  readonly policyPath: string;
  readonly defaultSeat: string;
  readonly seats?: readonly string[];
  readonly postMail?: IncidentMailSink;
  readonly notify?: IncidentNotifySink;
  readonly now?: () => Date;
}

export interface IncidentCliResult {
  readonly exitCode: number;
  readonly output: string;
  readonly data?: unknown;
}

function parseFlag(argv: readonly string[], name: string): string | undefined {
  const idx = argv.indexOf(name);
  if (idx < 0 || idx + 1 >= argv.length) return undefined;
  return argv[idx + 1];
}

function parseMultiFlag(argv: readonly string[], name: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length - 1; i++) {
    if (argv[i] === name) out.push(argv[i + 1]!);
  }
  return out;
}

export function runIncidentCli(argv: readonly string[], deps: IncidentCliDeps): IncidentCliResult {
  const sub = (argv[0] ?? 'status').trim().toLowerCase();
  const rest = argv.slice(1);
  const asJson = rest.includes('--json');

  try {
    if (sub === 'status') {
      const now = deps.now;
      const inspected = inspectActiveIncidentState(deps.stateRoot, now);
      if (!inspected.ok) {
        const payload = { readFailed: true, error: inspected.error, path: inspected.path };
        return {
          exitCode: 1,
          output: asJson ? JSON.stringify(payload, null, 2) : `INCIDENT READ ERROR: ${inspected.error}`,
          data: payload,
        };
      }
      const active = inspected.state;
      const due = checkIncidentReportDue(deps.stateRoot, now ? now() : new Date());
      const payload = { active, due };
      return {
        exitCode: 0,
        output: asJson
          ? JSON.stringify(payload, null, 2)
          : active
            ? `INCIDENT OPEN: ${active.id} [${active.severity}] commander=${active.commander} landFrozen=${active.frozen.land} railFrozen=${active.frozen.rail} nextReportDue=${active.nextReportDueAt}`
            : 'INCIDENT CLOSED: normal operations',
        data: payload,
      };
    }

    if (sub === 'open') {
      const policy = loadIncidentModePolicy(deps.policyPath);
      const summary = parseFlag(rest, '--summary') ?? '';
      const commander = parseFlag(rest, '--commander');
      const openedBy = parseFlag(rest, '--by') ?? deps.defaultSeat;
      const severity = parseFlag(rest, '--severity') === 'P1' ? 'P1' : 'P0';
      const incidentId = parseFlag(rest, '--id');
      const crownDirective = parseFlag(rest, '--crown-directive');
      const emergencyCells = parseMultiFlag(rest, '--cell');
      const state = openIncident({
        stateRoot: deps.stateRoot,
        policy,
        incidentId,
        openedBy,
        commander,
        summary,
        severity,
        emergencyCells,
        crownDirective,
        seats: deps.seats,
        postMail: deps.postMail,
        notify: deps.notify,
        now: deps.now,
      });
      return {
        exitCode: 0,
        output: asJson ? JSON.stringify(state, null, 2) : `opened ${state.id} (commander=${state.commander})`,
        data: state,
      };
    }

    if (sub === 'assign') {
      const actor = parseFlag(rest, '--by') ?? deps.defaultSeat;
      const cells = parseMultiFlag(rest, '--cell');
      const state = assignIncidentEmergencyCells({ stateRoot: deps.stateRoot, actor, cells, now: deps.now });
      return {
        exitCode: 0,
        output: asJson ? JSON.stringify(state, null, 2) : `assigned emergency cells: ${state.emergencyCells.join(', ')}`,
        data: state,
      };
    }

    if (sub === 'report') {
      const actor = parseFlag(rest, '--by') ?? deps.defaultSeat;
      const status = parseFlag(rest, '--status') ?? '';
      const nextAction = parseFlag(rest, '--next') ?? '';
      const eta = parseFlag(rest, '--eta') ?? '';
      if (!status || !nextAction || !eta) {
        return { exitCode: 1, output: 'incident report requires --status, --next, and --eta' };
      }
      const res = postIncidentReport({
        stateRoot: deps.stateRoot,
        actor,
        status,
        nextAction,
        eta,
        notify: deps.notify,
        now: deps.now,
      });
      return {
        exitCode: 0,
        output: asJson ? JSON.stringify(res, null, 2) : res.entry.line,
        data: res,
      };
    }

    if (sub === 'close') {
      const closedBy = parseFlag(rest, '--by') ?? deps.defaultSeat;
      const rootCause = parseFlag(rest, '--root-cause') ?? '';
      const rootCauseCell = parseFlag(rest, '--root-cause-cell');
      const summary = parseFlag(rest, '--summary');
      const receipt = closeIncident({
        stateRoot: deps.stateRoot,
        closedBy,
        rootCause,
        rootCauseCell,
        summary,
        seats: deps.seats,
        postMail: deps.postMail,
        notify: deps.notify,
        now: deps.now,
      });
      return {
        exitCode: 0,
        output: asJson ? JSON.stringify(receipt, null, 2) : `closed ${receipt.id} · retro=${receipt.retroPath}`,
        data: receipt,
      };
    }

    return { exitCode: 1, output: `unknown incident subcommand: ${sub}` };
  } catch (error) {
    return { exitCode: 1, output: error instanceof Error ? error.message : String(error) };
  }
}

export interface IncidentCommandDeps extends Partial<IncidentCliDeps> {
  readonly out?: (line: string) => void;
  readonly err?: (line: string) => void;
}

function defaultIncidentMailSink(): IncidentMailSink {
  return (mail) => {
    try {
      const store = openMsgStore();
      try {
        store.post({
          from: mail.from,
          to: mail.to,
          kind: mail.kind,
          intent: 'alert',
          priority: mail.priority,
          body: mail.body,
          refs: [`incident:${mail.announce}`],
          ...(mail.crownDirective ? { crownDirective: mail.crownDirective } : {}),
        });
      } finally {
        store.close();
      }
    } catch { /* fail-open on secondary broadcast so incident state always commits */ }
  };
}

function defaultIncidentNotifySink(): IncidentNotifySink {
  return (line) => {
    try {
      void Promise.resolve(sendTelegramReport(getUserConfig(), line, { markdown: false, kind: 'op-report' }))
        .catch((err) => {
          try { debug.log('incident', 'notify-failed', { error: err instanceof Error ? err.message : String(err) }); }
          catch { /* observability is fail-open */ }
        });
    } catch (err) {
      try { debug.log('incident', 'notify-failed', { error: err instanceof Error ? err.message : String(err) }); }
      catch { /* observability is fail-open */ }
    }
  };
}

function resolveLiveIncidentDeps(overrides: IncidentCommandDeps = {}): IncidentCliDeps {
  const envSeat = process.env.ELANOUS_TRACK?.trim();
  const seat = (envSeat && envSeat.length > 0 ? envSeat : resolveSeatId(process.cwd())) ?? 'OP';
  const packagedPolicy = defaultIncidentModePolicyPath(join(import.meta.dir, '../..'));
  return {
    stateRoot: overrides.stateRoot ?? elanousStateRoot(),
    policyPath: overrides.policyPath ?? (existsSync(packagedPolicy) ? packagedPolicy : defaultIncidentModePolicyPath(process.cwd())),
    defaultSeat: overrides.defaultSeat ?? seat.toUpperCase(),
    seats: overrides.seats ?? ['ALL'],
    postMail: overrides.postMail ?? defaultIncidentMailSink(),
    notify: overrides.notify ?? defaultIncidentNotifySink(),
    ...(overrides.now ? { now: overrides.now } : {}),
  };
}

function emitIncidentResult(res: IncidentCliResult, deps: IncidentCommandDeps): void {
  const write = res.exitCode === 0
    ? (deps.out ?? ((line: string) => console.log(line)))
    : (deps.err ?? ((line: string) => console.error(line)));
  write(res.output);
  process.exitCode = res.exitCode;
}

export function registerIncidentCommand(program: Command, deps: IncidentCommandDeps = {}): void {
  const incidentCmd = program.command('incident').description('Codified P0/P1 emergency incident mode (open · assign · report · close · status)');

  incidentCmd.command('status').description('show active incident state and report due timer')
    .option('--json', 'machine-readable JSON')
    .action((opts: { json?: boolean }) => {
      emitIncidentResult(runIncidentCli(['status', ...(opts.json ? ['--json'] : [])], resolveLiveIncidentDeps(deps)), deps);
    });

  incidentCmd.command('open').description('open a P0/P1 emergency incident (freezes land/rail and appoints commander)')
    .requiredOption('--summary <text>', 'incident summary')
    .option('--by <seat>', 'opener seat')
    .option('--commander <seat>', 'single incident commander')
    .option('--severity <level>', 'P0 | P1', 'P0')
    .option('--cell <cells...>', 'emergency repair cell id(s)')
    .option('--id <id>', 'explicit incident id')
    .option('--crown-directive <id>', 'crown directive id')
    .option('--json', 'machine-readable JSON')
    .action((opts: { summary: string; by?: string; commander?: string; severity?: string; cell?: string[]; id?: string; crownDirective?: string; json?: boolean }) => {
      const argv: string[] = ['open', '--summary', opts.summary];
      if (opts.by) argv.push('--by', opts.by);
      if (opts.commander) argv.push('--commander', opts.commander);
      if (opts.severity) argv.push('--severity', opts.severity);
      if (opts.id) argv.push('--id', opts.id);
      if (opts.crownDirective) argv.push('--crown-directive', opts.crownDirective);
      for (const rawCell of opts.cell ?? []) {
        for (const c of rawCell.split(',').map((s) => s.trim()).filter(Boolean)) argv.push('--cell', c);
      }
      if (opts.json) argv.push('--json');
      emitIncidentResult(runIncidentCli(argv, resolveLiveIncidentDeps(deps)), deps);
    });

  incidentCmd.command('assign').description('assign emergency repair cells (unblocks steward priority routing and repair landing)')
    .requiredOption('--cell <cells...>', 'emergency repair cell id(s)')
    .option('--by <seat>', 'actor seat (commander or opener)')
    .option('--json', 'machine-readable JSON')
    .action((opts: { cell: string[]; by?: string; json?: boolean }) => {
      const argv: string[] = ['assign'];
      if (opts.by) argv.push('--by', opts.by);
      for (const rawCell of opts.cell) {
        for (const c of rawCell.split(',').map((s) => s.trim()).filter(Boolean)) argv.push('--cell', c);
      }
      if (opts.json) argv.push('--json');
      emitIncidentResult(runIncidentCli(argv, resolveLiveIncidentDeps(deps)), deps);
    });

  incidentCmd.command('report').description('post a scheduled status/next-action/ETA report and advance the next-due timer')
    .requiredOption('--status <text>', 'current status')
    .requiredOption('--next <text>', 'next action')
    .requiredOption('--eta <text>', 'estimated resolution ETA')
    .option('--by <seat>', 'actor seat (commander or opener)')
    .option('--json', 'machine-readable JSON')
    .action((opts: { status: string; next: string; eta: string; by?: string; json?: boolean }) => {
      const argv: string[] = ['report', '--status', opts.status, '--next', opts.next, '--eta', opts.eta];
      if (opts.by) argv.push('--by', opts.by);
      if (opts.json) argv.push('--json');
      emitIncidentResult(runIncidentCli(argv, resolveLiveIncidentDeps(deps)), deps);
    });

  incidentCmd.command('close').description('close active incident with mandatory root cause and retro archival')
    .requiredOption('--root-cause <text>', 'root cause summary')
    .option('--by <seat>', 'closer seat (commander or opener)')
    .option('--root-cause-cell <id>', 'follow-up cell id')
    .option('--summary <text>', 'closure summary note')
    .option('--json', 'machine-readable JSON')
    .action((opts: { rootCause: string; by?: string; rootCauseCell?: string; summary?: string; json?: boolean }) => {
      const argv: string[] = ['close', '--root-cause', opts.rootCause];
      if (opts.by) argv.push('--by', opts.by);
      if (opts.rootCauseCell) argv.push('--root-cause-cell', opts.rootCauseCell);
      if (opts.summary) argv.push('--summary', opts.summary);
      if (opts.json) argv.push('--json');
      emitIncidentResult(runIncidentCli(argv, resolveLiveIncidentDeps(deps)), deps);
    });
}
