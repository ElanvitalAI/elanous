import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadHostTagSchema } from '../../../kit/resource-facts/host-tags.js';
import { resourceFacts, resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { loadCapacityPolicy } from '../../../kit/resource-facts/capacity.js';
import { eligibleKnob, KNOB, knobOf } from '../../../kit/resource-facts/cap-knobs.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { hostSlots, loadLandChecksPolicy, memFloorGb, orderByTscMemory } from '../../../land-graph/land-checks-remote.js';
import { capacityRubric, loadCapacityRubricPolicy, type RubricInput } from '../../../res-graphs/capacity-rubric.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-9B37F4E7F7B50D17F3FA-REST-REMAINING',
  title: 'Spot floor uses the host reserve and preserves routing',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'spot-floor-'));
    const ledger = join(root, 'ledger.jsonl');
    const policy = join(root, 'policy.json');
    const now = new Date('2026-12-13T07:25:00Z');
    const host = 'spot-floor-proof';
    try {
      writeFileSync(ledger, '');
      writeFileSync(policy, JSON.stringify({ hosts: {} }));
      const options = { ledgerPath: ledger, now, schema: loadHostTagSchema() };
      assert.equal(writeHost({ op: 'add', host, kind: 'host', addTags: ['role:gate', 'role:test', 'role:hand', 'os:linux'], by: 'GUARDIAN', reason: 'spot floor proof' }, options).result, 'applied');
      const set = (value: number) => writeHost({ op: 'set', host, capacity: { [KNOB.memReserveGb]: value }, by: 'GUARDIAN', reason: 'spot floor proof' }, options).result;
      const fact = () => { resetResourceFactsCache(); const h = resourceFacts({ ledgerPath: ledger, policyFile: policy, now }).hosts.find(h => h.host === host); assert(h); return h; };
      const slots = loadLandChecksPolicy().slots!;
      assert.equal(set(4), 'applied');
      assert.equal(memFloorGb('tsc', hostSlots(slots, fact())), 25);
      const base: RubricInput = { trainLines: '', landLines: '', capacity: loadCapacityPolicy(), tscFloorGb: memFloorGb('tsc', slots), facts: [], spots: [{ host, state: 'ready', roles: ['gate', 'test'], why: 'onboarded linux-ubuntu/8c/15G' }] };
      const rubric = loadCapacityRubricPolicy();
      const ownFloor = () => memFloorGb('tsc', hostSlots(slots, fact()));
      assert.deepEqual(capacityRubric({ ...base, tscFloorFor: ownFloor }, rubric, now).findings.map(f => f.subject), [host]);
      const bigger = { ...base, spots: [{ host, state: 'ready', roles: ['gate', 'test'], why: 'onboarded linux-ubuntu/8c/27G' }] };
      assert.deepEqual(capacityRubric(bigger, rubric, now).findings.map(f => f.subject), [host]);
      const own = capacityRubric({ ...bigger, tscFloorFor: ownFloor }, rubric, now);
      assert.deepEqual(own.findings, []);
      assert.equal(own.readings.find(r => r.rule === 'spot_tsc_floor')?.state, 'ok');
      const probe = async () => ({ status: 0, stdout: '41943040 33554432 0 0' });
      assert.equal(set(6), 'applied');
      assert.equal(memFloorGb('tsc', hostSlots(slots, fact())), 27);
      assert.deepEqual((await orderByTscMemory([host], probe, slots, () => 'hand-spot', fact)).ordered, [host]);
      assert.equal(set(16), 'applied');
      assert.deepEqual((await orderByTscMemory([host], probe, slots, () => 'gate-spot', fact)).short.map(s => s.host), [host]);

      // Shipped entry point (graphs/triggers/recipes.yaml -> bun src/res-graphs/capacity-rubric.ts):
      // liveDeps() itself wires tscFloorFor from resourceFacts() + loadLandChecksPolicy().slots without pre-supplying tscFloorFor.
      const rubricScript = resolve(import.meta.dir, '../../../res-graphs/capacity-rubric.ts');
      const runLiveRubric = (caseName: string, liveHost: string, ramGb: number, reserveGb: number | null) => {
        const caseRoot = join(root, caseName);
        const stateDir = join(caseRoot, 'state');
        const seatDir = join(caseRoot, 'seat');
        const liveLedger = join(stateDir, 'resource-ledger', 'events.jsonl');
        const livePolicy = join(stateDir, 'resource-facts', 'policy.json');
        const fleetFile = join(seatDir, 'RES', 'graph-state', 'spot-workers', 'fleet.json');
        mkdirSync(join(stateDir, 'resource-ledger'), { recursive: true });
        mkdirSync(join(stateDir, 'resource-facts'), { recursive: true });
        mkdirSync(join(seatDir, 'RES', 'graph-state', 'spot-workers'), { recursive: true });
        writeFileSync(liveLedger, '');
        writeFileSync(livePolicy, JSON.stringify({ hosts: {} }));
        const liveOpts = { ledgerPath: liveLedger, now, schema: loadHostTagSchema() };
        assert.equal(writeHost({ op: 'add', host: liveHost, kind: 'host', addTags: ['role:gate', 'role:test', 'os:linux'], by: 'GUARDIAN', reason: 'live spot floor proof' }, liveOpts).result, 'applied');
        if (reserveGb !== null) {
          assert.equal(writeHost({ op: 'set', host: liveHost, capacity: { [KNOB.memReserveGb]: reserveGb }, by: 'GUARDIAN', reason: 'live spot floor proof' }, liveOpts).result, 'applied');
        }
        writeFileSync(fleetFile, JSON.stringify({
          workers: [{ host: liveHost, state: 'ready', roles: ['gate', 'test'], why: `onboarded linux-ubuntu/8c/${ramGb}G` }],
        }));
        const childEnv: NodeJS.ProcessEnv = { ...process.env, HOME: caseRoot, ELANOUS_STATE_DIR: stateDir, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_SEAT_STATE: seatDir, RESOURCE_FACTS_LEDGER: liveLedger, RESOURCE_FACTS_POLICY: livePolicy };
        delete childEnv.ELANOUS_CONFIG_DIR;
        const stdout = execFileSync(process.execPath, [rubricScript], { env: childEnv, encoding: 'utf8', timeout: 30_000 }).trim();
        const out = JSON.parse(stdout) as { outcome: string; findings: number; readings: { rule: string; state: string; why: string }[]; knobWrites: { host: string; rule: string; knobs: Record<string, number>; result: string }[] };
        const prescribedPath = join(stateDir, rubric.prescribe.ledger);
        const prescribed = existsSync(prescribedPath) ? readFileSync(prescribedPath, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as { host: string; sign: string; why: string }) : [];
        resetResourceFactsCache();
        const afterHost = resourceFacts({ ledgerPath: liveLedger, policyFile: livePolicy, now: new Date() }).hosts.find(h => h.host === liveHost);
        return { out, prescribed, afterHost };
      };

      const liveDefault = runLiveRubric('live-default-27g', 'spot-floor-live-default', 27, null);
      assert.equal(liveDefault.out.outcome, 'ok', `expected live rubric outcome=ok, observed=${liveDefault.out.outcome}`);
      const defaultFloorRow = liveDefault.out.readings.find(r => r.rule === 'spot_tsc_floor');
      assert.equal(defaultFloorRow?.state, 'fail', `expected spot_tsc_floor=fail without host reserve (27G < 29G gate-spot floor), observed=${defaultFloorRow?.state} (${defaultFloorRow?.why})`);
      assert.equal(liveDefault.out.findings, 1, `expected 1 finding without host reserve, observed=${liveDefault.out.findings}`);
      assert.deepEqual(liveDefault.out.knobWrites.map(k => ({ host: k.host, knobs: k.knobs, result: k.result })), [{ host: 'spot-floor-live-default', knobs: { 'eligible.tsc': 0 }, result: 'applied' }]);

      const liveOwn = runLiveRubric('live-own-27g', 'spot-floor-live-own', 27, 4);
      assert.equal(liveOwn.out.outcome, 'ok', `expected live rubric outcome=ok, observed=${liveOwn.out.outcome}`);
      const ownFloorRow = liveOwn.out.readings.find(r => r.rule === 'spot_tsc_floor');
      assert.equal(ownFloorRow?.state, 'ok', `expected spot_tsc_floor=ok for 27G spot with mem_reserve_gb=4 (host floor 25G via liveDeps tscFloorFor), observed=${ownFloorRow?.state} (${ownFloorRow?.why})`);
      assert.equal(liveOwn.out.findings, 0, `expected 0 findings for 27G spot with mem_reserve_gb=4, observed=${liveOwn.out.findings}`);
      assert.deepEqual(liveOwn.out.knobWrites, [], `expected no eligible.tsc=0 knobWrite when spot clears host floor, observed=${JSON.stringify(liveOwn.out.knobWrites)}`);
      const eligibleTsc = knobOf(liveOwn.afterHost, eligibleKnob('tsc'));
      assert.equal(eligibleTsc, null, `expected live host to remain eligible for tsc, observed eligible.tsc=${String(eligibleTsc)}`);

      const liveSmall = runLiveRubric('live-small-15g', 'spot-floor-live-15g', 15, 4);
      assert.equal(liveSmall.out.outcome, 'ok', `expected live rubric outcome=ok, observed=${liveSmall.out.outcome}`);
      const smallFloorRow = liveSmall.out.readings.find(r => r.rule === 'spot_tsc_floor');
      assert.equal(smallFloorRow?.state, 'fail', `expected spot_tsc_floor=fail for 15G spot under 25G host floor, observed=${smallFloorRow?.state} (${smallFloorRow?.why})`);
      assert(liveSmall.prescribed.some(p => p.host === 'spot-floor-live-15g' && p.why.includes('tsc floor 25 GB')), `expected prescription naming host floor 25 GB, observed=${JSON.stringify(liveSmall.prescribed)}`);

      ctx.recorder.event('spot-floor', { small: 'finding', bigger: 'ok', priorRouting: 'preserved' });
      return { ok: true };
    } finally {
      resetResourceFactsCache();
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
