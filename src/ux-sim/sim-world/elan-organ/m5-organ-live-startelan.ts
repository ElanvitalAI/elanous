// M5-ORGAN-LIVE-STARTELAN: real institution driver → start adapter → ELAN life → durable ledger.
// Only the assignment device, world, worker transport and clock are synthetic.
import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { driveLiveOrgan } from '../../../kit/elan-organ/live.js';
import { templateElanStart } from '../../../kit/elan-organ/live-wiring.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { emptyBoard, organTick } from '../../../kit/elan-organ/tick.js';
import { organsStateRoot, readOrganMemory, runOrganTick } from '../../../kit/elan-organ/store.js';
import { triggerOrganWork } from '../../../kit/elan-organ/trigger-work.js';
import { missingOrgansPath } from '../../../kit/elan-resident/contract.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { resetElanWorldCache, startElan, type ElanDeps } from '../../../loop-agent/v5/elan-life.js';
import { createElanLedger } from '../../../loop-agent/v5/elan-ledger.js';
import { minimalWorld } from '../../../loop-agent/v5/world.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createWorkerFleet, loadWorkerFleetPolicy, type FleetDriver } from '../../../worker/fleet.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'M5-ORGAN-LIVE-STARTELAN',
  title: 'A live institution starts one ELAN and records its completed ledger row',
  async run(ctx) {
    resetElanWorldCache();
    const root = ctx.universeRoot;
    const row = loadOrgans(undefined, undefined, []).find(o => o.name === 'land-stage');
    assert.ok(row?.spec, 'The shipped live institution must load');
    assert.equal(row.spec.level, 'live');
    const spec = row.spec;
    const compiled = lintAgentDir(join(repo, 'graphs/loop-agents/_templates/land-repair-task'), { triggersDir: join(repo, 'graphs/triggers') });
    assert.equal(compiled.ok, true);
    assert.ok(compiled.compiled);
    let clock = Date.parse('2026-12-22T00:00:00Z');
    const now = () => new Date(clock);
    const workspace = join(root, 'workspace');
    mkdirSync(workspace, { recursive: true });
    const base = minimalWorld({ stateRoot: join(root, 'state'), localOrgan: 'subagent', cwd: workspace, universe: 'sim', envKeep: ['PATH'] });
    const world = { ...base, name: 'federation', minimal: false, organs: ['subagent', 'hand', 'child-harness', 'ta'],
      locations: { repo: workspace, train: workspace, gate: workspace }, secrets: [], skillsAvailable: [],
      host: { hostname: 'sim-institution', totalRamMb: 65536, freeRamMb: 65536, cpus: 16, load1: 0 } };
    const store = new WorkerRegistryStore(join(root, 'registry.sqlite'), now);
    const ledger = () => createElanLedger(world.ledgerRoot, now);
    const calls: string[] = [];
    const driver = (id: string): FleetDriver => ({
      id,
      async spawn(_input, _policy, emit) {
        calls.push(id);
        setTimeout(() => emit({ kind: 'result', ok: id === 'child-harness', summary: id === 'child-harness' ? 'pregate green · ready' : 'pregate red' }), 0);
        return { ref: `${id}-${calls.length}`, registryId: `organ:${id}-${calls.length}`, adopt: false };
      },
      async collect() { return {}; },
      async stop(ref) { return `stopped ${ref}`; },
    });
    try {
      const deps: ElanDeps = {
        template: compiled.compiled,
        fleet: createWorkerFleet({ store, policy: loadWorkerFleetPolicy(), drivers: world.organs.map(driver) }),
        worldGuide: async () => world, minimalWorld: () => base, memoryPort: () => null, secrets: () => null, skills: () => null,
        env: { PATH: '/bin' }, now, sleep: async ms => { clock += ms; await new Promise(r => setTimeout(r, 1)); },
        log: (event, data) => ctx.recorder.event(event, data), holder: 'sim-institution', ledger,
      };
      let starts = 0;
      const start = templateElanStart(async (template, request) => {
        assert.equal(template, 'land-repair-task');
        starts++;
        // Bind the fake world's installed task template at the template-open device seam.
        // startElan itself, its judge, worker fleet, graph and ledger are all production code.
        const handle = await startElan(request, deps);
        return 'refused' in handle ? handle : { handle, close() {} };
      }, 'organ:land-stage', workspace, (event, data) => ctx.recorder.event(event, data));
      // The fixture institution uses the real installed repair task as its single member.
      const liveSpec = { ...spec, members: spec.members.map(m => m.kind === 'task' ? { ...m, template: 'land-repair-task' } : m) };
      const result = await driveLiveOrgan({ spec: liveSpec, units: [{ id: 'part-a', goal: 'Repair the refused PR', doneWhen: ['probe:pr-ready'] }],
        maxTicks: 40, tickEveryMs: 1 }, {
        start,
        door: { async open(_need, _brain, open) { const handle = await open(); return 'refused' in handle ? handle : { body: `elan:${handle.elan}`, handle }; }, release() {} },
        brainOf: () => ({ declared: null, grade: null, route: 'sim-brain', family: 'sim', channel: 'native', model: 'sim:model', skipped: [] }),
        tick: (facts, time, ports) => runOrganTick(liveSpec, join(root, 'institution'), facts, time, ports),
        now, sleep: async () => { await new Promise(r => setTimeout(r, 1)); },
        emit: line => ctx.recorder.event('institution.event', { ...line }),
      });
      assert.equal(starts, 1);
      assert.deepEqual(result.elans.map(e => e.end), ['done']);
      assert.equal(result.delivered, true);
      const rows = ledger().list(); // Reopen the real on-disk ledger, not the handle's cached result.
      assert.equal(rows.length, 1);
      assert.equal(rows[0]?.template, 'land-repair-task');
      assert.equal(rows[0]?.owner, 'organ:land-stage');
      assert.equal(rows[0]?.verdict, 'done');
      assert.equal(rows[0]?.reason, 'done-when passed');
      assert.ok(rows[0]?.endedAt);
      assert.equal(rows[0]?.id, result.elans[0]?.elan);
      assert.equal(rows[0]?.parent, `organ:land-stage:${result.elans[0]?.lease}`);
      assert.ok(calls.includes('child-harness'));
      ctx.recorder.event('institution.ledger', { starts, rows });

      // Row E1: a failed live ELAN start request starts 0 ELANs and persists 0 ledger rows.
      const failRoot = join(root, 'failed-start');
      mkdirSync(join(failRoot, 'workspace'), { recursive: true });
      const failLedger = () => createElanLedger(join(failRoot, 'ledger'), now);
      const failDeps: ElanDeps = {
        ...deps,
        ledger: failLedger,
      };
      let failAttempts = 0;
      let failStarts = 0;
      const refusals: string[] = [];
      const failStart = templateElanStart(async (template, request) => {
        assert.equal(template, 'land-repair-task');
        failAttempts++;
        const handle = await startElan(request, failDeps);
        if ('refused' in handle) refusals.push(handle.refused);
        else failStarts++;
        return 'refused' in handle ? handle : { handle, close() {} };
      }, 'organ:land-stage', join(failRoot, 'workspace'), (event, data) => ctx.recorder.event(event, data));
      const failResult = await driveLiveOrgan({ spec: liveSpec, units: [{ id: 'part-fail', goal: 'Repair without done-when' }],
        maxTicks: 3, tickEveryMs: 1 }, {
        start: failStart,
        door: { async open(_need, _brain, open) { const handle = await open(); return 'refused' in handle ? handle : { body: `elan:${handle.elan}`, handle }; }, release() {} },
        brainOf: () => ({ declared: null, grade: null, route: 'sim-brain', family: 'sim', channel: 'native', model: 'sim:model', skipped: [] }),
        tick: (facts, time, ports) => runOrganTick(liveSpec, join(failRoot, 'institution'), facts, time, ports),
        now, sleep: async () => { await new Promise(r => setTimeout(r, 1)); },
        emit: line => ctx.recorder.event('institution.event', { ...line }),
      });
      assert.ok(failAttempts >= 1, 'failed start request must reach startElan');
      // Check effects independently of the refusal text: a refusal can still leak a start or a claim.
      const leakedRows = failLedger().list().length;
      assert.equal(failStarts, 0, `E1 failed request started ELANs: expected 0, observed ${failStarts}`);
      assert.equal(failResult.elans.length, 0, `E1 failed request recorded ELANs: expected 0, observed ${failResult.elans.length}`);
      assert.equal(leakedRows, 0, `E1 failed request left ledger rows: expected 0, observed ${leakedRows}`);
      assert.ok(refusals.every(reason => reason.includes('done_when is required')) && refusals.length > 0,
        'startElan must refuse the request because it lacks done-when');
      assert.equal(failStarts, 0, 'failed live ELAN start request must leave starts === 0');
      assert.equal(failResult.elans.length, 0, 'failed live ELAN start request must record 0 elans');
      assert.equal(failLedger().list().length, 0, 'failed live ELAN start request must leave ledger rows.length === 0');

      // A valid completion condition does not turn a capacity refusal into a start or a ledger claim.
      const capacityRoot = join(root, 'capacity-refusal');
      const capacityLedger = () => createElanLedger(join(capacityRoot, 'ledger'), now);
      resetElanWorldCache();
      let capacityAttempts = 0;
      let capacityStarted = 0;
      let capacityRefused = 0;
      const capacityReasons: string[] = [];
      const capacityStart = templateElanStart(async (_template, request) => {
        capacityAttempts++;
        const handle = await startElan(request, {
          ...deps, ledger: capacityLedger,
          worldGuide: async () => ({ ...world, name: 'capacity-refusal', host: { ...world.host, freeRamMb: 0 } }),
        });
        if ('refused' in handle) { capacityRefused++; capacityReasons.push(handle.refused); }
        else capacityStarted++;
        return 'refused' in handle ? handle : { handle, close() {} };
      }, 'organ:land-stage', workspace, (event, data) => ctx.recorder.event(event, data));
      const capacityResult = await driveLiveOrgan({ spec: liveSpec, units: [{ id: 'part-a', goal: 'Repair the refused PR', doneWhen: ['probe:pr-ready'] }],
        maxTicks: 3, tickEveryMs: 1 }, {
        start: capacityStart,
        door: { async open(_need, _brain, open) { const handle = await open(); return 'refused' in handle ? handle : { body: `elan:${handle.elan}`, handle }; }, release() {} },
        brainOf: () => ({ declared: null, grade: null, route: 'sim-brain', family: 'sim', channel: 'native', model: 'sim:model', skipped: [] }),
        tick: (facts, time, ports) => runOrganTick(liveSpec, join(capacityRoot, 'institution'), facts, time, ports),
        now, sleep: async () => { await new Promise(r => setTimeout(r, 1)); },
        emit: line => ctx.recorder.event('institution.event', { ...line }),
      });
      const capacityRows = capacityLedger().list().length;
      assert.equal(capacityRows, 0, `E1 refused request left ledger rows: expected 0, observed ${capacityRows}`);
      assert.ok(capacityAttempts > 0 && capacityAttempts === capacityRefused, `E1 expected at least one refused start and no accepted attempts, observed ${capacityRefused} refusals in ${capacityAttempts} attempts`);
      assert.ok(capacityReasons.every(reason => reason.includes('no organ capacity')), `E1 refusal reason: expected no organ capacity, observed ${JSON.stringify(capacityReasons)}`);
      assert.equal(capacityStarted, 0, `E1 capacity refusal started ELANs: expected 0, observed ${capacityStarted}`);
      assert.equal(capacityResult.elans.length, 0, `E1 capacity refusal reported ELANs: expected 0, observed ${capacityResult.elans.length}`);
      resetElanWorldCache();

      // The synthetic trigger uses the real graph dispatcher, with only its shell device faked.
      const graphRoot = join(root, 'graph');
      const graphSpec = { ...spec, verbs: spec.verbs.slice(0, 1) };
      const facts = { pending: [{ id: 'observation', since: now().toISOString() }], members: { convener: 'up', doctor: 'up' }, hands: null } as const;
      let graphCalls = 0;
      const graph = await triggerOrganWork(graphSpec, graphRoot, facts, now(), { now, runBash: async command => {
        assert.ok(command.includes('verbs/watch.ts'));
        assert.equal(existsSync(join(organsStateRoot(graphRoot), 'hand-board.lock')), false);
        graphCalls++;
        return { exitCode: 0, stdout: JSON.stringify({ outcome: 'done', result: { met: true }, evidence: { method: 'sim' } }), stderr: '' };
      } });
      assert.equal(graphCalls, 1);
      assert.deepEqual(graph.moves.filter(m => m.kind === 'run').map(m => m.shadow), [false]);
      assert.deepEqual(readOrganMemory(graphRoot, 'land-stage').map(n => n.unitsDone), [['observation']]);
      assert.deepEqual(graph.note?.verbsRun, { collect: 1 });
      const illegal = { work: () => { throw new Error('Tick executed work'); } };
      await assert.rejects(organTick(graphSpec, null, facts, emptyBoard(), now(), { ...illegal, undelivered: '' }), /outside the tick/);
      const declarationDir = join(root, 'shadow', 'graphs/loop-agents/_organs/land-stage');
      mkdirSync(declarationDir, { recursive: true });
      writeFileSync(join(declarationDir, 'organ.yaml'), readFileSync(join(row.dir, 'organ.yaml'), 'utf8').replace('level: live', 'level: shadow'));
      assert.ok(loadOrgans(join(root, 'shadow'), undefined, [])[0]?.errors.join().includes('level: shadow'));
      const broken = { ...graphSpec, verbs: [{ ...graphSpec.verbs[0]!, call: null }] };
      const first = await triggerOrganWork(broken, graphRoot, facts, now());
      assert.deepEqual(first.note?.unitsDone, []);
      assert.equal(first.missing.some(m => m.kpi === 'organ_output'), false);
      const second = await triggerOrganWork(broken, graphRoot, facts, now());
      assert.equal(second.missing.find(m => m.kpi === 'organ_output')?.organ, 'run-doctor');
      assert.ok(readFileSync(missingOrgansPath(graphRoot), 'utf8').includes('No output in generations 2 and 3'));
      ctx.recorder.event('institution.graph', { graphCalls, unitsDone: graph.note?.unitsDone, supervisor: 'run-doctor' });
      return { ok: true };
    } finally { store.close(); resetElanWorldCache(); }
  },
}];
