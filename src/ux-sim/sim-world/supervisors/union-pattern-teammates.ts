import { readFileSync, writeFileSync } from 'node:fs';
import { Command } from 'commander';
import { registerFleetUnion } from '../../../cli/fleet-union-cli.js';
import { liveUnionImplementation } from '../../../kit/elan-organ/union-impl-live.js';
import { unionImplPolicy } from '../../../kit/elan-organ/union-impl.js';
import { join } from 'node:path';
import { parse } from 'yaml';
import { captainCodeStart } from '../../../kit/elan-organ/captain-code.js';
import type { ElanBrain } from '../../../kit/elan-organ/brain.js';
import { compileUnionPipeline, compileUnionTeam, runUnionTeam } from '../../../kit/union-spec/teammates.js';
import { parseUnionSpec } from '../../../kit/union-spec/schema.js';
import type { UnionSpec } from '../../../kit/union-spec/types.js';
import { startShippedUnion } from '../../../kit/union-spec/weave.js';
import { readGraphRunEvents, graphRunEventLedgerPath } from '../../../graph-runner/graph-run-event-ledger.js';
import { graphRunFeedLedger } from '../../../nexus/api/graph-run-feed.js';
import { overlayLedgerFromFeed } from '../../../../apps/pwa/src/components/workflows/run-feed.js';
import { elanStagePolicy } from '../../../work-canvas/elan-stage-policy.js';
import { workCanvasPolicy } from '../../../work-canvas/work-policy.js';
import { loadBodyPickPolicy, type BodyManifestRow, type BodyPickRow } from '../../../worker/body-picker.js';
import type { SimWorldScenario } from '../types.js';

type Facts = { startedAt: string; hosts: string[]; captain: string; bodies: string[]; brain: string; base: string; branch: string; prUrl: string };
const facts = () => parse(readFileSync(join(import.meta.dir, 'capsule-spot-union.facts.yaml'), 'utf8')) as Facts;
const pools = { captain: { needs: { verbs: ['decide'], brain: 'deep' } }, scout: { needs: { verbs: ['research'], brain: 'fast' }, only: ['subagent'] },
  maker: { needs: { verbs: ['make'], level: 'L2a', brain: 'code' }, only: ['child-harness'] }, checker: { needs: { verbs: ['verify'], brain: 'code' } } };
function spec(topology: unknown, extra: Record<string, unknown> = {}, bodies: unknown = pools): UnionSpec {
  const v = parseUnionSpec(JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'team' }, spec: { goal: 'Retry vault sync', bodies, topology, ...extra } }));
  if (Array.isArray(v)) throw new Error(JSON.stringify(v));
  return v;
}
const team = (bodies: unknown = pools) => spec({ pattern: 'teammates', captain: { body: 'captain' }, roles: [
  { name: 'research', body: 'scout', count: 2, handoffTo: 'make' }, { name: 'make', body: 'maker', count: 2, handoffTo: 'verify' },
  { name: 'verify', body: 'checker', independentOf: 'make' }] }, {}, bodies);
const pipeline = (retry: number, stages = ['maker', 'checker', 'maker']) => spec({ pattern: 'pipeline',
  stages: stages.map((body, i) => ({ name: ['make', 'verify', 'land'][i]!, body })) }, { failure: { retry } });
// Synthetic advertisements built from world facts, never deployment host/account/model selectors.
const manifest = (f: Facts, drop: string[] = [], tools: string[] = []): BodyManifestRow[] => [
  { id: 'subagent', verbs: ['research', 'verify', 'decide'], brains: ['fast', 'code', 'deep'] }, { id: 'child-harness', verbs: ['make'], brains: ['code'] }]
  .filter(b => !drop.includes(b.id)).map((b, rank) => ({ body: b.id, rank, memoryMb: null, operations: b.verbs, measured: [], capability: {
    verbs: b.verbs, levels: [1, 2, 3, 4, 5], maxRuntimeMs: Number.MAX_SAFE_INTEGER, idleTimeoutMs: null, checkpoint: true, resume: true, relay: true,
    brains: b.brains, paths: ['.'], hosts: f.hosts.map(host => ({ host, os: 'linux' as const, spot: false, available: true, brains: b.brains, tools, expiresAt: Number.MAX_SAFE_INTEGER })) } }));
async function run(f: Facts, root: string, s: UnionSpec, man: () => BodyManifestRow[], weave = false, invalidReceipt = false, failStage = false, cliRun = false, failedRole?: string) {
  let head = f.base, serial = 0, starts = 0, prs = 0; const open = new Set<string>();
  const picks: Record<string, BodyPickRow> = {}, goals: string[] = [], deliveries = new Map<string, string>();
  const git = (a: readonly string[]) => a[0] === 'rev-parse' ? head : a[0] === 'ls-remote' ? `${deliveries.get(a.at(-1)!)}\t${a.at(-1)}` :
    a[0] === 'rev-list' ? '1' : a[0] === 'diff' ? 'change.ts\0' : (a[0] === 'merge' && (head = a.at(-1)!), '');
  const start = captainCodeStart(async () => { throw Error('Local fallback forbidden'); }, { code: () => true, source: () => ({ branch: f.branch, base: f.base }),
    localHost: f.captain, git, room: () => ({ slots: Object.fromEntries(f.hosts.map(h => [h, 1])), skipped: [] }), sleep: async () => {},
    remote: { leaseMs: 1, ready: async () => true, async run(_h, unit) {
      starts++; goals.push(unit.goal);
      const sha = (++serial).toString(16).padStart(40, '0'), role = (/Union team: (\w+)\./.exec(unit.goal) ?? /Your role: (\w+)/.exec(unit.goal))![1]!;
      deliveries.set(`refs/heads/${unit.branch}`, sha);
      return { state: 'finished', envelope: { id: String(serial), goal: unit.goal, lane: '', workerId: String(serial), left: [], state: role === failedRole ? 'failed' : 'done', summary: role === failedRole ? 'failed' : 'done', pid: serial,
        measurement: { driver: 'child-harness', rss_mb: 1024, minutes: 60, source: 'synthetic' },
        answeredBy: [{ provider: f.bodies[role === 'review' ? 1 : 0]!, model: unit.brain! }], selectedBrain: { name: unit.brain!, model: unit.brain!, provider: f.bodies[role === 'review' ? 1 : 0]!, billing: 'subscription' },
        code: { kind: 'CODE', branch: unit.branch!, base: unit.base!, head: sha, files: ['change.ts'], tests: { head: sha, command: 'bun test change.test.ts', exitCode: invalidReceipt || role === failedRole ? 1 : 0, receipt: 'PASS' } },
        artifacts: role === 'make' ? [] : [{ apiVersion: 'elanous/elan-artifact@1', id: `report.${role}.${serial}`, kind: 'doc', title: `${role} report`, path: `reports/${role}.${serial}.artifact.json`, producedBy: { elan: 'sim-child', template: 'union-report', role }, version: 1, facts: { result: 'validated', head: sha, ...(unit.base === undefined ? {} : { base: unit.base }) } }] } };
    } } });
  const ports: import('../../../kit/union-spec/teammates.js').TeamPorts = { git, start, manifest: man, policy: loadBodyPickPolicy(), ledger: () => [], now: () => 1,
    picked: (row, unit) => { picks[unit] = row; },
    brain: (_r, _i, level = 0) => ({ family: f.bodies[level], model: `${f.brain}-${level}`, route: f.brain } as ElanBrain),
    door: { async open(need, _brain, launch) { open.add(need.lease); const h = await launch(); return 'refused' in h ? h : { body: h.elan, host: h.host, handle: h }; }, release(_o, lease) { open.delete(lease); } },
    stage: failStage ? async () => { throw Error('synthetic stage storage unavailable'); } : undefined,
    pr: async () => { prs++; return 42; }, autopsy: async () => 'needs-human',
    accept: async (pr, pin) => ({ pr, head: pin, url: f.prUrl, mergeSha: pin, checks: 'green', landed: true }) };
  if (weave) {
    const state = await startShippedUnion(s, root, ports);
    const events = readGraphRunEvents(graphRunEventLedgerPath(root, state.graphId, state.runId));
    const stage = overlayLedgerFromFeed(graphRunFeedLedger(state, events), {}, elanStagePolicy(workCanvasPolicy())).organs?.run;
    return { result: { ok: state.status === 'done', launched: true }, picks, goals, starts, leases: open.size, prs, stage, lines: graphRunFeedLedger(state, events).stageLines.run ?? [] };
  }
  if (failStage || cliRun) {
    const units = compileUnionTeam(s).members.map(member => member.unit);
    const slices = join(root, 'slices.json');
    writeFileSync(slices, JSON.stringify(units));
    let result: unknown, views = 0;
    const cli = new Command();
    registerFleetUnion(cli.command('fleet'), {
      root: () => root,
      print: value => { result = value; },
      execute: (r, cell, goal, repo, options) => liveUnionImplementation(r, cell, goal, repo, options,
        () => ({ policy: { ...unionImplPolicy(), live_enabled: true }, hosts: f.hosts }), {
          share: () => 100, branch: 'stage-failure', runnerPorts: { ...ports, decompose: async () => units },
          ports: { now: () => 0, wait: async () => {},
            view: async () => ({ number: 42, headRefOid: head, url: f.prUrl, state: views++ === 0 ? 'OPEN' : 'MERGED', mergeCommit: { oid: head } }),
            cheap: async () => ({ verdict: 'green', detail: 'synthetic' }),
            land: async () => ({ landed: [{ pr: 42, head, mergeSha: head }] }) },
        }),
    });
    const previousExitCode = process.exitCode;
    try { await cli.parseAsync(['fleet', 'union', 'run', '--cell', 'stage-failure', '--slices', slices, '--land'], { from: 'user' }); }
    finally { process.exitCode = previousExitCode; }
    return { result: result as Awaited<ReturnType<typeof runUnionTeam>>, picks, goals, starts, leases: open.size, prs, stage: undefined, lines: [] };
  }
  const result = await runUnionTeam(s, root, ports, 'team-run');
  return { result, picks, goals, starts, leases: open.size, prs, stage: undefined, lines: [] };
}

/** Real captain-led union and real graph ledger, with only external bodies and git faked. */
export async function captainCliRun(root: string, failedRole?: string) {
  return run(facts(), root, team(), () => manifest(facts()), false, false, false, true, failedRole);
}

export async function captainWithFailedStage(root: string) {
  return run(facts(), root, team(), () => manifest(facts()), false, false, true);
}

export async function captainWeaveStage(root: string, invalidReceipt = false) {
  return run(facts(), root, team(), () => manifest(facts()), true, invalidReceipt);

}
const check = (ok: boolean, got: unknown) => ok ? { ok: true as const } : { ok: false as const, reason: 'Union teammates contract', diff: JSON.stringify(got) };

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'GOAL-UNION-PATTERN-TEAMMATES-PROOF', title: 'Teammates get their own bodies by need; pipeline loops a failing verify back to make', run: async ctx => {
    const f = facts(), plan = compileUnionTeam(team());
    const w = await run(f, join(ctx.universeRoot, 'proof'), team(), () => manifest(f));
    const bodyOf = (role: string) => [...new Set(plan.members.filter(m => m.role === role).map(m => w.picks[m.unit.id]?.body))].join();
    const g = compileUnionPipeline(pipeline(2)), nodes = g.yaml.match(/id: make[\s\S]*?max_visits: (\d+)/);
    ctx.recorder.event('union-team', { result: w.result, picks: w.picks, graph: g.yaml });
    const ok = check(w.result.ok && w.prs === 1 && w.leases === 0 && plan.members.length === 6 && bodyOf('research') === 'subagent' && bodyOf('make') === 'child-harness'
      && w.goals.length === 6 && w.goals.every(x => x.includes(plan.context))
      && !g.issues.length && g.rounds === 2 && nodes?.[1] === '3' && /from: verify[\s\S]*?failed: make/.test(g.yaml) && g.yaml.includes('$verify.result.finding') && !/body: /.test(g.yaml)
      && g.yaml.includes('needs:'), { result: w.result, picks: w.picks, issues: g.issues, yaml: g.yaml });
    if (!ok.ok) return ok;
    for (const scene of simWorldScenarios.slice(1)) { const edge = await scene.run(ctx); if (!edge.ok) return edge; }
    return { ok: true };
  } },
  { id: 'UNION-TEAM-NO-CAPABILITY', title: 'L2: a role needing a capability no host has is refused before launch', run: async ctx => {
    const f = facts(), bodies = { ...pools, maker: { needs: { verbs: ['make'], level: 'L2a', brain: 'code', tools: ['excel'] }, only: ['child-harness'] } };
    const w = await run(f, join(ctx.universeRoot, 'nocap'), team(bodies), () => manifest(f));
    ctx.recorder.event('union-team-nocap', w.result);
    const r = w.result as { launched: boolean; refused: string[] };
    return check(!w.result.ok && !r.launched && w.starts === 0 && w.leases === 0 && w.prs === 0 && r.refused.length === 2 && r.refused.every(x => x.includes('tools=excel') && x.includes('No capable body')), w);
  } },
  { id: 'UNION-TEAM-HOST-LOST', title: 'L2: a host lost between preflight and open refuses that member, no lease or PR left', run: async ctx => {
    const f = facts(); let calls = 0;
    const w = await run(f, join(ctx.universeRoot, 'lost'), team(), () => manifest(f, ++calls > 1 ? ['child-harness'] : []));
    ctx.recorder.event('union-team-host-lost', w.result);
    return check(!w.result.ok && w.result.launched && w.leases === 0 && w.prs === 0 && w.starts === 2 && String((w.result as { failure?: string }).failure).includes('No capable body'), w);
  } },
  { id: 'UNION-PIPELINE-BOUNDED-ROUNDS', title: 'L2: oversized retry is clamped and an empty role list is refused', run: async ctx => {
    const typed = pipeline(2); typed.spec.failure.retry = 99; // typed callers bypass parse clamping
    const g = compileUnionPipeline(typed), caps = [...g.yaml.matchAll(/max_visits: (\d+)/g)].map(m => Number(m[1]));
    const f = facts(), thin = spec({ pattern: 'teammates', captain: { body: 'captain' }, roles: [{ name: 'make', body: 'maker' }] });
    const w = await run(f, join(ctx.universeRoot, 'thin'), thin, () => manifest(f));
    ctx.recorder.event('union-pipeline-bounds', { rounds: g.rounds, caps, result: w.result });
    return check(g.rounds === 5 && Math.max(...caps) === 6 && !w.result.ok && w.starts === 0 && String((w.result as { refused: string[] }).refused[0]).includes('Team shape'), { g: g.rounds, caps, w });
  } },
];
