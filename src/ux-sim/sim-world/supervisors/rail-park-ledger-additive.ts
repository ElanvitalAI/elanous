import { healthyRailHandlers } from '../../../kit/ops-work/rail-fixture.js';
// SIM-WORLD supervisors · RAIL-PARK-LEDGER-ADDITIVE (0.4.12 P1 · OP)
// The real rail graph (graphs/ops/rail.yaml) runs in this scenario's universe on fake shell ports: no install, update-all or
// els restart ever runs for real. Two worlds per seed:
//   declared — a policy copy in the universe declares an adapter for one host → rail-park@1 park=enabled rows for that host,
//              park=unsupported rows for the other host, the legacy shell steps unchanged, the rail ends done.
//   repo     — the repo's own graphs/policies/rail-park.yaml with the default host list → legacy path + park=unsupported rows.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse, stringify } from 'yaml';
import { runGraph } from '../../../graph-runner/runner.js';
import { loadOpsWorkPolicy, readOpsHeader } from '../../../kit/ops-work/index.js';
import { readStepContext, runOpsStep, type ShellPort } from '../../../kit/ops-work/step.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const RAIL_GRAPH = join(REPO, 'graphs', 'ops', 'rail.yaml');
const PARK_POLICY = join(REPO, 'graphs', 'policies', 'rail-park.yaml');
const LEGACY_CALLS = ['fetch', 'install', 'trigger-register', 'ledger-rc', 'update-all', 'els-restart', 'all-hosts'];

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});

interface ParkWorld { readonly root: string; readonly runtime: string; readonly hosts: string | undefined }

async function runRail(w: ParkWorld): Promise<{ status: string; calls: string[]; rows: Array<Record<string, unknown>> }> {
  const calls: string[] = [];
  const shell: ShellPort = async (_body, o) => {
    const node = String(o.env.OPS_NODE);
    calls.push(node);
    return { rc: 0, stdout: `${node} done\n`, stderr: '', timedOut: false };
  };
  const policy = loadOpsWorkPolicy();
  const runBash = async (_body: string, opts: { env?: NodeJS.ProcessEnv }) => {
    const env: NodeJS.ProcessEnv = { ...process.env, ...opts.env, ELANOUS_ACTOR: 'OP' };
    delete env.RAIL_HOSTS;
    if (w.hosts !== undefined) env.RAIL_HOSTS = w.hosts;
    const { ctx, doc } = readStepContext(env);
    const r = await runOpsStep(ctx, doc, { shell, policy, header: readOpsHeader(doc).header, env, now: () => new Date('2026-12-12T05:00:00Z'),
      vars: { stateRoot: w.root, seatState: join(w.root, 'seat-state'), runtime: w.runtime },
      raise: () => 'opened', pidAlive: (pid) => pid === process.pid });
    return { stdout: `${JSON.stringify(r)}\n`, stderr: '', exitCode: 0 };
  };
  const run = await runGraph(RAIL_GRAPH, { quiet: true, deps: { root: w.root, inProcessHandlers: healthyRailHandlers, runBash } as never });
  const ledger = join(w.root, 'ops-graphs', 'rail.jsonl');
  const rows = existsSync(ledger) ? readFileSync(ledger, 'utf8').trim().split('\n').filter(Boolean).map(l => rec(JSON.parse(l))) : [];
  return { status: run.status, calls, rows };
}

const parkRows = (rows: Array<Record<string, unknown>>, park: string) =>
  rows.filter(r => r.contract === 'rail-park@1' && r.park === park && typeof r.host === 'string' && typeof r.service === 'string' && typeof r.railId === 'string');

async function sceneRailParkLedgerAdditive(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  if (!existsSync(PARK_POLICY)) return fail('no-policy', `${PARK_POLICY} absent — no adapter declaration for rail-park@1`);
  const repoPolicy = rec(parse(readFileSync(PARK_POLICY, 'utf8')));
  const services = ['els', 'self-implement', 'fleet', 'graph-runner'];

  // declared world: a policy copy that declares one host's adapter for every service.
  const declaredHost = `park-host-s${ctx.seed}`;
  const legacyHost = `legacy-host-s${ctx.seed}`;
  const runtime = join(ctx.universeRoot, 'runtime');
  mkdirSync(join(runtime, 'graphs', 'policies'), { recursive: true });
  writeFileSync(join(runtime, 'graphs', 'policies', 'rail-park.yaml'), stringify({ ...repoPolicy, adapters: { [declaredHost]: services } }));
  const declared = await runRail({ root: join(ctx.universeRoot, 'declared'), runtime, hosts: `${declaredHost} ${legacyHost}` });
  if (declared.status !== 'done') return fail('declared-rail-not-done', `declared world rail status ${declared.status}`);
  if (JSON.stringify(declared.calls) !== JSON.stringify(LEGACY_CALLS)) return fail('legacy-path-changed', `calls ${declared.calls.join('→')}`);
  const enabled = parkRows(declared.rows, 'enabled');
  const unsupported = parkRows(declared.rows, 'unsupported');
  const scopes = (rs: Array<Record<string, unknown>>) => rs.map(r => `${String(r.host)}/${String(r.service)}`).sort();
  const want = (h: string) => services.map(s => `${h}/${s}`).sort();
  if (JSON.stringify(scopes(enabled)) !== JSON.stringify(want(declaredHost))) return fail('declared-host-not-parked', `park=enabled ${scopes(enabled).join(',') || '(none)'}`);
  if (JSON.stringify(scopes(unsupported)) !== JSON.stringify(want(legacyHost))) return fail('undeclared-host-no-unsupported-row', `park=unsupported ${scopes(unsupported).join(',') || '(none)'}`);
  const stepsByNode = new Map(declared.rows.map(row => [row.nodeId, row]));
  const install = stepsByNode.get('install');
  if (!install || install.rc !== 0 || install.outcome !== 'ok') return fail('install-row-changed', JSON.stringify(install ?? null));

  // repo world: the shipped policy and the default host list — the legacy rail, rc 0, every scope unsupported.
  const repo = await runRail({ root: join(ctx.universeRoot, 'repo'), runtime: REPO, hosts: undefined });
  if (repo.status !== 'done') return fail('repo-rail-not-done', `repo world rail status ${repo.status}`);
  if (JSON.stringify(repo.calls) !== JSON.stringify(LEGACY_CALLS)) return fail('legacy-path-changed', `calls ${repo.calls.join('→')}`);
  if (parkRows(repo.rows, 'enabled').length) return fail('undeclared-parked', 'repo policy enabled rail-park@1 without a declared adapter');
  const repoUnsupported = scopes(parkRows(repo.rows, 'unsupported'));
  if (JSON.stringify(repoUnsupported) !== JSON.stringify(want('local'))) return fail('default-host-unsupported-rows', `park=unsupported ${repoUnsupported.join(',') || '(none)'}`);
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  { id: 'RAIL-PARK-LEDGER-ADDITIVE', title: 'rail-park@1 only on declared adapters · legacy rail rc 0 elsewhere', run: sceneRailParkLedgerAdditive },
];
