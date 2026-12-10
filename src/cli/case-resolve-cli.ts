// INCIDENT-CASE-RESOLVE-VERB — `eln case resolve <id> --cause '<line>'` writes a resolved row on
// `<stateRoot>/cases/incident.jsonl`. A resolved incident is not an open clock, so the next tick does not
// climb it to a CROWN card (the 60-minute auto-escalation walks only detected · acting rows).
import type { Command } from 'commander';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { loadIncidentPolicy, raise, resolve, tick, type IncidentIo } from '../kit/incident/index.js';

export interface CaseResolveDeps {
  readonly stateRoot: string;
  readonly now?: () => Date;
  readonly by?: string;
}

export interface CaseResolveResult {
  readonly exitCode: number;
  readonly output: string;
}

export function runCaseResolve(argv: readonly string[], deps: CaseResolveDeps): CaseResolveResult {
  const id = (argv[0] ?? '').trim();
  const rest = argv.slice(1);
  const causeIdx = rest.indexOf('--cause');
  const evidenceIdx = rest.indexOf('--evidence');
  // --evidence remains an alias for scripts created before the cause wording was standardized.
  const evidence = (causeIdx >= 0 ? rest[causeIdx + 1] : evidenceIdx >= 0 ? rest[evidenceIdx + 1] : '')?.trim() ?? '';
  const byIdx = rest.indexOf('--by');
  const by = (byIdx >= 0 ? rest[byIdx + 1] : undefined)?.trim() || deps.by || 'HAND-05';
  if (!id || !evidence) {
    return { exitCode: 1, output: 'usage: eln case resolve <id> --cause \'<line>\' (or --evidence \'<line>\')' };
  }
  const { policy, error } = loadIncidentPolicy();
  if (!policy) return { exitCode: 1, output: `incident policy unreadable: ${error ?? 'unknown'}` };
  const io: IncidentIo = { stateRoot: deps.stateRoot, policy };
  const now = deps.now ?? (() => new Date());
  const closed = resolve(io, id, { by, why: evidence }, now());
  if (!closed) return { exitCode: 1, output: `case resolve refused: ${id} (unknown or already resolved)` };
  return { exitCode: 0, output: `resolved ${closed.key} state=${closed.state}` };
}

/** Synthetic door used by the sim: open a false readback incident, resolve it, then prove a later tick does not crown it. */
export function resolveSyntheticIncident(deps: CaseResolveDeps & { readonly id: string; readonly evidence: string }): {
  readonly resolved: boolean;
  readonly crownedAfter: readonly string[];
} {
  const { policy } = loadIncidentPolicy();
  if (!policy) return { resolved: false, crownedAfter: [] };
  const t0 = deps.now?.() ?? new Date('2026-12-07T21:35:00Z');
  const io: IncidentIo = { stateRoot: deps.stateRoot, policy };
  const opened = raise(io, { key: deps.id, owner: 'OP', severity: 'P1', detail: 'false readback', by: 'READBACK-WATCH' }, t0);
  if (opened.outcome !== 'opened') return { resolved: false, crownedAfter: [] };
  const closed = resolve(io, deps.id, { by: deps.by ?? 'HAND-05', why: deps.evidence }, new Date(t0.getTime() + 60_000));
  const later = tick(io, new Date(t0.getTime() + 61 * 60_000));
  return { resolved: closed?.state === 'resolved', crownedAfter: later.carded.filter(line => line.startsWith(`${deps.id}→`)) };
}

export function registerCaseResolveCommand(program: Command, deps: Partial<CaseResolveDeps> = {}): void {
  const caseCmd = program.command('case').description('Case ledger verbs (incident resolve)');
  caseCmd.command('resolve')
    .description('write a resolved row for one incident so the 60-minute CROWN climb skips it')
    .argument('<id>', 'incident id / key')
    .option('--cause <line>', 'why the incident is resolved')
    .option('--evidence <line>', 'legacy alias for --cause')
    .option('--by <seat>', 'resolver seat')
    .action((id: string, opts: { cause?: string; evidence?: string; by?: string }) => {
      const cause = opts.cause ?? opts.evidence;
      if (!cause) {
        console.error('usage: eln case resolve <id> --cause \'<line>\'');
        process.exitCode = 1;
        return;
      }
      const argv = [id, opts.cause ? '--cause' : '--evidence', cause, ...(opts.by ? ['--by', opts.by] : [])];
      const res = runCaseResolve(argv, { stateRoot: deps.stateRoot ?? elanousStateRoot(), ...(deps.now ? { now: deps.now } : {}), ...(deps.by ? { by: deps.by } : {}) });
      const write = res.exitCode === 0 ? console.log : console.error;
      write(res.output);
      process.exitCode = res.exitCode;
    });
}
