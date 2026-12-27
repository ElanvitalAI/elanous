//   W7 the task Elan resolves the contract once, validates it at wake, hands it to every organ and records it in the envelope
//   W8 receptor (대표 21:3x «세포 수용체처럼»): the contract is read from the world — the federation guide's facts win with their
//      source · the single-PC defaults say they are defaults · a fact nobody gives (gate) is «unobservable», never guessed ·
//      a world that names another universe is refused · no repo anywhere → «missing-repo»
//   W9 ELAN-HINT-FREE-KPI: the envelope lists every hint given outside the world (approval · area · steer) — a hint-free run []
import { expect, test } from 'bun:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { lintAgentDir } from '../loop-agent/v3/agent-yaml.js';
import { resetElanWorldCache, startElan } from '../loop-agent/v5/elan-life.js';
import { minimalWorld, overlayGuideWorkdir, type ElanWorldWorkdir } from '../loop-agent/v5/world.js';
import { buildFederationModel, readFederationSources } from '../nexus/world/guide/adapters/federation.js';
import { validateWorldModel } from '../nexus/world/guide/model.js';
import { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import { createWorkerFleet, loadWorkerFleetPolicy } from './fleet.js';
import { elanWorkdirFactsFromWorld, resolveElanWorkdirContract, validateElanWorkdirContract } from './workdir-contract.js';
import { facts, POLICY, tmp, TREE } from './workdir-contract.sim.fixtures.js';
import { oldFormText } from '../graph-v2/graph-document.js';

test('W7 the task Elan validates the contract at wake, hands it to every organ, records it in the envelope', async () => {
  const lint = lintAgentDir(join(TREE, 'graphs', 'loop-agents', '_templates', 'land-repair-task'), { triggersDir: join(TREE, 'graphs', 'triggers') });
  expect(lint.ok).toBe(true);
  const dir = tmp('wd-elan-');
  const store = new WorkerRegistryStore(join(dir, 'worker-registry.sqlite'));
  const seen: unknown[] = [];
  const organ = (id: string) => ({ id, async spawn(input: { params?: Record<string, unknown> }, _p: unknown, emit: (e: { kind: 'result'; ok: boolean; summary: string }) => void) {
    seen.push(input.params?.workdir); setTimeout(() => emit({ kind: 'result', ok: true, summary: 'PR is ready' }), 1);
    return { ref: `${id}-${seen.length}`, registryId: `${id}:${seen.length}`, adopt: false };
  }, async collect() { return { tail: 'PR is ready', result: { ok: true, summary: 'PR is ready' } }; }, async stop() { return 'stopped'; } });
  const fleet = createWorkerFleet({ store, policy: loadWorkerFleetPolicy(), drivers: ['subagent', 'hand', 'child-harness', 'ta'].map(organ) as never });
  let clock = Date.parse('2026-12-03T12:00:00.000Z');
  // a synthetic world host: the organ-capacity check must not read the loaded test machine (gcp4 load 15+ → «cpu: 0 slots» → the Elan waits)
  const world = { ...minimalWorld({ stateRoot: join(dir, 'state'), localOrgan: 'child-harness', cwd: '/src/tree', universe: 'test', envKeep: ['PATH'] }), organs: ['subagent', 'hand', 'child-harness', 'ta'],
    host: { hostname: 'sim-host', totalRamMb: 65_536, freeRamMb: 65_536, cpus: 16, load1: 0 },
    // land-repair-task observes the train and the gate (unobservable without them → the Elan fails before any organ)
    locations: { repo: '/src/tree', train: 'sim-train', gate: 'sim-gate' } };
  const base = {
    template: lint.compiled!, fleet, worldGuide: null, minimalWorld: () => world, memoryPort: () => null, secrets: () => null, skills: () => null,
    env: { PATH: '/usr/bin' }, now: () => new Date(clock), sleep: async (ms: number) => { clock += ms; await new Promise((r) => setTimeout(r, 2)); },
    log: () => undefined, holder: 'w7', judge: async () => ({ ok: true, evidence: 'judged' }),
  };
  try {
    resetElanWorldCache();
    const bad = await startElan({ goal: 'PR 1 refused — bring it back', doneWhen: ['probe:pr-ready'], owner: 'TC', area: { repo: 'r-w7' } },
      { ...base, workdir: { policy: POLICY, resolve: ({ id }) => resolveElanWorkdirContract(facts({ run: id, elnArgv: ['/opt/eln'] }), POLICY) } });
    expect('refused' in bad && bad.refused.startsWith('workdir contract refused: universe-mismatch — a test-universe body of a tree parent must run')).toBe(true);
    expect(seen.length).toBe(0);
    resetElanWorldCache();
    const ok = await startElan({ goal: 'PR 2 refused — bring it back', doneWhen: ['probe:pr-ready'], owner: 'TC', area: { repo: 'r-w7b' } },
      { ...base, workdir: { policy: POLICY, resolve: ({ id }) => resolveElanWorkdirContract(facts({ run: id }), POLICY) } });
    if ('refused' in ok) throw new Error(ok.refused);
    const r = await ok.done;
    expect(r.workdir?.run).toBe(r.id);
    expect(r.workdir?.universe).toBe('test');
    expect(r.workdir?.eln.argv.slice(0, 2)).toEqual(['/usr/local/bin/bun', '/src/tree/bin/elanous.mjs']);
    expect(seen.length >= 1).toBe(true);
    expect(seen.every((w) => (w as { run?: string } | undefined)?.run === r.id)).toBe(true);
    expect(r.cleanse.autopsyKept).toEqual([]);
  } finally { store.close(); }
});

test('W7c plain user folder (no repo anywhere): a document Elan with work organs wakes and grows its organ · a code Elan is still refused «missing-repo» (INQUIRY-PLAIN-FOLDER · 12-08 customer-a rehearsal)', async () => {
  // a document template with work organs and no repo need (the research-brief researcher minus its `needs: [repo]` line —
  // a user folder has no repo to observe)
  const src = join(TREE, 'plugins', 'research-brief', 'graphs', 'loop-agents', '_templates', 'desk-researcher');
  const docDir = tmp('wd-doc-tpl-');
  for (const f of ['agent.yaml', 'pack.yaml', 'workflow.yaml', 'soul.md', 'knowhow.md']) {
    if (!existsSync(join(src, f))) continue;
    const text = readFileSync(join(src, f), 'utf8');
    writeFileSync(join(docDir, f), f === 'pack.yaml' ? text.replace(/^needs: \[repo\]\n/m, '') : f === 'workflow.yaml' ? oldFormText(text, join(src, f)) : text);
  }
  const doc = lintAgentDir(docDir, { triggersDir: join(TREE, 'graphs', 'triggers') });
  expect(doc.ok).toBe(true);
  expect(doc.compiled!.task?.organs.deliverable).toBe('document');
  const code = lintAgentDir(join(TREE, 'graphs', 'loop-agents', '_templates', 'land-repair-task'), { triggersDir: join(TREE, 'graphs', 'triggers') });
  expect(code.compiled!.task?.organs.deliverable ?? 'code').toBe('code');
  const dir = tmp('wd-plain-');
  const store = new WorkerRegistryStore(join(dir, 'worker-registry.sqlite'));
  const seen: unknown[] = [];
  const organ = (id: string) => ({ id, async spawn(input: { params?: Record<string, unknown> }, _p: unknown, emit: (e: { kind: 'result'; ok: boolean; summary: string }) => void) {
    seen.push(input.params?.deliverable); setTimeout(() => emit({ kind: 'result', ok: true, summary: 'elan-artifact@1 notes' }), 1);
    return { ref: `${id}-${seen.length}`, registryId: `${id}:${seen.length}`, adopt: false };
  }, async collect() { return { tail: 'elan-artifact@1', result: { ok: true, summary: 'elan-artifact@1' } }; }, async stop() { return 'stopped'; } });
  const fleet = createWorkerFleet({ store, policy: loadWorkerFleetPolicy(), drivers: ['subagent', 'hand', 'child-harness', 'ta'].map(organ) as never });
  let clock = Date.parse('2026-12-08T05:00:00.000Z');
  // the plain folder: no repo location anywhere (a user's own project folder)
  const world = { ...minimalWorld({ stateRoot: join(dir, 'state'), localOrgan: 'child-harness', cwd: dir, universe: 'test', envKeep: ['PATH'] }), organs: ['subagent', 'hand', 'child-harness', 'ta'],
    host: { hostname: 'sim-host', totalRamMb: 65_536, freeRamMb: 65_536, cpus: 16, load1: 0 }, locations: {} };
  const base = {
    fleet, worldGuide: null, minimalWorld: () => world, memoryPort: () => null, secrets: () => null, skills: () => null,
    env: { PATH: '/usr/bin' }, now: () => new Date(clock), sleep: async (ms: number) => { clock += ms; await new Promise((r) => setTimeout(r, 2)); },
    log: () => undefined, holder: 'w7c', judge: async () => ({ ok: true, evidence: 'judged' }),
    workdir: { policy: POLICY, resolve: ({ id }: { id: string }) => resolveElanWorkdirContract(facts({ run: id, repo: null }), POLICY) },
  };
  try {
    resetElanWorldCache();
    const refused = await startElan({ goal: 'PR 3 refused — bring it back', doneWhen: ['probe:pr-ready'], owner: 'TC', area: { repo: 'r-w7c' } },
      { ...base, template: code.compiled! });
    expect('refused' in refused && refused.refused.includes('missing-repo')).toBe(true);
    resetElanWorldCache();
    const ok = await startElan({ goal: 'Write research notes on the company', doneWhen: ['probe:artifact'], owner: 'OP', area: { role: 'research' } },
      { ...base, template: doc.compiled! });
    if ('refused' in ok) throw new Error(ok.refused);
    // woke past the run-level contract: it grows its first organ (a plain document body · deliverable rides the spawn)
    for (let i = 0; i < 200 && seen.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
    expect(seen[0]).toBe('document');
    ok.stop('w7c done');
    await ok.done;
  } finally { store.close(); }
});

test('W8 receptor: the contract is read from the world — guide facts win with their source · a fact nobody gives is «unobservable», never guessed', async () => {
  const pc = minimalWorld({ stateRoot: '/tmp/w8-state', localOrgan: 'child-harness', cwd: '/src/tree', universe: 'test', envKeep: ['PATH'],
    bodyRoots: { worktreeRoot: '.worktrees/capsule', salvageRoot: '.worktrees/capsule-salvage', source: 'worker-fleet.yaml child-harness' } });
  // ① no guide: the single-PC defaults, each named as such · no gate → missing (a typed fact, not a default host)
  const self = facts({ run: 'elan-w8-1', repo: null, worktreeRoot: null, salvageRoot: null });
  const bare = resolveElanWorkdirContract(elanWorkdirFactsFromWorld(pc.workdir, self), POLICY);
  expect(bare.repo).toBe('/src/tree');
  expect(bare.worktreeRoot).toBe('/src/tree/.worktrees/capsule');
  expect(bare.provenance.repo).toBe('minimal: working directory');
  expect(bare.provenance.worktreeRoot).toBe('minimal: worker-fleet.yaml child-harness');
  expect(bare.missing.map((m) => m.fact)).toEqual(['gate']);
  expect(bare.gate).toBeNull();
  // ② the federation guide's facts (world-guide.yaml workdir → world-model/1 workdir) laid over it
  const fed = buildFederationModel(readFederationSources(tmp('wd-fed-')));
  expect(fed.errors).toEqual([]);
  expect(fed.model?.workdir).toEqual({ worktreeRoot: '.worktrees/capsule', salvageRoot: '.worktrees/capsule-salvage', gate: { tool: 'pregate', hosts: [], hostRole: 'gate', mode: 'light' } });
  expect(validateWorldModel(fed.model)).toEqual([]);
  const guided = overlayGuideWorkdir(pc, { version: 7, adapter: 'federation', workdir: fed.model!.workdir });
  const c = resolveElanWorkdirContract(elanWorkdirFactsFromWorld(guided.workdir, self), POLICY);
  expect(c.gate).toEqual({ tool: 'pregate', hosts: [], hostRole: 'gate', mode: 'light' });
  expect(c.provenance.gate).toBe('world-guide v7 (federation)');
  expect(c.provenance.worktreeRoot).toBe('world-guide v7 (federation)');
  expect(c.provenance.repo).toBe('minimal: working directory'); // the guide does not name the repo — the minimal fact stays
  expect(c.missing).toEqual([]);
  // ③ a world that says another universe than the one this parent runs in is refused
  const lying = { ...guided.workdir!, universe: { value: 'prod' as const, source: 'world-guide v7 (federation)' } };
  const v = validateElanWorkdirContract(resolveElanWorkdirContract(elanWorkdirFactsFromWorld(lying, self), POLICY), { scope: 'run', policy: POLICY });
  expect(!v.ok && v.reasons.map((r) => r.detail)).toEqual(['the world says universe prod but this parent runs in test']);
  // ④ a world with no repo at all: the run is refused «missing-repo» (the Elan names the gap instead of picking a directory)
  const noRepo = resolveElanWorkdirContract(elanWorkdirFactsFromWorld({ ...pc.workdir!, repo: null }, self), POLICY);
  expect(noRepo.missing.map((m) => m.fact)).toEqual(['repo', 'gate']);
  const nv = validateElanWorkdirContract(noRepo, { scope: 'run', policy: POLICY });
  expect(!nv.ok && nv.reasons.map((r) => r.code)).toEqual(['missing-repo']);
  expect(validateElanWorkdirContract(noRepo, { scope: 'plain-run', policy: POLICY })).toEqual({ ok: true });
});

test('W9 the envelope names every hint given outside the world (approval · area · steer) — a hint-free run has none', async () => {
  const lint = lintAgentDir(join(TREE, 'graphs', 'loop-agents', '_templates', 'land-repair-task'), { triggersDir: join(TREE, 'graphs', 'triggers') });
  const dir = tmp('wd-hints-');
  const store = new WorkerRegistryStore(join(dir, 'worker-registry.sqlite'));
  let n = 0;
  const organ = (id: string) => ({ id, async spawn(_i: unknown, _p: unknown, emit: (e: { kind: 'result'; ok: boolean; summary: string }) => void) {
    n += 1; setTimeout(() => emit({ kind: 'result', ok: true, summary: 'PR is ready' }), 1); return { ref: `${id}-${n}`, registryId: `${id}:${n}`, adopt: false };
  }, async collect() { return { tail: 'PR is ready', result: { ok: true, summary: 'PR is ready' } }; }, async stop() { return 'stopped'; } });
  const fleet = createWorkerFleet({ store, policy: loadWorkerFleetPolicy(), drivers: ['subagent', 'hand', 'child-harness', 'ta'].map(organ) as never });
  let clock = Date.parse('2026-12-03T12:00:00.000Z');
  const pc = minimalWorld({ stateRoot: join(dir, 'state'), localOrgan: 'child-harness', cwd: '/src/tree', universe: 'test', envKeep: ['PATH'],
    bodyRoots: { worktreeRoot: '.worktrees/capsule', salvageRoot: '.worktrees/capsule-salvage', source: 'worker-fleet.yaml child-harness' } });
  const world = { ...pc, organs: ['subagent', 'hand', 'child-harness', 'ta'],
    host: { hostname: 'sim-host', totalRamMb: 65_536, freeRamMb: 65_536, cpus: 16, load1: 0 } };
  const deps = {
    template: lint.compiled!, fleet, worldGuide: null, minimalWorld: () => world, memoryPort: () => null, secrets: () => null, skills: () => null,
    env: { PATH: '/usr/bin' }, now: () => new Date(clock), sleep: async (ms: number) => { clock += ms; await new Promise((r) => setTimeout(r, 2)); },
    log: () => undefined, holder: 'w9', judge: async () => ({ ok: true, evidence: 'judged' }),
    workdir: { policy: POLICY, resolve: ({ id, world: w }: { id: string; world: { readonly workdir?: ElanWorldWorkdir } }) => resolveElanWorkdirContract(elanWorkdirFactsFromWorld(w.workdir, facts({ run: id, repo: null })), POLICY) },
  };
  try {
    resetElanWorldCache();
    const noResourceSignal = { ...deps, template: { ...deps.template, task: { ...deps.template.task!, signals: deps.template.task!.signals.filter((kind) => kind !== 'need.resource') } } };
    const free = await startElan({ goal: 'PR 9 refused — bring it back', doneWhen: ['probe:pr-ready'], owner: 'TC' }, noResourceSignal);
    if ('refused' in free) throw new Error(free.refused);
    const r1 = await free.done;
    expect(r1.hints).toEqual([]);
    // the minimal world names no gate → one «unobservable» need.resource signal, the envelope lists it
    expect(r1.workdir?.missing.map((m) => m.fact)).toEqual(['gate']);
    expect(r1.signals.filter((s) => s.body.startsWith('unobservable: world fact workdir.gate')).length).toBe(1);
    resetElanWorldCache();
    const hinted = await startElan({ goal: 'PR 10 refused — bring it back', doneWhen: ['probe:pr-ready'], owner: 'TC', area: { repo: 'r-w9' },
      hints: [{ kind: 'approval', from: 'cli', text: 'ask-land' }] }, deps);
    if ('refused' in hinted) throw new Error(hinted.refused);
    await hinted.note('look at the gate log first');
    const r2 = await hinted.done;
    expect(r2.hints).toEqual([
      { kind: 'approval', from: 'cli', text: 'ask-land' },
      { kind: 'area', from: 'TC', text: 'repo=r-w9' },
      { kind: 'steer', from: 'note', text: 'look at the gate log first' },
    ]);
  } finally { store.close(); }
});
