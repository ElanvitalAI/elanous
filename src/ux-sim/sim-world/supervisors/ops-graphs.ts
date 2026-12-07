// SIM-WORLD supervisors · OPS-SCRIPTS-TO-GRAPHS (#41316 · 대표 12-01 13:4x «시뮬 우주에서 seed 1~5 · 두 엔진으로 검증»). The REAL
// graphs/ops/{rail,direct-land,codex-mirror}.yaml run through the real graph runner and the real generic node (kit/ops-work/step ·
// runOpsStep) — only the node's shell port is a fake world (no install · no merge · no ssh ever runs). The census scene drives the
// real kit/ops-work/census over the real kit/incident on a throwaway universe (owner mail ⊕ liaison fan-out captured).
//   OPS-GRAPH-NORMAL      — rail · direct-land (actor OP) · codex-mirror end done · every step one ledger row with its output · no incident.
//   OPS-GRAPH-ARG         — rail install fails → RELEASE-ROCKET adds a retry edge (re-entry through the lock) → the same run done ·
//                           codex-mirror push fails → GUARDIAN retries → done · out of the ceiling (add-node on rail · any change on the
//                           fixed direct-land · lock node L0) refused · arg ledger decided → applied → effect helped.
//   OPS-GRAPH-RESUME      — the runner is stopped mid-run (abort during update-all) → the run is not done, the lock is held by it →
//                           resumed by run id from update-all → done · install ran once · lock released.
//   OPS-GRAPH-HOST-DOWN   — codex-mirror: one host down (push rc 2) → partial → one incident to GUARDIAN · profiles and grok still run ·
//                           done · unreachable hosts skipped by the probe are not an alarm.
//   OPS-GRAPH-LAND-RIGHTS — direct-land by TRAIN-MANAGER · TC · GUARDIAN: every guard runs, merge is denied (never executed) → incident
//                           → stopped · OP · CLAUDE-OP · CROWN → merge once → done.
//   OPS-CENSUS            — registered scripts only → 0 incidents (오경보 0) · one unregistered → one incident owner GUARDIAN · mail
//                           GUARDIAN · fan-out OP · proposed owner in the detail · next tick merges (no second mail) · registered → resolved.
// Seeds vary hosts, PR numbers and the failing step. Expectations are literals (rule 11).
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { runGraph } from '../../../graph-runner/runner.js';
import { loadIncidentPolicy, raise, readIncidents, resolve as resolveIncident, type IncidentIo, type IncidentNotice } from '../../../kit/incident/index.js';
import { liaisonBusFanout } from '../../../kit/incident/live.js';
import { listOpsWork, loadOpsWorkPolicy, opsArgDecision, readOpsHeader } from '../../../kit/ops-work/index.js';
import { readStepContext, runOpsStep, type ShellPort, type ShellResult } from '../../../kit/ops-work/step.js';
import { readArgLedger, superviseOpsRun } from '../../../kit/ops-work/supervise.js';
import { censusTick, collectSightings, registeredPaths } from '../../../kit/ops-work/census.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const GRAPH = (id: string) => join(REPO, 'graphs', 'ops', `${id}.yaml`);
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const seeds = (ctx: SimWorldScenarioContext): number[] => [0, 1, 2, 3, 4].map(i => ctx.seed + i);
const done = (ctx: SimWorldScenarioContext, tag: string): SimWorldScenarioOutcome => { ctx.recorder.event(`sup:ops-graphs:${tag}`, { engine: ctx.engine, seeds: 5 }); return { ok: true }; };
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const HOSTS = ['host-a', 'host-b', 'host-c', 'host-d', 'host-e'];
const RAIL_STEPS = ['fetch', 'install', 'trigger-register', 'ledger-rc', 'update-all', 'els-restart'];
const policy = () => loadOpsWorkPolicy();
// PLUGIN-ONLY: the scenes name a node by its YAML attribute, never by a hard-coded id — the rail's long node (largest timeout_ms) ·
// the mirror's partial node (declares partial_rc ⊕ an on_fail rule) · direct-land's irreversible node (ops.rights.nodes).
const docOf = (id: string): Record<string, unknown> => parse(readFileSync(GRAPH(id), 'utf8')) as Record<string, unknown>;
const nodesOf = (id: string): Array<{ node_id: string; input?: Record<string, unknown> }> => (docOf(id).nodes as Array<{ node_id: string; input?: Record<string, unknown> }>);
const LONG_NODE = nodesOf('rail').reduce((a, b) => (Number(b.input?.timeout_ms ?? 0) > Number(a.input?.timeout_ms ?? 0) ? b : a)).node_id;
const PARTIAL_NODE = nodesOf('codex-mirror-ops').find(n => Array.isArray(n.input?.partial_rc)
  && Object.keys(((docOf('codex-mirror-ops').ops as Record<string, Record<string, Record<string, unknown>>>).arg.on_fail) ?? {}).includes(n.node_id))!.node_id;
const IRREVERSIBLE_NODE = Object.keys(((docOf('direct-land').ops as Record<string, Record<string, Record<string, unknown>>>).rights.nodes) ?? {})[0]!;

/** The fake world: per node a queue of shell results (default rc 0) · every call recorded. */
function world(script: Record<string, Array<Partial<ShellResult>>> = {}) {
  const calls: Array<{ node: string; env: NodeJS.ProcessEnv }> = [];
  const shell: ShellPort = async (_body, o) => {
    const node = String(o.env.OPS_NODE);
    calls.push({ node, env: o.env });
    return { rc: 0, stdout: `${node} ok\n`, stderr: '', timedOut: false, ...(script[node]?.shift() ?? {}) };
  };
  return { shell, calls, nodes: () => calls.map(c => c.node) };
}
type World = ReturnType<typeof world>;
interface Universe { root: string; actor: string; incidents: Array<{ key: string; owner: string }>; onNode?: (node: string) => void }

/** Runner deps: runBash executes the ONE generic node in-process against the fake shell. */
function deps(u: Universe, w: World) {
  return { root: u.root, runBash: async (_body: string, opts: { env?: NodeJS.ProcessEnv }) => {
    const env: NodeJS.ProcessEnv = { ...process.env, ...opts.env, ELANOUS_ACTOR: u.actor };
    const { ctx, doc } = readStepContext(env);
    u.onNode?.(ctx.nodeId);
    const r = await runOpsStep(ctx, doc, { shell: w.shell, policy: policy(), header: readOpsHeader(doc).header, env, now: () => new Date(),
      vars: { stateRoot: u.root, seatState: join(u.root, 'seat-state'), runtime: REPO },
      raise: (i) => { u.incidents.push({ key: i.key, owner: i.owner }); return 'opened'; }, pidAlive: (pid) => pid === process.pid });
    return { stdout: `${JSON.stringify(r)}\n`, stderr: '', exitCode: 0 };
  } } as never;
}
const universe = (ctx: SimWorldScenarioContext, tag: string, seed: number, actor = 'OP'): Universe => {
  const root = join(ctx.universeRoot, `${tag}-${ctx.engine}-${seed}`); mkdirSync(root, { recursive: true });
  return { root, actor, incidents: [] };
};
const rows = (u: Universe, id: string): Array<Record<string, unknown>> => {
  const p = join(u.root, 'ops-graphs', `${id}.jsonl`);
  return existsSync(p) ? readFileSync(p, 'utf8').trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>) : [];
};
const landInput = (seed: number) => ({ pr: String(41300 + seed), head: (seed.toString(16).repeat(40)).slice(0, 40), reason: `receipt ${41300 + seed} green`, extra: `/tmp/extra-${seed}.json` });

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'OPS-GRAPH-NORMAL',
    title: 'rail · direct-land (OP) · codex-mirror end done · every step one ledger row with its own output · no incident',
    async run(ctx) {
      for (const seed of seeds(ctx)) {
        const u = universe(ctx, 'normal', seed); const host = HOSTS[seed % HOSTS.length]!;
        const w = world({ install: [{ stdout: `${host}: installed=0.4.6-dev.${seed}\n` }] });
        const rail = await runGraph(GRAPH('rail'), { quiet: true, deps: deps(u, w) });
        if (rail.status !== 'done' || !same(w.nodes(), RAIL_STEPS)) return fail('rail', `seed ${seed}: ${rail.status} ${JSON.stringify(w.nodes())}`);
        const install = rows(u, 'rail').find(r => r.nodeId === LONG_NODE);
        if (!install || install.stdout !== `${host}: installed=0.4.6-dev.${seed}\n` || install.rc !== 0) return fail('rail-ledger', `seed ${seed}: ${JSON.stringify(install)}`);
        if (!existsSync(join(u.root, 'ops-graphs', 'rail.done')) || existsSync(join(u.root, 'ops-graphs', 'locks', 'rail'))) return fail('rail-done-lock', `seed ${seed}`);
        const wl = world({ 'batch-receipt': [{ rc: seed % 2 ? 0 : 3 }] });
        const land = await runGraph(GRAPH('direct-land'), { quiet: true, input: landInput(seed), deps: deps(u, wl) });
        const want = seed % 2 ? ['name-diff-base', 'base-main', 'stale-base-revert', 'name-diff-main', 'batch-receipt', 'waiver', 'hold-check', 'merge']
          : ['name-diff-base', 'base-main', 'stale-base-revert', 'name-diff-main', 'batch-receipt', 'ratchet-preflight', 'tsc-preflight', 'isolation', 'waiver', 'hold-check', 'merge'];
        if (land.status !== 'done' || !same(wl.nodes(), want)) return fail('direct-land', `seed ${seed}: ${land.status} ${JSON.stringify(wl.nodes())}`);
        const merge = wl.calls.find(c => c.node === IRREVERSIBLE_NODE)!;
        if (merge.env.OPS_IN_PR !== String(41300 + seed)) return fail('merge-input', `seed ${seed}: ${merge.env.OPS_IN_PR}`);
        const wm = world({ push: [{ stdout: `== ${host}\npushed\n` }] });
        const mirror = await runGraph(GRAPH('codex-mirror-ops'), { quiet: true, deps: deps(u, wm) });
        if (mirror.status !== 'done' || !same(wm.nodes(), ['hosts', 'push', 'profile', 'grok'])) return fail('codex-mirror-ops', `seed ${seed}: ${mirror.status} ${JSON.stringify(wm.nodes())}`);
        if (rows(u, 'codex-mirror-ops').find(r => r.nodeId === PARTIAL_NODE)?.stdout !== `== ${host}\npushed\n`) return fail('mirror-ledger', `seed ${seed}`);
        if (u.incidents.length) return fail('incident', `seed ${seed}: ${JSON.stringify(u.incidents)}`);
      }
      return done(ctx, 'normal');
    },
  },
  {
    id: 'OPS-GRAPH-ARG',
    title: 'rail install fails → RELEASE-ROCKET retry edge → same run done · codex-mirror push fails → GUARDIAN retry → done · out-of-ceiling changes refused',
    async run(ctx) {
      const pol = policy();
      for (const seed of seeds(ctx)) {
        const u = universe(ctx, 'arg', seed); const host = HOSTS[(seed + 1) % HOSTS.length]!;
        const failing = ['install', 'update-all', 'els-restart'][seed % 3]!;
        const w = world({ [failing]: [{ rc: 1, stderr: `${host}: transient\n` }] });
        const first = await runGraph(GRAPH('rail'), { quiet: true, deps: deps(u, w) });
        if (first.status !== 'failed' || !same(u.incidents, [{ key: `rail-failed:${first.runId}`, owner: 'RELEASE-ROCKET' }])) return fail('rail-first', `seed ${seed}: ${first.status} ${JSON.stringify(u.incidents)}`);
        const ledger = join(u.root, 'arg.jsonl');
        const r = await superviseOpsRun({ graphPath: GRAPH('rail'), runId: first.runId, root: u.root, policy: pol, argLedgerPath: ledger, runOptions: { quiet: true, deps: deps(u, w) } });
        if (r.failure?.node !== failing || r.change?.by !== 'RELEASE-ROCKET' || r.change?.kind !== 'retry-edge' || !same(r.verdict, { disposition: 'apply', effectiveCap: 2, required: 1 }))
          return fail('rail-arg', `seed ${seed}: ${JSON.stringify([r.failure, r.change, r.verdict])}`);
        if (r.resumed?.status !== 'done' || r.resumed.runId !== first.runId || r.effect !== 'helped') return fail('rail-resumed', `seed ${seed}: ${r.resumed?.status} ${r.effect}`);
        const before = RAIL_STEPS.slice(0, RAIL_STEPS.indexOf(failing) + 1);
        if (!same(w.nodes(), [...before, ...RAIL_STEPS])) return fail('rail-path', `seed ${seed}: ${JSON.stringify(w.nodes())}`);
        if (!same(readArgLedger(ledger).map(x => [x.phase, x.effect ?? null]), [['decided', null], ['applied', null], ['effect', 'helped']])) return fail('arg-ledger', `seed ${seed}`);
        const wm = world({ push: [{ rc: 1, stderr: 'auth store locked\n' }] });
        const m1 = await runGraph(GRAPH('codex-mirror-ops'), { quiet: true, deps: deps(u, wm) });
        const m2 = await superviseOpsRun({ graphPath: GRAPH('codex-mirror-ops'), runId: m1.runId, root: u.root, policy: pol, argLedgerPath: ledger, runOptions: { quiet: true, deps: deps(u, wm) } });
        if (m1.status !== 'failed' || m2.change?.by !== 'GUARDIAN' || m2.resumed?.status !== 'done' || !same(wm.nodes(), ['hosts', 'push', 'push', 'profile', 'grok']))
          return fail('mirror-arg', `seed ${seed}: ${m1.status} ${m2.change?.by} ${m2.resumed?.status} ${JSON.stringify(wm.nodes())}`);
        const rail = readOpsHeader(parse(readFileSync(GRAPH('rail'), 'utf8')) as Record<string, unknown>).header;
        const land = readOpsHeader(parse(readFileSync(GRAPH('direct-land'), 'utf8')) as Record<string, unknown>).header;
        const refused = [
          opsArgDecision(rail, { kind: 'replan', node: 'install', by: 'RELEASE-ROCKET', reason: `split ${host}` }, pol).disposition,
          opsArgDecision(rail, { kind: 'retry-edge', node: 'lock', to: 'lock', by: 'RELEASE-ROCKET', reason: 'x' }, pol).disposition,
          opsArgDecision(rail, { kind: 'retry-edge', node: 'done-mark', to: 'done-mark', by: 'RELEASE-ROCKET', reason: 'x' }, pol).disposition,
          opsArgDecision(rail, { kind: 'retry-edge', node: 'install', to: 'install', by: 'GUARDIAN', reason: 'x' }, pol).disposition,
          opsArgDecision(rail, { kind: 'bypass-edge', node: 'install', to: 'update-all', by: 'RELEASE-ROCKET', reason: 'x' }, pol, 1).disposition,
          opsArgDecision(land, { kind: 'retry-edge', node: 'merge', to: 'merge', by: 'TRAIN-MANAGER', reason: 'x' }, pol).disposition,
        ];
        if (!same(refused, ['refuse', 'refuse', 'refuse', 'refuse', 'refuse', 'refuse'])) return fail('ceiling', `seed ${seed}: ${JSON.stringify(refused)}`);
      }
      return done(ctx, 'arg');
    },
  },
  {
    id: 'OPS-GRAPH-RESUME',
    title: 'runner stopped mid-run (abort at update-all) → not done · resumed by run id from update-all → done · install once · lock released',
    async run(ctx) {
      for (const seed of seeds(ctx)) {
        const u = universe(ctx, 'resume', seed); const w = world();
        const stop = new AbortController();
        u.onNode = (node) => { if (node === 'update-all') stop.abort(); };
        let first: Awaited<ReturnType<typeof runGraph>> | undefined; let thrown = '';
        // the abort lands while the node «runs»: the fake node finishes, the runner sees the abort before the next node
        try { first = await runGraph(GRAPH('rail'), { quiet: true, signal: stop.signal, runId: `resume-${ctx.engine}-${seed}`, deps: deps(u, w) }); }
        catch (e) { thrown = e instanceof Error ? e.message : String(e); }
        if (first?.status === 'done') return fail('not-stopped', `seed ${seed}`);
        if (w.nodes().includes('els-restart')) return fail('ran-past-stop', `seed ${seed}: ${JSON.stringify(w.nodes())} ${thrown}`);
        u.onNode = undefined;
        const resumed = await runGraph(GRAPH('rail'), { quiet: true, resumeRunId: `resume-${ctx.engine}-${seed}`, fromNodeId: 'update-all', useCurrentGraph: true, deps: deps(u, w) });
        if (resumed.status !== 'done') return fail('resume', `seed ${seed}: ${resumed.status}`);
        if (w.nodes().filter(n => n === LONG_NODE).length !== 1 || w.nodes().at(-1) !== 'els-restart') return fail('resume-path', `seed ${seed}: ${JSON.stringify(w.nodes())}`);
        if (existsSync(join(u.root, 'ops-graphs', 'locks', 'rail')) || !existsSync(join(u.root, 'ops-graphs', 'rail.done'))) return fail('resume-lock', `seed ${seed}`);
      }
      return done(ctx, 'resume');
    },
  },
  {
    id: 'OPS-GRAPH-HOST-DOWN',
    title: 'codex-mirror: one host down (push rc 2) → partial → one incident to GUARDIAN · profiles and grok still run · done · skipped hosts are no alarm',
    async run(ctx) {
      for (const seed of seeds(ctx)) {
        const u = universe(ctx, 'down', seed); const down = HOSTS[(seed + 2) % HOSTS.length]!;
        const w = world({ hosts: [{ stdout: HOSTS.filter(h => h !== down).join('\n'), stderr: `SKIP ${HOSTS[(seed + 3) % HOSTS.length]}\n` }], push: [{ rc: 2, stdout: `== ${down}\nPUSH-FAIL ${down} rc=255\n` }] });
        const run = await runGraph(GRAPH('codex-mirror-ops'), { quiet: true, deps: deps(u, w) });
        if (run.status !== 'done' || !same(w.nodes(), ['hosts', 'push', 'profile', 'grok'])) return fail('partial-path', `seed ${seed}: ${run.status} ${JSON.stringify(w.nodes())}`);
        if (!same(u.incidents, [{ key: `codex-mirror-push:${run.runId}`, owner: 'GUARDIAN' }])) return fail('partial-incident', `seed ${seed}: ${JSON.stringify(u.incidents)}`);
        const push = rows(u, 'codex-mirror-ops').find(r => r.nodeId === PARTIAL_NODE);
        if (push?.outcome !== 'partial' || push.rc !== 2 || !String(push.stdout).includes(`PUSH-FAIL ${down}`)) return fail('partial-ledger', `seed ${seed}: ${JSON.stringify(push)}`);
        // all reachable hosts push fine (the probe skipped the down ones) → no incident at all
        const u2 = universe(ctx, 'down-skip', seed); const w2 = world({ hosts: [{ stdout: down, stderr: `SKIP ${HOSTS[(seed + 4) % HOSTS.length]}\n` }] });
        const quiet = await runGraph(GRAPH('codex-mirror-ops'), { quiet: true, deps: deps(u2, w2) });
        if (quiet.status !== 'done' || u2.incidents.length) return fail('skip-alarm', `seed ${seed}: ${quiet.status} ${JSON.stringify(u2.incidents)}`);
      }
      return done(ctx, 'host-down');
    },
  },
  {
    id: 'OPS-GRAPH-LAND-RIGHTS',
    title: 'direct-land: TRAIN-MANAGER · TC · GUARDIAN → merge denied, never executed → incident → stopped · OP · CLAUDE-OP · CROWN → merge once → done',
    async run(ctx) {
      for (const seed of seeds(ctx)) {
        const denied = ['TRAIN-MANAGER', 'TC', 'GUARDIAN'][seed % 3]!; const allowed = ['OP', 'CLAUDE-OP', 'CROWN'][seed % 3]!;
        const u = universe(ctx, 'rights-no', seed, denied); const w = world();
        const run = await runGraph(GRAPH('direct-land'), { quiet: true, input: landInput(seed), deps: deps(u, w) });
        if (denied === 'TRAIN-MANAGER') {
          if (run.status !== 'failed' || w.nodes().includes(IRREVERSIBLE_NODE) || !w.nodes().includes('hold-check')) return fail('denied-path', `seed ${seed}: ${run.status} ${JSON.stringify(w.nodes())}`);
          const merge = rows(u, 'direct-land').find(r => r.nodeId === IRREVERSIBLE_NODE);
          if (merge?.outcome !== 'denied' || merge.actor !== 'TRAIN-MANAGER') return fail('denied-row', `seed ${seed}: ${JSON.stringify(merge)}`);
        } else if (run.status !== 'failed' || w.calls.length !== 0) return fail('run-rights', `seed ${seed}: ${denied} ran ${JSON.stringify(w.nodes())}`);
        if (!same(u.incidents, [{ key: `direct-land-stop:${run.runId}`, owner: 'TRAIN-MANAGER' }])) return fail('denied-incident', `seed ${seed}: ${JSON.stringify(u.incidents)}`);
        const u2 = universe(ctx, 'rights-ok', seed, allowed); const w2 = world();
        const ok = await runGraph(GRAPH('direct-land'), { quiet: true, input: landInput(seed), deps: deps(u2, w2) });
        if (ok.status !== 'done' || w2.nodes().filter(n => n === IRREVERSIBLE_NODE).length !== 1 || u2.incidents.length) return fail('allowed', `seed ${seed}: ${allowed} ${ok.status}`);
      }
      return done(ctx, 'land-rights');
    },
  },
  {
    id: 'OPS-CENSUS',
    title: 'registered scripts only → 0 incidents · one unregistered → one incident GUARDIAN (mail) ⊕ OP (fan-out) with the proposed owner · next tick merges · registered → resolved',
    async run(ctx) {
      const pol = policy();
      for (const seed of seeds(ctx)) {
        const root = join(ctx.universeRoot, `census-${ctx.engine}-${seed}`); mkdirSync(root, { recursive: true });
        const home = `/home/u${seed}`; const ss = `${home}/hq/seat-state`;
        const mails: IncidentNotice[] = []; const lines: Array<{ to: string; key: string }> = [];
        const io: IncidentIo = { stateRoot: root, policy: loadIncidentPolicy().policy!, notify: n => { mails.push(n); },
          fanout: e => { liaisonBusFanout(root, e, { post: (to, l) => { if (!lines.some(x => x.key === l.key)) lines.push({ to, key: l.key }); } }); } };
        const known = registeredPaths(listOpsWork(REPO), pol, { seatState: ss, home });
        const at = (m: number) => new Date(Date.parse('2026-12-01T05:00:00Z') + (seed * 60 + m) * 60_000);
        const tick = (cron: string, registered: Set<string>, m: number) => {
          const { sightings, unread } = collectSightings({ crontab: () => cron, launchd: () => [`{"ProgramArguments":["/bin/zsh","${ss}/OP/tools/codex-mirror-loop.sh"]}`], processes: () => `zsh ${ss}/OP/tools/op-direct-land-v2.sh ${41300 + seed}\n` }, pol, home);
          return censusTick({ sightings, unread, registered, policy: pol, openKeys: () => readIncidents(io).filter(i => i.state !== 'resolved').map(i => i.key),
            raise: (f, detail) => raise(io, { key: f.key, owner: pol.census.incident.owner, severity: pol.census.incident.severity, detail, by: 'graph:ops-script-census' }, at(m)).outcome,
            resolve: (key, why) => { resolveIncident(io, key, { by: 'graph:ops-script-census', why }, at(m)); } });
        };
        const clean = `30 7-23/2 * * * hq-fence release-run 'zsh ${ss}/OP/tools/rail-regular-2h.sh'\n*/2 * * * * eln loop trigger tick --if-stale 100`;
        const t0 = tick(clean, known, 0);
        if (t0.findings.length || mails.length || lines.length) return fail('false-alarm', `seed ${seed}: ${JSON.stringify(t0.findings.map(f => f.path))}`);
        // land-pulse-loop.sh is registered now (graphs/triggers/land-graph.yaml replaces) — the «unregistered» pick must stay unregistered
        const extra = ['idle-nudge.sh', 'tmp-gc.sh', 'land-pulse-probe.sh', 'fed-board.sh', 'knowhow-sweep-nightly.sh'][seed % 5]!;
        const owner = ['COS', 'GUARDIAN', 'TRAIN-MANAGER', 'BRD', 'MEMORY-STEWARD'][seed % 5]!;
        const dirty = `${clean}\n*/5 * * * * zsh ~/hq/seat-state/OP/tools/${extra}`;
        const t1 = tick(dirty, known, 1);
        const key = `unregistered-ops-script:${ss}/OP/tools/${extra}`;
        if (!same(t1.raised, [{ key, outcome: 'opened' }])) return fail('raised', `seed ${seed}: ${JSON.stringify(t1.raised)}`);
        const open = readIncidents(io).filter(i => i.state !== 'resolved');
        if (!same(open.map(i => [i.key, i.owner]), [[key, 'GUARDIAN']]) || !open[0]!.meta.detail.includes(`제안 주인 ${owner}`)) return fail('incident', `seed ${seed}: ${JSON.stringify(open.map(i => [i.key, i.owner, i.meta.detail.slice(0, 80)]))}`);
        if (!same(mails.map(m => m.to), ['GUARDIAN']) || !same(lines.map(l => l.to), ['OP'])) return fail('fanout', `seed ${seed}: ${JSON.stringify(mails.map(m => m.to))} ${JSON.stringify(lines.map(l => l.to))}`);
        const t2 = tick(dirty, known, 2);
        if (!same(t2.raised, [{ key, outcome: 'merged' }]) || mails.length !== 1) return fail('merge', `seed ${seed}: ${JSON.stringify(t2.raised)} mails ${mails.length}`);
        const t3 = tick(dirty, new Set([...known, `${ss}/OP/tools/${extra}`]), 3);
        if (!same(t3.resolved, [key]) || readIncidents(io).some(i => i.state !== 'resolved')) return fail('resolved', `seed ${seed}: ${JSON.stringify(t3.resolved)}`);
      }
      return done(ctx, 'census');
    },
  },
];
