// INCIDENT-MODE CLI surface (`eln incident open | status | assign | report | close`).
import {
  assignIncidentEmergencyCells,
  checkIncidentReportDue,
  closeIncident,
  loadIncidentModePolicy,
  openIncident,
  postIncidentReport,
  readActiveIncident,
  type IncidentMailSink,
  type IncidentNotifySink,
} from '../ops/incident-mode.js';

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
      const active = readActiveIncident(deps.stateRoot);
      const due = checkIncidentReportDue(deps.stateRoot, deps.now ? deps.now() : new Date());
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
