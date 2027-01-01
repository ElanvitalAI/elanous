// CAPTAIN-ALONE — preserves explicit retry evidence and exercises the real captain's durable receipts.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createWorkerFleet, loadWorkerFleetPolicy, type FleetDriver } from '../../../worker/fleet.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { startElan, resetElanWorldCache } from '../../../loop-agent/v5/elan-life.js';
import { createElanLedger } from '../../../loop-agent/v5/elan-ledger.js';
import { minimalWorld } from '../../../loop-agent/v5/world.js';
import { parseOrganSpec } from '../../../kit/elan-organ/spec.js';
import { emptyBoard, organTick } from '../../../kit/elan-organ/tick.js';
import { captainHere, type CaptainPorts } from '../../../kit/grid/captain-live.js';
import { envelopeId } from '../../../kit/grid/envelope.js';
import { plainWork } from './grid-work-envelope.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const yaml = `
apiVersion: elanous/elan-organ@1
id: retry-sim
title: retry
goal: retry
level: live
priority: $policies.priority
members:
  - { role: convener, kind: resident, agent: dsp, duty: convene }
  - { role: doctor, kind: resident, agent: run-doctor, duty: reap }
  - { role: worker, kind: task, template: mission, isolation: none, max: $policies.per_role_max, duty: work }
form: { source: weave-boundary, units_at_least: $policies.units_min, window_min: $policies.window_min }
dissolve: { when_all_done: true, on_budget_exhausted: true, idle_min: $policies.idle_min }
budget: { elan_runs_max: $policies.runs_max, wall_min: $policies.wall_min }
members_fresh_min: $policies.fresh_min
captain: { order: [convener, worker, doctor] }
verbs:
  - { verb: collect }
signals: { topics: [organ.formed, organ.split], subscribers: [convener, doctor] }
supervisor: { ref: run-doctor, arg: { max_edits: $policies.max_edits, allowed_kinds: [agent], authority: [repair, add-node] } }
contract:
  kpis: [{ name: organ_backlog, at_most: $policies.zero }, { name: organ_members_down, at_most: $policies.zero }]
  organs: { organ_backlog: [split, resplit], organ_members_down: [reap, rebind] }
policies: { priority: 3, per_role_max: 2, units_min: 1, window_min: 240, idle_min: 120, runs_max: 8, wall_min: 600, fresh_min: 30, max_edits: 2, zero: 0 }
`;
async function runJob(root: string, cut: boolean) {
  const repo = join(root, 'repo'), dir = join(root, 'chunk');
  mkdirSync(join(repo, 'src'), { recursive: true }); mkdirSync(dir, { recursive: true });
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@invalid', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'src/a.txt'), 'old a\n'); writeFileSync(join(repo, 'src/b.txt'), 'old b\n');
  git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'base'); const base = git(repo, 'rev-parse', 'HEAD');
  const work = ['a', 'b'].map(x => plainWork({ do: `Repair src/${x}.txt.`, write: [`src/${x}.txt`], done: [{ id: 'D1', text: `${x} is repaired` }] }));
  const chunk = (captain: string) => writeFileSync(join(dir, 'chunk.json'), JSON.stringify({ batch: 'alone', captain, base, places: 1, tries: 2, envelopes: work }));
  const lease = (captain: string, until: number) => writeFileSync(join(dir, 'lease.json'), JSON.stringify({ batch: 'alone', captain, until }));
  const calls: string[] = [];
  const batch: CaptainPorts['batch'] = async goal => {
    const index = work.findIndex(e => goal.goal.includes(envelopeId(e))); assert.ok(index >= 0);
    const name = ['a', 'b'][index]!; calls.push(name);
    if (cut && calls.length === 2) { lease('first', 0); return [{ id: goal.id, state: 'failed', summary: 'captain disappeared' }]; }
    const folder = join(root, `body-${calls.length}`), branch = `body-${calls.length}`;
    git(repo, 'worktree', 'add', '-q', '-b', branch, folder, goal.base);
    writeFileSync(join(folder, `src/${name}.txt`), `repaired ${name}\n`);
    git(folder, 'add', '.');
    const receipt = `GRID_RECEIPT ${envelopeId(work[index]!)}\nD1 proven repaired\nGRID_END`;
    git(folder, 'commit', '-qm', `repair ${name}\n\n${receipt}`);
    return [{ id: goal.id, state: 'done', summary: `CODE ${branch} ${goal.base}..${git(folder, 'rev-parse', 'HEAD')}\n${receipt}` }];
  };
  const ports: CaptainPorts = { batch, now: () => 1, see: async (_, e) => new Map(e.done.map(d => [d.id, { state: 'green' as const, by: 'simulated external check' }])) };
  chunk('first'); lease('first', 100);
  let end = await captainHere(dir, repo, ports);
  if (cut) {
    assert.equal(end.stopped, 'lease-lost');
    assert.deepEqual(calls, ['a', 'b']);
    chunk('replacement'); lease('replacement', 100);
    end = await captainHere(dir, repo, ports);
    assert.deepEqual(calls, ['a', 'b', 'b'], 'replacement must not rerun the finished part');
  } else assert.deepEqual(calls, ['a', 'b']);
  assert.deepEqual([end.done, end.stuck, end.stopped, end.left.length], [2, 0, null, 0]);
  assert.ok(end.head);
  const files = ['a', 'b'].map(name => git(repo, 'show', `${end.head}:src/${name}.txt`));
  assert.deepEqual(files, ['repaired a', 'repaired b']);
  const disk = JSON.parse(readFileSync(join(dir, 'end.json'), 'utf8')) as { done: number; head: string };
  assert.equal(disk.done, 2); assert.equal(disk.head, end.head);
  return files;
}

// The outside maker and reader are separate fake conversations; captain, git and its result are real.
async function checkedJob(root: string, readerMode: 'independent' | 'same-session' | 'missing-line') {
  const repo = join(root, 'repo'), dir = join(root, 'chunk');
  mkdirSync(join(repo, 'src'), { recursive: true }); mkdirSync(dir, { recursive: true });
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@invalid', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'src/a.txt'), 'old a\n'); writeFileSync(join(repo, 'src/b.txt'), 'old b\n');
  git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'base');
  const base = git(repo, 'rev-parse', 'HEAD');
  const work = ['a', 'b'].map(name => plainWork({ do: `Repair src/${name}.txt.`, inputs: [], write: [`src/${name}.txt`], done: [{ id: 'D1', text: `${name} has the new value` }, { id: 'D2', text: `${name} has a newline` }] }));
  writeFileSync(join(dir, 'chunk.json'), JSON.stringify({ batch: 'checked', captain: 'captain', base, places: 1, tries: 1, envelopes: work }));
  writeFileSync(join(dir, 'lease.json'), JSON.stringify({ batch: 'checked', captain: 'captain', until: 100 }));
  const made: string[] = [], checked: string[] = [];
  const end = await captainHere(dir, repo, {
    now: () => 1,
    see: async (_, e) => new Map(e.done.map(d => [d.id, { state: 'said' as const, by: 'needs independent reading' }])),
    batch: async goal => {
      const index = work.findIndex(e => goal.goal.includes(envelopeId(e))); assert.ok(index >= 0);
      const name = ['a', 'b'][index]!, branch = `maker-${name}`, folder = join(root, branch); made.push(name);
      git(repo, 'worktree', 'add', '-q', '-b', branch, folder, goal.base);
      writeFileSync(join(folder, `src/${name}.txt`), `new ${name}\n`); git(folder, 'add', '.');
      const receipt = `GRID_RECEIPT ${envelopeId(work[index]!)}\nD1 proven value\nD2 proven newline\nGRID_END`;
      git(folder, 'commit', '-qm', `repair ${name}\n\n${receipt}`);
      return [{ id: goal.id, state: 'done', summary: `CODE ${branch} ${goal.base}..${git(folder, 'rev-parse', 'HEAD')}\n${receipt}`, sessionId: 'maker-session', answeredBy: [{ provider: 'sim', model: 'maker' }] }];
    },
    read: { companyOf: b => b.model, batch: async goal => {
      const index = work.findIndex(e => goal.goal.includes(envelopeId(e))); assert.ok(index >= 0);
      const name = ['a', 'b'][index]!; checked.push(name);
      assert.ok(goal.goal.includes(`- D1: ${name} has the new value`));
      assert.ok(goal.goal.includes(`- D2: ${name} has a newline`));
      assert.ok(goal.goal.includes(`+new ${name}`));
      const reply = `GRID_READ ${envelopeId(work[index]!)}\nD1 yes src/${name}.txt has new value\n${readerMode === 'missing-line' ? '' : `D2 yes src/${name}.txt has newline\n`}GRID_END`;
      return [{ id: goal.id, state: 'done', summary: '', reply, sessionId: readerMode === 'same-session' ? 'maker-session' : 'reader-session', answeredBy: [{ provider: 'sim', model: 'reviewer' }] }];
    } },
  });
  assert.deepEqual(made, ['a', 'b']); assert.deepEqual(checked, ['a', 'b']);
  if (readerMode === 'independent') {
    assert.deepEqual([end.agreed, end.said, end.stuck, end.stopped], [2, 0, 0, null]);
    assert.deepEqual(end.agreedBy.map(r => [r.do, r.reader, r.why]), [
      ['Repair src/a.txt.', ['reviewer'], 'D1: src/a.txt has new value; D2: src/a.txt has newline'],
      ['Repair src/b.txt.', ['reviewer'], 'D1: src/b.txt has new value; D2: src/b.txt has newline'],
    ]);
    assert.ok(end.head); assert.deepEqual(['a', 'b'].map(name => git(repo, 'show', `${end.head}:src/${name}.txt`)), ['new a', 'new b']);
    const saved = JSON.parse(readFileSync(join(dir, 'end.json'), 'utf8')) as typeof end;
    assert.deepEqual(saved.agreedBy, end.agreedBy); assert.equal(saved.head, end.head);
  } else {
    assert.deepEqual([end.agreed, end.said, end.agreedBy.length], [0, 2, 0]);
    for (const row of end.read) assert.match(row.why, readerMode === 'same-session' ? /maker conversation cannot read its own work/u : /D2: not answered/u);
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAPTAIN-ALONE', title: 'A failed part keeps an explicit reason while the captain resumes open work',
  async run(ctx) {
    const parsed = parseOrganSpec(yaml);
    if (!parsed.spec) throw new Error(parsed.errors.join(' · '));
    const now = new Date('2026-12-11T15:00:00.000Z');
    const facts = { pending: [{ id: 'work', since: now.toISOString() }], members: { convener: 'up', doctor: 'up' } as const, hands: null };
    mkdirSync(ctx.universeRoot, { recursive: true });
    const first = await organTick(parsed.spec, null, facts, emptyBoard(), now);
    const slot = first.state.slots[0]!.id;
    const failed = await organTick(parsed.spec, first.state, { ...facts, stages: { [slot]: 'failed' }, failureReasons: { [slot]: '   ' } }, first.board, now);
    const file = join(ctx.universeRoot, 'retry-observed.json');
    writeFileSync(file, JSON.stringify(failed.state.units.work!.retry));
    const observed = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(observed.reason, 'member failed without a reason');
    assert.equal(observed.failures, 1);
    assert.equal(observed.blocked, false);
    // The captain's real life returns the two results and their separate, named judgments.
    resetElanWorldCache();
    const root = join(ctx.universeRoot, 'captain-job');
    let clock = Date.parse('2026-12-11T15:00:00Z');
    const clockNow = () => new Date(clock);
    const store = new WorkerRegistryStore(join(root, 'workers.sqlite'), clockNow);
    const launches: string[] = []; const judged: string[] = [];
    const driver: FleetDriver = {
      id: 'subagent',
      async spawn(input, _policy, emit) {
        const part = (input.goal ?? '').includes(' — first') ? 'first' : 'second';
        launches.push(part);
        setTimeout(() => emit({ kind: 'result', ok: true, summary: part === 'first' ? 'first output' : 'second output' }), 0);
        return { ref: `member-${part}`, registryId: `organ:member-${part}`, adopt: false };
      },
      async collect() { return {}; },
      async stop() { return 'stopped'; },
      async cleanup(ref) { return { salvaged: [], removed: [ref], left: [] }; },
    };
    try {
      const repo = resolve(import.meta.dir, '../../../..');
      const template = lintAgentDir(join(repo, 'graphs/loop-agents/_templates/land-repair-task'), { triggersDir: join(repo, 'graphs/triggers') });
      if (!template.compiled) throw Error(template.errors.join(' · '));
      const task = { ...template.compiled, task: { ...template.compiled.task!, doneWhen: [] } };
      const h = await startElan({ goal: 'complete both parts', items: ['first', 'second'], doneWhen: ['condition A', 'condition B'], owner: 'sim' }, {
        template: task, fleet: createWorkerFleet({ store, policy: loadWorkerFleetPolicy(), drivers: [driver] }), worldGuide: null,
        minimalWorld: () => ({ ...minimalWorld({ stateRoot: root, localOrgan: 'subagent', cwd: root, universe: 'sim', envKeep: ['PATH'] }),
          host: { hostname: 'sim-host', totalRamMb: 65536, freeRamMb: 65536, cpus: 16, load1: 0 }, locations: { repo: root, train: 'sim-train', gate: 'sim-gate' } }),
        memoryPort: () => null, secrets: () => null, skills: () => null, env: { PATH: '/bin' }, now: clockNow,
        sleep: async ms => { clock += ms; await new Promise(r => setTimeout(r, 1)); }, ledger: () => createElanLedger(join(root, 'ledger'), clockNow),
        log() {}, holder: 'sim', judge: async (check, context) => {
          judged.push(`${context.unit}:${check}`);
          return { ok: true, evidence: `checked ${check} for ${context.unit}` };
        },
      });
      if ('refused' in h) throw Error(h.refused);
      const result = await h.done;
      assert.equal(result.verdict, 'done');
      assert.deepEqual(launches, ['first', 'second']);
      assert.deepEqual(judged, ['first:condition A', 'first:condition B', 'second:condition A', 'second:condition B']);
      assert.deepEqual(result.units.map(u => ({ unit: u.unit, result: u.result, checks: u.checks })), [
        { unit: 'first', result: 'first output', checks: [{ check: 'condition A', ok: true, evidence: 'checked condition A for first' }, { check: 'condition B', ok: true, evidence: 'checked condition B for first' }] },
        { unit: 'second', result: 'second output', checks: [{ check: 'condition A', ok: true, evidence: 'checked condition A for second' }, { check: 'condition B', ok: true, evidence: 'checked condition B for second' }] },
      ]);
    } finally { store.close(); }
    ctx.recorder.event('retry-reason-observed', observed);
    try {
      const normal = await runJob(join(ctx.universeRoot, 'normal'), false);
      const resumed = await runJob(join(ctx.universeRoot, 'resumed'), true);
      assert.deepEqual(resumed, normal);
      await checkedJob(join(ctx.universeRoot, 'independent'), 'independent');
      await checkedJob(join(ctx.universeRoot, 'same-session'), 'same-session');
      await checkedJob(join(ctx.universeRoot, 'missing-line'), 'missing-line');
      ctx.recorder.event('captain.resumed', { checked: 'two results and the saved end' });
      ctx.recorder.event('captain.independent-check', { checked: 'two parts, four conditions and reader identity' });
      return { ok: true as const };
    } catch (error) { return simWorldFailure('captain checked work or resume failed', String(error instanceof Error ? error.stack : error)); }
  },
}];
