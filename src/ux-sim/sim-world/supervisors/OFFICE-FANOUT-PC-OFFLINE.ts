import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { withSimClock } from '../../fake-clock.js';
import { runOfficeJob, type OfficeHost, type OfficePC, type OfficeReceipt, type OfficeResult } from '../../../rtcu/office-fanout-job.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OFFICE-FANOUT-PC-OFFLINE', title: 'Silent PCs release capacity and preserve the sole receipt',
  async run(ctx) {
    const policy = parse(readFileSync(new URL('../../../../graphs/policies/office-fanout.yaml', import.meta.url), 'utf8'));
    const facts = parse(readFileSync(new URL('./office-fanout.facts.yaml', import.meta.url), 'utf8')) as { pcs: OfficePC[]; tags: string[]; task: string };
    await withSimClock(0, async clock => {
      const receipts: OfficeReceipt[] = [], calls: string[] = [], signals: AbortSignal[] = [];
      const late: ((r: OfficeResult) => void)[] = [];
      const host: OfficeHost = {
          owner: 'fixture', target: pc => ({ handle: pc.id, stopInputs: async () => true, cancelJobs: async () => true, onReconnect: () => () => {} }),
        ledger: async () => facts.pcs, plan: async () => [{ layer: 'cim', task: 'Read inventory', readOnly: true }],
        stopped: () => false, screenAdmission: async () => 'allow',
        remoteAct: async () => { throw Error('Unexpected screen work'); },
        subCaptain: async (pc, _step, options) => {
          calls.push(pc.id); signals.push(options.signal);
          if (facts.pcs.slice(0, policy.throttleLimit).some(p => p.id === pc.id))
            return new Promise(resolve => late.push(resolve));
          return { status: 'done', reason: 'Inventory read' };
        },
        publish: async receipt => { receipts.push(structuredClone(receipt)); },
      };
      const pending = runOfficeJob({ kind: 'office-fanout', targetTags: facts.tags, task: facts.task }, host);
      // Flush bounded promise chains, not wall-clock performance. Bound is the policy's step budget.
      const flush = async () => { for (let i = 0; i < policy.maxSteps * policy.maxTargets; i++) await Promise.resolve(); };
      await flush();
      assert.equal(calls.length, policy.throttleLimit);
      clock.tick(policy.perPcTimeoutMs);
      await flush();
      assert.equal(receipts.length, 1, 'silent PCs must not hide the summary');
      const r = await pending;
      assert.deepEqual(r.success, facts.pcs.slice(policy.throttleLimit).map(p => p.id));
      assert.deepEqual(r.failures.map(f => f.pc), facts.pcs.slice(0, policy.throttleLimit).map(p => p.id));
      assert.ok(signals.slice(0, policy.throttleLimit).every(s => s.aborted));
      assert.ok(r.failures.every(f => f.reason.includes('did not answer') && f.retrySafe === true));
      const snapshot = JSON.stringify(r);
      late.forEach(resolve => resolve({ status: 'done', reason: 'Late answer' }));
      await flush();
      assert.equal(JSON.stringify(r), snapshot);
      assert.equal(receipts.length, 1);
      ctx.recorder.event('office.offline', { receipt: r, calls });
      assert.equal(clock.pendingTimers(), 0);
      for (const mode of ['screen', 'screen-budget', 'admission', 'signal', 'latch', 'ledger', 'ledger-stop', 'plan', 'plan-stop', 'pre-stopped'] as const) {
        const published: OfficeReceipt[] = [], observed: AbortSignal[] = [];
        const controller = new AbortController();
        const lost = facts.pcs[1]!;
        let stop = false, remoteCalls = 0;
        let answer: (value: OfficeResult) => void = () => {};
        const hang = (signal?: AbortSignal) => {
          if (signal) observed.push(signal);
          return new Promise<OfficeResult>(resolve => { answer = resolve; });
        };
        const f: OfficeHost = {
          ...host,
          ledger: async signal => { if (mode.startsWith('ledger')) await hang(signal); return facts.pcs; },
          plan: async (_task, signal) => {
            if (mode.startsWith('plan')) await hang(signal);
            return [{ layer: 'cim', task: 'Read inventory', readOnly: true }, { layer: 'screen', task: 'Verify screen' }];
          },
          stopped: () => stop,
          subCaptain: async (pc, _step, options) => {
            if (mode === 'screen-budget' && pc.id === lost.id)
              await new Promise(resolve => setTimeout(resolve, policy.perPcTimeoutMs - policy.stopPollMs));
            if ((mode === 'signal' || mode === 'latch') && pc.id !== facts.pcs[0]!.id) return hang(options.signal);
            return { status: 'done', reason: 'Inventory read' };
          },
          screenAdmission: async (pc, signal) => {
            if (mode === 'admission' && pc.id === lost.id) await hang(signal);
            return 'allow';
          },
          remoteAct: async (pc, _step, signal) => {
            remoteCalls++;
            if (mode.startsWith('screen') && pc.id === lost.id) return hang(signal);
            return { status: 'done', reason: 'Screen verified', screenshots: [`capture:${pc.id}`] };
          },
          publish: async receipt => { published.push(structuredClone(receipt)); },
        };
        if (mode === 'pre-stopped') controller.abort();
        const work = runOfficeJob({ kind: 'office-fanout', targetTags: facts.tags, task: facts.task }, f, controller.signal);
        await flush();
        if (mode === 'signal' || mode.endsWith('-stop')) controller.abort();
        if (mode === 'latch') { stop = true; clock.tick(policy.stopPollMs); }
        if (mode === 'screen-budget') {
          clock.tick(policy.perPcTimeoutMs - policy.stopPollMs);
          await flush();
          assert.equal(published.length, 0);
          assert.equal(remoteCalls, facts.pcs.length);
          clock.tick(policy.stopPollMs);
        } else if (!['signal', 'latch', 'pre-stopped'].includes(mode) && !mode.endsWith('-stop')) clock.tick(policy.perPcTimeoutMs);
        await flush();
        assert.equal(published.length, 1, `${mode}: receipt missing`);
        const receipt = await work;
        assert.notEqual(receipt.status, 'done');
        assert.ok(observed.every(signal => signal.aborted));
        if (mode.startsWith('ledger') || mode === 'pre-stopped') {
          assert.ok(receipt.setupFailure?.retrySafe);
          assert.deepEqual(receipt.success, []);
          assert.equal(remoteCalls, 0);
        } else if (mode.startsWith('plan')) {
          assert.equal(receipt.failures.length, facts.pcs.length);
          assert.ok(receipt.failures.every(row => row.retrySafe));
          assert.equal(remoteCalls, 0);
        } else if (mode === 'signal' || mode === 'latch') {
          assert.deepEqual(receipt.success, [facts.pcs[0]!.id]);
          assert.deepEqual(receipt.screenshots, [{ pc: facts.pcs[0]!.id, ref: `capture:${facts.pcs[0]!.id}` }]);
          assert.equal(receipt.failures.length, facts.pcs.length - receipt.success.length);
          assert.ok(receipt.failures.every(row => row.reason.includes('stopped') && row.retrySafe));
        } else {
          assert.deepEqual(receipt.success, facts.pcs.filter(pc => pc.id !== lost.id).map(pc => pc.id));
          assert.equal(receipt.failures.length, 1);
          assert.equal(receipt.failures[0]!.retrySafe, false);
          assert.ok(receipt.failures[0]!.reason.includes('outcome unknown'));
          if (mode === 'admission') assert.equal(remoteCalls, receipt.success.length);
        }
        const before = JSON.stringify(receipt);
        answer({ status: 'done', reason: 'Late screen', screenshots: ['late-capture'] });
        await flush();
        assert.equal(JSON.stringify(receipt), before);
        assert.equal(published.length, 1);
        assert.equal(clock.pendingTimers(), 0);
        ctx.recorder.event(`office.${mode}`, { receipt });
      }

    });
    return { ok: true };
  },
}];
