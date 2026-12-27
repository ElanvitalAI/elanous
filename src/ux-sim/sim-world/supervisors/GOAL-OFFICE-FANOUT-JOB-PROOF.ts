import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { runOfficeJob, officePolicy, type OfficeHost, type OfficePC, type OfficeStep, type OfficeReceipt } from '../../../rtcu/office-fanout-job.js';
import type { SimWorldScenario } from '../types.js';

function fixture() {
  const facts = parse(readFileSync(new URL('./office-fanout.facts.yaml', import.meta.url), 'utf8')) as {
    pcs: OfficePC[]; tags: string[]; task: string; plan: OfficeStep[];
  };
  const calls: string[] = [], cards: string[] = [], receipts: OfficeReceipt[] = [];
  let active = 0, peak = 0, stop = false;
  const host: OfficeHost = {
          owner: 'fixture', target: pc => ({ handle: pc.id, stopInputs: async () => true, cancelJobs: async () => true, onReconnect: () => () => {} }),
    ledger: async () => facts.pcs,
    plan: async () => facts.plan,
    stopped: () => stop,
    subCaptain: async (pc, step, options) => {
      assert.equal(options.throttleLimit, officePolicy().throttleLimit);
      calls.push(`${pc.id}:${step.layer}`);
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      active--;
      return { status: 'done', reason: 'Verified' };
    },
    screenAdmission: async () => 'allow',
    remoteAct: async (pc) => {
      assert.deepEqual(calls.filter(c => c.startsWith(`${pc.id}:`)), [`${pc.id}:ps`, `${pc.id}:cim`]);
      calls.push(`${pc.id}:screen`);
      return { status: 'done', reason: 'Screen verified', screenshots: [`capture:${pc.id}`] };
    },
    publish: async (receipt, card) => { receipts.push(receipt); cards.push(card.result); },
  };
  const job = { kind: 'office-fanout' as const, targetTags: facts.tags, task: facts.task };
  return { facts, calls, cards, receipts, host, job, peak: () => peak, stop: () => { stop = true; } };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-OFFICE-FANOUT-JOB-PROOF', title: 'Four PCs install and verify; one failure appears in one summary',
    async run(ctx) {
      const f = fixture();
      const failed = f.facts.pcs[3]!.id;
      const act = f.host.remoteAct;
      f.host.remoteAct = async (pc, step, signal) => pc.id === failed
        ? { status: 'failed', reason: 'Application did not open', screenshots: [`capture:${pc.id}`] }
        : act(pc, step, signal);
      const r = await runOfficeJob(f.job, f.host);
      assert.deepEqual(r.success, f.facts.pcs.slice(0, 3).map(p => p.id));
      assert.deepEqual(r.failures, [{ pc: failed, status: 'failed', reason: 'Application did not open', retrySafe: false }]);
      assert.equal(r.status, 'failed');
      assert.equal(r.screenshots.length, 4);
      assert.equal(f.peak(), Math.min(officePolicy().throttleLimit, f.facts.pcs.length));
      assert.equal(f.receipts.length, 1);
      assert.equal(f.cards.length, 1);
      assert.ok(f.cards[0]!.includes(`${failed}: Application did not open`));
      ctx.recorder.event('office.summary', { receipt: r, cards: f.cards });
      return { ok: true };
    },
  },
  {
    id: 'OFFICE-FANOUT-HOST-LOSS', title: 'L2: disconnected PC stops before screen work; peers still finish',
    async run(ctx) {
      const f = fixture(), lost = f.facts.pcs[0]!.id, api = f.host.subCaptain;
      f.host.subCaptain = async (pc, step, options) => {
        if (pc.id === lost) throw Error('Host disconnected');
        return api(pc, step, options);
      };
      const r = await runOfficeJob(f.job, f.host);
      assert.equal(r.success.length, 3);
      assert.deepEqual(r.failures, [{ pc: lost, status: 'failed', reason: 'Host disconnected', retrySafe: false }]);
      assert.ok(!f.calls.some(c => c.startsWith(`${lost}:`)));
      assert.equal(r.screenshots.length, 3);
      assert.equal(f.receipts.length, 1);
      ctx.recorder.event('office.host-loss', { receipt: r });
      return { ok: true };
    },
  },
  {
    id: 'OFFICE-FANOUT-STOP-AND-UAC', title: 'L2: UAC and stop during screen admission never execute remote act',
    async run(ctx) {
      for (const mode of ['uac', 'stop'] as const) {
        const f = fixture();
        f.host.screenAdmission = async () => {
          if (mode === 'stop') { f.stop(); return 'allow'; }
          return 'needs-human';
        };
        const r = await runOfficeJob(f.job, f.host);
        assert.equal(r.status, 'needs-human');
        assert.equal(r.success.length, 0);
        assert.equal(r.failures.length, 4);
        assert.equal(r.screenshots.length, 0);
        assert.ok(f.calls.every(c => !c.endsWith(':screen')));
        assert.equal(f.receipts.length, 1);
        ctx.recorder.event(`office.${mode}`, { receipt: r });
      }
      return { ok: true };
    },
  },
  {
    id: 'OFFICE-FANOUT-INVALID-INPUT', title: 'L2: empty or unknown targets and reversed plans fail before effects',
    async run(ctx) {
      for (const mode of ['empty', 'unknown', 'reversed'] as const) {
        const f = fixture();
        if (mode === 'empty') f.job.targetTags = [];
        if (mode === 'unknown') f.job.targetTags = ['missing-fixture-tag'];
        if (mode === 'reversed') f.facts.plan.reverse();
        await assert.rejects(runOfficeJob(f.job, f.host));
        assert.deepEqual(f.calls, []);
        assert.deepEqual(f.receipts, []);
      }
      // A plan containing only API work never requests screen admission or remote act.
      const f = fixture();
      f.facts.plan.pop();
      f.host.screenAdmission = async () => { throw Error('Unplanned screen admission'); };
      const r = await runOfficeJob(f.job, f.host);
      assert.equal(r.status, 'done');
      assert.equal(r.success.length, 4);
      assert.deepEqual(r.screenshots, []);
      ctx.recorder.event('office.input-admission', { receipt: r });
      return { ok: true };
    },
  },
];
