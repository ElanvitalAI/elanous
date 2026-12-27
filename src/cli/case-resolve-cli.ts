// INCIDENT-CASE-RESOLVE-VERB — `eln case resolve <id> --cause '<line>'` writes a resolved row on
// `<stateRoot>/cases/incident.jsonl`. A resolved incident is not an open clock, so the next tick does not
// climb it to a CROWN card (the 60-minute auto-escalation walks only detected · acting rows).
import type { Command } from 'commander';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { readKnownSeatIds } from './seat-close.js';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { autoResolveSweep, changeOwner, loadIncidentPolicy, raise, resolve, tick, type AutoResolveFacts, type IncidentIo } from '../kit/incident/index.js';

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
  try {
    const closed = resolve(io, id, { by, why: evidence }, now());
    if (!closed) return { exitCode: 1, output: `case resolve refused: ${id} (unknown, already resolved, or ledger unavailable)` };
    return { exitCode: 0, output: `resolved ${closed.key} state=${closed.state}` };
  } catch (error) {
    return { exitCode: 1, output: `case resolve failed: ${id} (ledger read failed: ${error instanceof Error ? error.message : String(error)})` };
  }
}

/** `eln case auto-resolve [--dry-run]` — one sweep of the auto_resolve rules over the open incidents (the same sweep every live
 *  tick runs before it climbs). Facts: the live readers unless the caller passes its own (tests · sim). */
export function runCaseAutoResolve(deps: CaseResolveDeps & { readonly dryRun?: boolean; readonly facts?: AutoResolveFacts }): CaseResolveResult {
  const { policy, error } = loadIncidentPolicy();
  if (!policy) return { exitCode: 1, output: `incident policy unreadable: ${error ?? 'unknown'}` };
  if (!policy.autoResolve) return { exitCode: 1, output: 'incident policy has no auto_resolve rules' };
  const facts = deps.facts ?? (require('../kit/incident/live.js') as typeof import('../kit/incident/live.js')).liveAutoResolveFacts(deps.stateRoot);
  const io: IncidentIo = { stateRoot: deps.stateRoot, policy, facts };
  const r = autoResolveSweep(io, (deps.now ?? (() => new Date()))(), { dryRun: deps.dryRun === true });
  if (r.busy) return { exitCode: 1, output: 'auto-resolve refused: incident ledger busy' };
  const byRule = new Map<string, number>();
  for (const s of r.resolved) byRule.set(s.rule, (byRule.get(s.rule) ?? 0) + 1);
  const head = `${deps.dryRun ? 'would resolve' : 'resolved'} ${r.resolved.length} · kept open ${r.kept}${byRule.size ? ` (${[...byRule].map(([k, n]) => `${k} ${n}`).join(' · ')})` : ''}`;
  return { exitCode: 0, output: [head, ...r.resolved.map(s => `  ${s.key} — ${s.why}`)].join('\n') };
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
  caseCmd.command('change-owner')
    .description('hand an open incident to a known seat with a new deadline')
    .argument('<id>', 'incident id / key')
    .requiredOption('--owner <seat>', 'new owner seat')
    .requiredOption('--deadline <iso>', 'new deadline with timezone')
    .requiredOption('--cause <line>', 'reason for handoff')
    .action((id: string, opts: { owner: string; deadline: string; cause: string }) => {
      const owner = opts.owner.trim().toUpperCase();
      try {
        const known = readKnownSeatIds(homedir(), fileURLToPath(new URL('../../', import.meta.url)));
        if (!known.includes(owner)) throw new Error(`unknown seat ${owner}`);
        const { policy, error } = loadIncidentPolicy();
        if (!policy) throw new Error(`incident policy unreadable: ${error ?? 'unknown'}`);
        const changed = changeOwner({ stateRoot: deps.stateRoot ?? elanousStateRoot(), policy }, id, { owner, deadlineAt: opts.deadline, why: opts.cause, by: deps.by ?? 'HAND-05' }, (deps.now ?? (() => new Date()))());
        if (!changed) throw new Error('unknown or closed case, invalid deadline or empty cause, or ledger unavailable');
        console.log(`changed ${id} owner=${changed.owner} deadline=${changed.meta.deadlineAt}`);
        process.exitCode = 0;
      } catch (error) {
        console.error(`case change-owner refused: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
      }
    });
  caseCmd.command('auto-resolve')
    .description('close open incidents whose cause is gone (policy auto_resolve: retired host · KPI back in range · later readback met)')
    .option('--dry-run', 'list what would close · write nothing')
    .action((opts: { dryRun?: boolean }) => {
      const res = runCaseAutoResolve({ stateRoot: deps.stateRoot ?? elanousStateRoot(), dryRun: opts.dryRun === true, ...(deps.now ? { now: deps.now } : {}) });
      (res.exitCode === 0 ? console.log : console.error)(res.output);
      process.exitCode = res.exitCode;
    });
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
