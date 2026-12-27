// Compare a live organ's real aggregate with the simple captain on the same synthetic job.
// CAPTAIN-MAKES-ELANS-REST-C1 — real role assignment and package aggregation compared with the simple captain.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createWorkerFleet, loadWorkerFleetPolicy, type FleetDriver } from '../../../worker/fleet.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { startElan, type ElanDeps } from '../../../loop-agent/v5/elan-life.js';
import { minimalWorld } from '../../../loop-agent/v5/world.js';
import type { GraphMemoryPort } from '../../../graph-runner/graph-memory-port.js';
import { runCaptain } from '../../../kit/grid/captain.js';
import { captainHere, type CaptainPorts } from '../../../kit/grid/captain-live.js';
import { envelopeId } from '../../../kit/grid/envelope.js';
import { runAggregate } from '../../../kit/elan-organ/aggregate-package.js';
import { plainWork } from './grid-work-envelope.js';
import { templateElanStart } from '../../../kit/elan-organ/live-wiring.js';
import { loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import { shippedVerbCatalog } from '../../../graph-runner/verb-catalog.js';
import { loadCaptainPolicy, parseDecomposition } from '../../../kit/elan-organ/captain-decompose.js';
import { parseCheck } from '../../../copilot/goal.js';
import { elanBrain, parseBrainFamilies } from '../../../kit/elan-organ/brain.js';
import { type LiveOrganDeps } from '../../../kit/elan-organ/live.js';
import { runLiveOrganCli } from '../../../loop-agent/v5/elan-organ-run.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { loadOrgans, parseOrganSpec, withVerbCalls } from '../../../kit/elan-organ/spec.js';
import { emptyBoard, organTick, type OrganState } from '../../../kit/elan-organ/tick.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const declaration = `
apiVersion: elanous/elan-organ@1
id: two-roles
title: Two roles
goal: Repair src/a.txt and src/b.txt
level: live
priority: $policies.priority
members:
  - { role: convener, kind: resident, agent: dsp, duty: d }
  - { role: doctor, kind: resident, agent: run-doctor, duty: d }
  - { role: researcher, kind: task, template: land-repair-task, isolation: none, max: $policies.one, brain: brain-high, duty: d }
  - { role: writer, kind: task, template: mission, isolation: none, max: $policies.one, brain: brain-high, duty: d }
form: { source: rfp-intake, units_at_least: $policies.units, window_min: $policies.window }
dissolve: { when_all_done: true, on_budget_exhausted: true, idle_min: $policies.idle }
budget: { elan_runs_max: $policies.runs, wall_min: $policies.wall }
members_fresh_min: $policies.fresh
captain: { order: [convener, researcher, doctor] }
verbs:
  - { verb: research }
  - { verb: make }
  - { verb: verify }
signals: { topics: [organ.formed], subscribers: [convener, researcher] }
supervisor: { ref: captain, arg: { max_edits: $policies.one, allowed_kinds: [agent], authority: [repair, add-node] } }
contract:
  kpis: [{ name: organ_backlog, at_most: $policies.zero }, { name: organ_members_down, at_most: $policies.zero }]
  organs: { organ_backlog: [split, resplit], organ_members_down: [reap, rebind] }
package:
  package:
    id: repair-package
    title: Repair package
    parts:
      - { role: researcher, artifact: researcher.out, required: true }
      - { role: writer, artifact: writer.out, required: true }
  checks:
    - { id: same-job, label: Same job, left: researcher.out.job, op: eq, right: writer.out.job, owner: writer }
  conflict: { site: elan.organ.aggregate-conflict, max_reassign: $policies.one }
policies: { priority: 3, one: 1, units: 2, window: 120, idle: 60, runs: 4, wall: 600, fresh: 30, zero: 0 }
`;

const ORGAN = `
apiVersion: elanous/elan-organ@1
id: sim-job
title: Job
goal: One checked package
level: live
priority: $policies.priority
members:
  - { role: convener, kind: resident, agent: dsp, duty: d }
  - { role: writer, kind: task, template: writer, isolation: none, max: $policies.one, brain: brain-high, duty: write }
  - { role: reviewer, kind: task, template: reviewer, isolation: none, max: $policies.one, brain: brain-high, duty: review }
form: { source: intake, units_at_least: $policies.units, window_min: $policies.window }
dissolve: { when_all_done: true, on_budget_exhausted: true, idle_min: $policies.idle }
budget: { elan_runs_max: $policies.runs, wall_min: $policies.wall }
members_fresh_min: $policies.fresh
captain: { order: [convener, writer] }
verbs: [{ verb: research }, { verb: make }, { verb: verify }]
signals: { topics: [organ.formed], subscribers: [convener, writer] }
supervisor: { ref: captain, arg: { max_edits: $policies.one, allowed_kinds: [agent], authority: [repair, add-node] } }
contract:
  kpis: [{ name: organ_backlog, at_most: $policies.zero }, { name: organ_members_down, at_most: $policies.zero }]
  organs: { organ_backlog: [split, resplit], organ_members_down: [reap, rebind] }
package:
  package:
    id: result-package
    title: Result
    parts:
      - { role: writer, artifact: writer.out, required: true }
      - { role: reviewer, artifact: reviewer.out, required: true }
  checks:
    - { id: matches, label: Results match, left: writer.out.value, op: eq, right: reviewer.out.value, owner: reviewer }
  conflict: { site: elan.organ.aggregate-conflict, max_reassign: $policies.one }
policies: { priority: 3, one: 1, units: 2, window: 120, idle: 60, runs: 8, wall: 600, fresh: 30, zero: 0 }
`;

async function simpleCaptain(root: string): Promise<string[]> {
  const repo = join(root, 'repo'), dir = join(root, 'chunk');
  mkdirSync(join(repo, 'src'), { recursive: true }); mkdirSync(dir, { recursive: true });
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@invalid', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git(repo, 'init', '-q', '-b', 'main');
  for (const name of ['a', 'b']) writeFileSync(join(repo, `src/${name}.txt`), `old ${name}\n`);
  git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'base');
  const base = git(repo, 'rev-parse', 'HEAD');
  const work = ['a', 'b'].map(name => plainWork({ do: `Repair src/${name}.txt.`, write: [`src/${name}.txt`], done: [{ id: 'D1', text: `${name} is repaired` }] }));
  writeFileSync(join(dir, 'chunk.json'), JSON.stringify({ batch: 'same-job', captain: 'simple', base, places: 1, tries: 1, envelopes: work }));
  writeFileSync(join(dir, 'lease.json'), JSON.stringify({ batch: 'same-job', captain: 'simple', until: 100 }));
  let count = 0;
  const batch: CaptainPorts['batch'] = async goal => {
    const index = work.findIndex(e => goal.goal.includes(envelopeId(e))); assert.ok(index >= 0);
    const name = ['a', 'b'][index]!;
    const folder = join(root, `body-${++count}`), branch = `body-${count}`;
    git(repo, 'worktree', 'add', '-q', '-b', branch, folder, goal.base);
    const target = join(folder, `src/${name}.txt`);
    writeFileSync(target, readFileSync(target, 'utf8').replace(/^old /u, 'repaired '));
    git(folder, 'add', '.');
    const receipt = `GRID_RECEIPT ${envelopeId(work[index]!)}\nD1 proven repaired\nGRID_END`;
    git(folder, 'commit', '-qm', `repair ${name}\n\n${receipt}`);
    return [{ id: goal.id, state: 'done', summary: `CODE ${branch} ${goal.base}..${git(folder, 'rev-parse', 'HEAD')}\n${receipt}` }];
  };
  const end = await captainHere(dir, repo, { batch, now: () => 1, see: async (_, e) => new Map(e.done.map(d => [d.id, { state: 'green' as const, by: 'simulated outside check' }])) });
  assert.deepEqual([end.done, end.stuck, end.stopped, end.left.length], [2, 0, null, 0]);
  assert.ok(end.head);
  return ['a', 'b'].map(name => git(repo, 'show', `${end.head}:src/${name}.txt`));
}

async function runTwoRolesCheck(ctx: Parameters<SimWorldScenario['run']>[0]): Promise<void> {
  const parsed = parseOrganSpec(declaration);
  assert.deepEqual(parsed.errors, []);
  const spec = withVerbCalls(parsed.spec!, shippedVerbCatalog().catalog);
  // Pin the previously shipped captain validation: accept a task role, reject duplicate IDs and unknown roles.
  const prior = parseDecomposition(JSON.stringify({ units: [
    { id: 'write', role: 'researcher', goal: 'Write' },
    { id: 'write', role: 'researcher', goal: 'Duplicate' },
    { id: 'other', role: 'unknown', goal: 'Invalid role' },
  ] }), spec, [], loadCaptainPolicy(), () => 'code', parseCheck);
  assert.deepEqual([prior.units.map(u => [u.id, u.role]), prior.refused], [[['write', 'researcher']], ['unit write: duplicate id', 'unit other: role «unknown» is not a task member of two-roles']]);
  // The outside brain supplies a plan, not the outcome asserted below.
  const brainAnswer = JSON.stringify({ units: [
    { id: 'find-facts', role: 'researcher', goal: 'Repair src/a.txt.', done_when: ['probe:pr-ready'] },
    { id: 'write-report', role: 'writer', goal: 'Repair src/b.txt.', done_when: ['probe:pr-ready'] },
  ] });
  let state: OrganState | null = null;
  let board = emptyBoard();
  let clock = 0;
  const starts: string[] = [];
  const inputs = join(ctx.universeRoot, 'organ-inputs');
  mkdirSync(inputs, { recursive: true });
  for (const name of ['a', 'b']) writeFileSync(join(inputs, `${name}.txt`), `old ${name}\n`);
  const repo = resolve(import.meta.dir, '../../../..');
  const templates = Object.fromEntries(['land-repair-task', 'mission'].map(id => [id, lintAgentDir(join(repo, 'graphs/loop-agents/_templates', id), { triggersDir: join(repo, 'graphs/triggers') })]));
  assert.deepEqual(templates['land-repair-task']!.errors, []);
  assert.deepEqual(templates.mission!.errors, []);
  const families = parseBrainFamilies(`apiVersion: elanous/elan-organ-brains@1\nfamilies:\n  openai-codex: { family: codex, channel: native, prefix: '' }\n`).families!;
  const voice = { steps: ['route:terra-default'], grades: { 'brain-high': ['route:terra-default'] }, agents: {}, condition: { fullAt: null, maxAgeMin: null } };
  const aggregates: Awaited<ReturnType<typeof runAggregate>>[] = [];
  const open = templateElanStart(async (templateId, request, opts) => {
      const role = opts.part!.role;
      const name = role === 'researcher' ? 'a' : 'b';
      const workdirPolicy = loadElanWorkdirPolicy();
      let runDir = '';
      let runId = '';
      const path = join(ctx.universeRoot, `organ-${name}.txt`);
      let time = Date.parse('2026-12-03T05:00:00Z');
      const now = () => new Date(time);
      const store = new WorkerRegistryStore(join(ctx.universeRoot, `worker-${name}.sqlite`), now);
      const driver: FleetDriver = {
        id: 'subagent',
        async spawn(_input, _policy, emit) {
          writeFileSync(path, readFileSync(join(inputs, `${name}.txt`), 'utf8').replace(/^old /u, 'repaired '));
          const artifacts = join(runDir, 'bodies', `body-${name}`, 'artifacts');
          mkdirSync(artifacts, { recursive: true });
          writeFileSync(join(artifacts, `${role}.artifact.json`), JSON.stringify({ apiVersion: 'elanous/elan-artifact@1', id: `${role}.out`, kind: 'doc', title: `Repair ${name}`, path, producedBy: { elan: runId, template: templateId, role }, version: 1, facts: { job: 'same-job' } }));
          setTimeout(() => emit({ kind: 'result', ok: true, summary: `repair ${name} completed` }), 0);
          return { ref: `ref-${name}`, registryId: `organ:repair-${name}`, adopt: false };
        },
        async collect() { return {}; }, async stop() { return 'stopped'; },
        async cleanup(ref) { return { salvaged: [], removed: [ref], left: [] }; },
      };
      const elanDeps: ElanDeps = {
        template: templates[templateId]!.compiled!, fleet: createWorkerFleet({ store, policy: loadWorkerFleetPolicy(), drivers: [driver] }), worldGuide: null,
        minimalWorld: () => ({ ...minimalWorld({ stateRoot: join(ctx.universeRoot, 'elan-state'), localOrgan: 'subagent', cwd: ctx.universeRoot, universe: 'sim', envKeep: ['PATH'] }),
          host: { hostname: 'sim-host', totalRamMb: 65536, freeRamMb: 65536, cpus: 16, load1: 0 }, locations: { repo: ctx.universeRoot, train: 'sim-train', gate: 'sim-gate', shell: 'sim-shell', window: 'sim-window' } }),
        memoryPort: () => ({ read: async () => { throw new Error('no memory device'); }, write: async () => {}, promote: async () => {} } as unknown as GraphMemoryPort),
        secrets: () => null, skills: () => null, env: { PATH: '/bin' }, now,
        sleep: async ms => { time += ms; await new Promise(r => setTimeout(r, 1)); },
        holder: `scene-${name}`, log() {}, judge: async (_check, c) => ({ ok: c.result.ok, evidence: c.result.summary }),
        workdir: { policy: workdirPolicy, resolve: ({ id }) => {
          runId = id;
          const c = resolveElanWorkdirContract({ run: id, universe: 'sim', prodRoot: join(ctx.universeRoot, 'prod'), stateRoot: join(ctx.universeRoot, 'state'), configDir: join(ctx.universeRoot, 'state'), stateDirSource: 'sim', runtimeRoot: repo, installed: false, execPath: process.execPath, installedEln: null, repo: ctx.universeRoot, worktreeRoot: 'trees', salvageRoot: 'salvage', parentEnv: { PATH: '/bin' } }, workdirPolicy);
          runDir = c.runDir; return c;
        } },
      };
      const handle = await startElan(request, elanDeps);
      if ('refused' in handle) { store.close(); return handle; }
      return { handle: { ...handle, done: handle.done.finally(() => store.close()) }, close() {} };
  }, 'organ:two-roles', undefined, () => {});
  const deps: LiveOrganDeps = {
    door: { async open(_need, _brain, start) { const h = await start(); return 'refused' in h ? h : { body: `elan:${h.elan}`, handle: h }; }, release() {} },
    async start(req) { starts.push(`${req.role}:${req.units.map(u => u.id).join(',')}`); return open(req); },
    brainOf: need => elanBrain({ member: need.brain, agent: need.template ?? 'x' }, voice, id => id === 'terra-default' ? { provider: 'openai-codex', modelId: 'fake-brain' } : null, families),
    async tick(facts, now, tdeps) { const r = await organTick(spec, state, facts, board, now, tdeps); state = r.state; board = r.board; return r; },
    aggregate: async input => { const aggregate = await runAggregate({ ...input, root: join(ctx.universeRoot, 'aggregate') }); aggregates.push(aggregate); return aggregate; },
    emit() {}, now: () => new Date(Date.parse('2026-12-04T01:00:00Z') + clock++ * 1000), sleep: async () => { await Bun.sleep(5); },
  };
  let report: Record<string, any> = {};
  const rc = await runLiveOrganCli('two-roles', undefined, 1000, true,
    { line: 'Repair src/a.txt and src/b.txt', onReport: r => { report = r; } }, {
      stateRoot: join(ctx.universeRoot, 'captain-state'),
      load: () => [{ name: 'two-roles', dir: ctx.universeRoot, source: 'repo', spec, errors: [], members: [], verbs: [], templateRoots: [] }],
      captainVoice: async () => ({ policy: loadCaptainPolicy(), profile: 'sim', members: {}, complete: async (_system, user) => { assert.ok(user.includes('Repair src/a.txt and src/b.txt')); return { text: brainAnswer, model: 'sim-brain', tried: [] }; } }),
      deps: async () => deps as any,
    });
  assert.equal(rc, 0, JSON.stringify(report));
  assert.deepEqual(starts, ['researcher:find-facts', 'writer:write-report']);
  assert.deepEqual(report.elans.map((e: { role: string; end: string }) => [e.role, e.end]), [['researcher', 'done'], ['writer', 'done']]);
  assert.equal(new Set(report.elans.map((e: { elan: string }) => e.elan)).size, 2);
  assert.deepEqual(report.units, ['find-facts', 'write-report']);
  assert.equal(aggregates.length, 1);
  const joined = aggregates[0]!;
  assert.equal(joined.outcome, 'package-ok');
  assert.deepEqual(joined.package.parts.map(p => p.id), ['researcher.out', 'writer.out']);
  assert.deepEqual(joined.checks.map(c => [c.id, c.ok]), [['same-job', true]]);
  const files = joined.package.parts.map(p => readFileSync(p.path, 'utf8').trim());
  assert.deepEqual(files, ['repaired a', 'repaired b']);
  const simple = await simpleCaptain(join(ctx.universeRoot, 'simple'));
  assert.deepEqual(simple, ['repaired a', 'repaired b']);
  assert.deepEqual(files, simple);
  ctx.recorder.event('two-roles-joined', { starts, files, simple });
}

const originalScene: SimWorldScenario = {
  id: 'CAPTAIN-MAKES-ELANS-REST-C1',
  title: 'A job forms distinct roles and joins the same result as a simple captain',
  async run(ctx) {
    const previousConfig = getElanousConfigDirOverride();
    setElanousConfigDir(ctx.universeRoot);
    try {
      const parsed = parseOrganSpec(ORGAN);
      if (!parsed.spec) throw Error(parsed.errors.join('; '));
      const spec = withVerbCalls(parsed.spec, shippedVerbCatalog().catalog);
      const answer = JSON.stringify({ units: [
        { id: 'write', role: 'writer', goal: 'Sum the numbers in the job.' },
        { id: 'review', role: 'reviewer', goal: 'Check the sum of the numbers in the job.' },
      ] });
      const result = parseDecomposition(answer, spec, [], loadCaptainPolicy(), () => 'code', parseCheck);
      assert.deepEqual(result.units.map(u => [u.id, u.role]), [['write', 'writer'], ['review', 'reviewer']]);
      assert.deepEqual(result.refused, []);
      const invalid = parseDecomposition(JSON.stringify({ units: [
        { id: 'write', role: 'writer', goal: 'Write' },
        { id: 'write', role: 'writer', goal: 'Duplicate' },
        { id: 'other', role: 'unknown', goal: 'Invalid role' },
      ] }), spec, [], loadCaptainPolicy(), () => 'code', parseCheck);
      assert.deepEqual(invalid.refused, ['unit write: duplicate id', 'unit other: role «unknown» is not a task member of sim-job']);
      const jobFile = join(ctx.universeRoot, 'job.json');
      writeFileSync(jobFile, JSON.stringify({ numbers: [19, 23] }));
      const compute = () => (JSON.parse(readFileSync(jobFile, 'utf8')) as { numbers: number[] }).numbers.reduce((a, b) => a + b, 0);
      let state: OrganState | null = null, board = emptyBoard(), clock = 0;
      const started: string[] = [], released: string[] = [];
      const aggregates: Array<Awaited<ReturnType<typeof runAggregate>>> = [];
      const families = parseBrainFamilies("apiVersion: elanous/elan-organ-brains@1\nfamilies:\n  openai-codex: { family: codex, channel: native, prefix: '' }\n").families!;
      const voice = { steps: ['route:test'], grades: { 'brain-high': ['route:test'] }, agents: {}, condition: { fullAt: null, maxAgeMin: null } };
      const deps: LiveOrganDeps = {
        door: { async open(_need, _brain, start) { const h = await start(); return 'refused' in h ? h : { body: `elan:${h.elan}`, handle: h }; }, release(_organ, lease) { released.push(lease); } },
        async start(req) {
          started.push(req.role);
          assert.deepEqual(req.units.map(u => [u.id, u.goal]), req.role === 'writer'
            ? [['write', 'Sum the numbers in the job.']]
            : [['review', 'Check the sum of the numbers in the job.']]);
          const path = join(ctx.universeRoot, `${req.role}.txt`), value = compute();
          writeFileSync(path, String(value));
          const artifact = { apiVersion: 'elanous/elan-artifact@1' as const, id: `${req.role}.out`, kind: 'doc' as const, title: req.role, path, producedBy: { elan: 'device', template: req.template, role: req.role }, version: 1, facts: { value } };
          return { elan: `elan-${req.role}`, done: new Promise(resolve => setTimeout(() => resolve({ verdict: 'done', reason: 'device completed', artifacts: [artifact] }), 5)) };
        },
        brainOf: need => elanBrain({ member: need.brain, agent: need.template ?? 'x' }, voice, () => ({ provider: 'openai-codex', modelId: 'fake' }), families),
        async tick(facts, now, ports) { const r = await organTick(spec, state, facts, board, now, ports); state = r.state; board = r.board; return r; },
        aggregate: async i => { const aggregate = await runAggregate({ ...i, root: ctx.universeRoot }); aggregates.push(aggregate); return aggregate; },
        emit: () => undefined,
        now: () => new Date(Date.parse('2026-12-04T01:00:00Z') + clock++ * 30_000),
        sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
      };
      const fixture = loadOrgans().find(o => o.spec?.level === 'live');
      if (!fixture) throw Error('Missing live organ fixture');
      const reports: Record<string, unknown>[] = [];
      const status = await runLiveOrganCli('sim-job', undefined, 30, true,
        { line: 'Sum the numbers in the job.', onReport: r => { reports.push(r); } }, {
          stateRoot: ctx.universeRoot,
          load: () => [{ ...fixture, name: 'sim-job', spec }],
          captainVoice: async () => ({ policy: loadCaptainPolicy(), profile: 'sim', members: {},
            complete: async (_system, user) => { assert.ok(user.includes('Sum the numbers in the job.')); return { text: answer, model: 'fake', tried: ['fake'] }; } }),
          deps: async () => deps,
        });
      const report = reports.at(-1), combined = aggregates.at(-1);
      assert.equal(status, 0);
      assert.equal(report?.outcome, 'ok');
      assert.deepEqual(report?.units, ['write', 'review']);
      assert.deepEqual(started, ['writer', 'reviewer']);
      const elans = report?.elans as Array<{ elan: string; role: string }>;
      assert.deepEqual(elans.map(e => [e.elan, e.role]), [['elan-writer', 'writer'], ['elan-reviewer', 'reviewer']]);
      assert.equal(new Set(elans.map(e => e.elan)).size, 2);
      assert.equal(released.length, 2);
      assert.equal(combined?.outcome, 'package-ok');
      assert.deepEqual(combined?.package.parts.map(p => [p.id, p.producedBy.role, p.facts.value]), [['writer.out', 'writer', 42], ['reviewer.out', 'reviewer', 42]]);
      assert.deepEqual(combined?.checks.map(c => [c.id, c.ok]), [['matches', true]]);
      assert.deepEqual(combined?.package.parts.map(p => readFileSync(p.path, 'utf8')), ['42', '42']);
      const refusedReports: Record<string, unknown>[] = [];
      const refused = await runLiveOrganCli('sim-job', undefined, 30, true,
        { line: 'Sum the numbers in the job.', onReport: r => { refusedReports.push(r); } }, {
          stateRoot: join(ctx.universeRoot, 'empty-answer'), load: () => [{ ...fixture, name: 'sim-job', spec }],
          captainVoice: async () => ({ policy: loadCaptainPolicy(), profile: 'sim', members: {},
            complete: async () => ({ text: '', model: 'fake', tried: ['fake'] }) }),
          deps: async () => { throw Error('Empty decomposition must not start Elans'); },
        });
      assert.equal(refused, 2);
      assert.equal(refusedReports.at(-1)?.outcome, 'error');
      assert.deepEqual(started, ['writer', 'reviewer']);
      const job = plainWork({ do: 'Sum the numbers in the job.', gives: 'data', write: [], done: [{ id: 'D1', text: 'The sum is correct' }] });
      let simpleAnswer: string | undefined;
      const simple = await runCaptain({
        lease: { batch: 'same-job', captain: 'simple', until: 100, envelopes: [job] }, places: 1,
        now: () => 0, renew: () => 100,
        batch: group => group.map(e => ({ envelope: envelopeId(e), reply: `GRID_RECEIPT ${envelopeId(e)}\nD1 proven computed from job\nanswer ${compute()}\nGRID_END` })),
        settle: receipt => { simpleAnswer = receipt.answer; return receipt.complete && receipt.answer ? 'taken' : 'stuck'; },
      });
      assert.deepEqual(simple, { done: 1, said: 0, stuck: 0, stopped: null });
      assert.equal(simpleAnswer, '42');
      assert.equal(String(combined!.package.parts[0]!.facts.value), simpleAnswer);
      ctx.recorder.event('captain.joined', { started, outcome: combined?.outcome, simpleAnswer });
      await runTwoRolesCheck(ctx);
      return { ok: true as const };
    } catch (error) {
      return simWorldFailure('role assignment or aggregation failed', String(error instanceof Error ? error.stack : error));
    } finally {
      if (previousConfig) setElanousConfigDir(previousConfig); else resetElanousConfigDir();
    }
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  originalScene,
  { ...originalScene, id: 'CAPTAIN-MAKES-ELANS-REST-C1-REST-REMAINING' },
];
