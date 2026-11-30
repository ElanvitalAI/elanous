// RAIL-ACTOR-LEDGER — the rail stage ledger's CLI (kit/stage-ledger/rail on the shared stage-ledger kit · rail.yaml).
//   rail ledger [--host <h>] [--json] [--limit <n>] — the projection (who · why · what · rc) ⊕ rail.yaml's KPIs
//   rail run -- <command…>                         — the rail door for a wrapper script: request row (actor from env)
//                                                  → the command (stdio inherited) → result row (rc) · exit = the command's rc
import { spawnSync } from 'node:child_process';
import type { Command } from 'commander';
import type { RailEnv, RailSeams } from '../kit/stage-ledger/rail-live.js';

export interface RailLedgerCliDeps extends RailSeams {
  readonly out?: (line: string) => void;
  readonly err?: (line: string) => void;
  readonly env?: RailEnv;
  readonly spawn?: (argv: readonly string[], env: RailEnv) => number | null;
  readonly now?: () => Date;
}

export function railLedgerView(opts: { host?: string; json?: boolean; limit?: string }, deps: RailLedgerCliDeps = {}): number {
  const out = deps.out ?? ((l: string) => process.stdout.write(`${l}\n`));
  const { liveRailProjection } = require('../kit/stage-ledger/rail-live.js') as typeof import('../kit/stage-ledger/rail-live.js');
  const { loadRailPolicy, railKpis, entryLine, lastInstall } = require('../kit/stage-ledger/rail.js') as typeof import('../kit/stage-ledger/rail.js');
  const { policy, errors } = loadRailPolicy();
  if (!policy) { (deps.err ?? ((l: string) => process.stderr.write(`${l}\n`)))(`rail ledger: policy refused — ${errors.join(' · ')}`); return 2; }
  const proj = deps.stateRoot ? liveRailProjection({ host: opts.host ?? null }, deps.stateRoot) : liveRailProjection({ host: opts.host ?? null });
  const kpis = railKpis(policy, proj, (deps.now ?? (() => new Date()))());
  const limit = Math.max(1, Number.parseInt(opts.limit ?? '20', 10) || 20);
  if (opts.json) {
    out(JSON.stringify({ stage: 'rail', owner: policy.owner, host: opts.host ?? null, last: proj.last, lastInstall: lastInstall(policy, proj), lastByHost: proj.lastByHost, lastByKind: proj.lastByKind, kpis, entries: proj.entries.slice(-limit) }));
    return 0;
  }
  out(`${policy.title} · 주인 ${policy.owner} · 원장 ${proj.entries.length}건${opts.host ? ` · 호스트 ${opts.host}` : ''}`);
  out(`KPI ${Object.entries(kpis).map(([k, v]) => `${k}=${v ?? '—'}`).join(' · ')}`);
  for (const e of proj.entries.slice(-limit)) out(entryLine(e));
  if (!proj.entries.length) out('(원장 비어 있음)');
  return 0;
}

export async function railLedgerRun(argv: readonly string[], deps: RailLedgerCliDeps = {}): Promise<number> {
  const err = deps.err ?? ((l: string) => process.stderr.write(`${l}\n`));
  if (!argv.length) { err('rail run: give the command after -- (rail run -- <command…>)'); return 2; }
  const env = deps.env ?? process.env;
  const { liveRailDoor } = await import('../kit/stage-ledger/rail-live.js');
  const spawn = deps.spawn ?? ((a: readonly string[], e: RailEnv) => spawnSync(a[0]!, a.slice(1), { stdio: 'inherit', env: e as NodeJS.ProcessEnv }).status);
  const { out: _o, err: _e, spawn: _s, now: _n, ...seams } = deps;
  const r = await liveRailDoor({ kind: 'rail', door: 'rail run', target: env.ELANOUS_TARGET ?? null }, async (id) => {
    const rc = spawn(argv, { ...env, ELANOUS_STAGE_REQUEST: id });
    return { value: rc, rc, detail: argv.join(' ').slice(0, 300) };
  }, { ...seams, env });
  if (r.refused) { err(`rail run: refused — ${r.reason}${r.incidentKey ? ` · incident ${r.incidentKey}` : ''}`); return 78; }
  return r.value === null ? 1 : r.value;
}

export function registerRailLedgerCommand(program: Command): void {
  const cmd = program.command('rail').description('rail stage ledger — every install · rollback · self-update · update-all as one request row (actor · why · host) and one result row');
  cmd.command('ledger').description('rail stage ledger — who asked · why · what · rc (graphs/policies/stage-ledger/rail.yaml)')
    .option('--host <host>', 'only this host')
    .option('--json', 'machine-readable projection (last · lastByHost · lastByKind · kpis · entries)')
    .option('--limit <n>', 'entries shown', '20')
    .action((opts: { host?: string; json?: boolean; limit?: string }) => { process.exitCode = railLedgerView(opts); });
  cmd.command('run').description('the rail door for a wrapper: request row (actor from ELANOUS_ACTOR/ELANOUS_TRACK · reason ELANOUS_WHY) → command → result row (rc)')
    .argument('<command...>', 'the command after --')
    .action(async (argv: string[]) => { process.exitCode = await railLedgerRun(argv); });
}
