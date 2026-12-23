// ENROLLMENT-TRIED-AGAIN · test universe: the real trigger, recovery, onboarding, registry and readiness sweep over a synthetic cloud.
// S: 12-23 04:11 a replacement server was launched and joined. One wait for the ledger lock timed out, its enrollment was marked failed,
//    and it stayed «onboarding», paid and unused. The next pass would have checked it once more and then deleted it.
// Q: is it checked again until it serves, without buying a second one, deleting it, or asking a person more than once?
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import { machineTrigger } from '../../../res-graphs/machine-trigger.js';
import { editFactsPolicy, emptyFleet, saveFleet } from '../../../res-graphs/spot-workers.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const MIN = 60_000; // not-policy: a minute in ms
const AGO = 226; // not-policy: minutes since the failure
const HOST = 'synthetic-worker';

function world(root: string, market: 'on-demand' | 'spot') {
  mkdirSync(join(root, 'machine-lifecycle'), { recursive: true }); mkdirSync(join(root, 'host-readiness'), { recursive: true });
  const ledgerPath = resourceLedgerPath(root), policyFile = join(root, 'facts.json');
  const w = spotWorld(root, { now: new Date(), worldLedgerPath: ledgerPath, placedBatches: () => ({}) }), d = w.deps();
  d.onboardSafety = { sourceTree: d.onboardSafety!.sourceTree };
  d.facts.register = (name, row) => editFactsPolicy(policyFile, rows => { rows[name] = row; });
  const asked = new Map<string, string>(); d.askOp = (key, detail) => { asked.set(key, detail); };
  let busy = false; d.deskJobs = () => busy ? [{ id: 'j', status: 'running', host: HOST } as never] : [];
  // It failed hours ago, so the check that works is about now: a readiness result from the future does not count.
  const start = Date.now() - AGO * MIN, epoch = Math.floor(start / 1000);
  let answers = false;
  d.readiness = { policyFile, tipEpoch: epoch, ssh: async () => ({ status: answers ? 0 : 255, startMs: d.now.getTime(), endMs: d.now.getTime(), stderr: '', stdout: !answers ? '' : [
    'os=Linux', 'arch=aarch64', 'bun=1.3.4', 'node=v26.0.0', 'git=git version 2.43.0', 'tailnet=ok', 'repo=/work', 'modules=/work', 'native=ok',
    'disk_free_kb=209715200', 'mem_total_kb=33554432', 'root_free_kb=209715200', 'data_disk=ok', 'tailnet_name=ok', 'tailnet_addrs=192.0.2.1', 'remote_peer=ok', 'gate_mirror=ok',
    'pty_spawn=ok', 'gate_runtime=ok', 'work_tree=true', 'git_name=sim', 'git_email=sim@example.invalid', 'epoch=' + Math.floor(d.now.getTime() / 1000), 'head_epoch=' + epoch].join('\n') }) };
  const offer = [...d.policy.replaceOffers, ...d.policy.offers].find(o => o.market === market)!, at = new Date(start).toISOString();
  saveFleet(d, { ...emptyFleet(), workers: [{ ...offer, offerId: offer.id, host: HOST, instanceId: 'synthetic-id', publicIp: null, tailnetIp: '192.0.2.1',
    hourlyUsd: offer.maxHourlyUsd, state: 'failed', why: 'onboard sanitize: ledger lock timed out', launchedAt: at, stateAt: at, roles: ['gate'], fixed: market !== 'spot' }] });
  writeFileSync(join(root, 'machine-lifecycle/ledger.jsonl'), JSON.stringify({ at, step: 'autopsy', fault: 'verify', old: 'original', fresh: HOST }) + '\n');
  writeFileSync(join(root, 'host-readiness/last.json'), JSON.stringify({ results: [] }));
  const hosts = () => resourceFacts({ ledgerPath, policyFile, fresh: true }).hosts;
  return { w, asked, hosts, recover: () => { answers = true; }, work: (on: boolean) => { busy = on; },
    /** A trigger pass every five minutes over a stretch of time · returns the minutes at which the machine was checked. */
    async run(from: number, to: number) {
      const checked: number[] = [];
      for (let m = from; m <= to; m += 5) {
        d.now = new Date(start + m * MIN);
        const r = await machineTrigger({ input: { stage: 'live', vars: { stateRoot: root } } }, false, d, hosts);
        if (r.plan.some(p => p.host === HOST)) checked.push(m);
      }
      return checked;
    },
    async reopen(host: string) {
      const add = writeHost({ host, op: 'add', kind: 'vm', health: 'degraded', by: 'loop:guardian', reason: 'readiness-gap disk',
        addTags: ['role:gate', 'billing:ondemand'] }, { ledgerPath });
      assert.equal(add.result, 'applied');
      editFactsPolicy(policyFile, rows => { rows[host] = { paid: true, paidApproved: true, roles: ['gate'] }; });
      const health = () => hosts().find(h => h.host === host)?.registryHealth, before = health();
      d.now = new Date(Date.now() + 1);
      writeFileSync(join(root, 'host-readiness/last.json'), JSON.stringify({ results: [{ host, outcome: 'ready', measuredAt: d.now.toISOString() }] }));
      const probe = d.readiness!.ssh; d.readiness!.ssh = async (h, ...rest) => { if (h === host) answers = true; try { return await probe!(h, ...rest); } finally { answers = false; } };
      await machineTrigger({ input: { stage: 'live', vars: { stateRoot: root } } }, false, d, hosts);
      return { before, after: health(), other: w.fleet().workers[0]!.state, deleted: w.calls.filter(c => c.startsWith('terminate:')).length };
    },
    count: (call: string) => w.calls.filter(c => c === call || c.startsWith(call + ':')).length };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ENROLLMENT-TRIED-AGAIN-PROOF', title: 'A bought machine is checked again until it serves, and is never deleted by the machine itself',
  async run(ctx) {
    const worlds: ReturnType<typeof world>[] = [];
    try {
      const w = world(join(ctx.universeRoot, 'fixed'), 'on-demand'); worlds.push(w);
      // C1 checked at once, then after 15, 30, 60 minutes; one message to a person; not deleted, no second machine
      const checked = await w.run(0, 120);
      const told = [...w.asked.keys()];
      ctx.recorder.event('enroll.checked', { checked, told: told.length, deleted: w.count('terminate'), bought: w.count('launch') });
      assert.deepEqual(checked, [0, 15, 45, 105]);
      assert.deepEqual([told.length, w.count('terminate'), w.count('launch')], [1, 0, 0]);
      assert.match(w.asked.get(told[0]!)!, /Deleting it is a person's decision/);
      // C2 the cause is gone: the next check puts it to work and the record closes
      w.recover();
      const later = await w.run(125, 250);
      const state = w.w.fleet().workers[0]!.state, health = w.hosts().find(h => h.host === HOST)?.registryHealth;
      ctx.recorder.event('enroll.serves', { later, state, health, why: w.w.fleet().workers[0]!.why ?? '' });
      assert.deepEqual([later.length, state, health, w.count('terminate')], [1, 'ready', 'ready', 0]);

      // C3 (12-23 05:48, a server closed for a full disk): it passes its check again and takes work again, while the other one is still not ready
      const o = world(join(ctx.universeRoot, 'reopen'), 'on-demand'); worlds.push(o);
      const opened = await o.reopen('fixed-worker');
      ctx.recorder.event('enroll.reopened', opened);
      assert.deepEqual(opened, { before: 'degraded', after: 'ready', other: 'failed', deleted: 0 });

      // E1 the wait stops growing: a machine that never answers is still checked, two hours apart at most
      const n = world(join(ctx.universeRoot, 'silent'), 'on-demand'); worlds.push(n);
      const all = await n.run(0, 600), gaps = all.slice(1).map((m, i) => m - all[i]!);
      ctx.recorder.event('enroll.silent', { all });
      assert.deepEqual([Math.max(...gaps), n.count('terminate')], [120, 0]);

      // E2 a check someone sent there by hand is running: its folders are not reset; the machine is checked when the work is over
      const b = world(join(ctx.universeRoot, 'busy'), 'on-demand'); worlds.push(b);
      b.work(true); const during = await b.run(0, 30); b.work(false); const after = await b.run(35, 40);
      ctx.recorder.event('enroll.busy', { during, after });
      assert.deepEqual([during, after], [[], [35]]);

      // E3 a spot is disposable: one that failed is still cleaned up, not kept
      const s = world(join(ctx.universeRoot, 'spot'), 'spot'); worlds.push(s);
      await s.run(0, 20);
      ctx.recorder.event('enroll.spot', { deleted: s.count('terminate') });
      assert.ok(s.count('terminate') >= 1);
      return { ok: true };
    } catch (e) { return simWorldFailure(e instanceof Error ? e.stack ?? e.message : String(e)); }
    finally { for (const w of worlds.reverse()) w.w.restoreEnv(); }
  },
}];
