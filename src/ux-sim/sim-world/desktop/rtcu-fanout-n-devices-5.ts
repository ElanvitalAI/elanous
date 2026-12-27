import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { readWorldFactsForEls } from '../../../els/hosts.js';
import { runOfficeJob, officePolicy, type OfficeHost, type OfficeReceipt } from '../../../rtcu/office-fanout-job.js';
import { withSimClock } from '../../fake-clock.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-FANOUT-N-DEVICES-5', title: 'One sentence reaches five devices',
  async run(ctx) {
    const ledgerPath = resourceLedgerPath(ctx.universeRoot);
    const names = Array.from({ length: 7 }, () => `sim-${randomUUID()}`);
    for (const [i, name] of names.entries()) {
      const written = writeHost({ op: 'add', host: name, health: 'ready', by: 'GUARDIAN', reason: 'Synthetic device',
        addTags: [i < 5 ? 'role:els' : 'role:test', 'os:linux', 'cloud:local'] }, { ledgerPath });
      assert.equal(written.result, 'applied');
    }
    const facts = readWorldFactsForEls({ stateRoot: ctx.universeRoot, ledgerPath });
    assert.ok(facts);
    const devices = facts.hosts.filter(f => names.includes(f.host)).map(f => ({ id: f.host, tags: f.tags ?? [] }));
    assert.equal(devices.length, 7);
    const task = 'Read the inventory';
    await withSimClock(0, async clock => {
      const flush = async () => { for (let i = 0; i < 1000; i++) await Promise.resolve(); };
      for (const mode of ['all', 'silent', 'partial'] as const) {
        const calls: string[] = [], cards: string[] = [], published: OfficeReceipt[] = [];
        const host: OfficeHost = {
          owner: 'fixture', target: pc => ({ handle: pc.id, stopInputs: async () => true, cancelJobs: async () => true, onReconnect: () => () => {} }),
          ledger: async () => devices,
          plan: async sentence => { assert.equal(sentence, task); return [{ layer: 'cim', task: sentence, readOnly: true }]; },
          stopped: () => false,
          screenAdmission: async () => { throw Error('Unexpected screen'); },
          remoteAct: async () => { throw Error('Unexpected screen'); },
          subCaptain: async pc => {
            calls.push(pc.id);
            if (mode === 'silent' && pc.id === names[0]) return new Promise(() => {});
            if (mode === 'partial' && pc.id === names[5]) return { status: 'failed', reason: 'Device unavailable' };
            return { status: 'done', reason: 'Inventory read' };
          },
          publish: async (receipt, card) => { published.push(receipt); cards.push(card.result); },
        };
        const pending = runOfficeJob({ kind: 'office-fanout', targetTags: [mode === 'partial' ? 'role:test' : 'role:els'], task }, host);
        await flush();
        if (mode === 'silent') { clock.tick(officePolicy().perPcTimeoutMs); await flush(); }
        const result = await pending;
        const wanted = mode === 'partial' ? names.slice(5) : names.slice(0, 5);
        assert.deepEqual(new Set(calls), new Set(wanted));
        assert.equal(cards.length, 1);
        assert.equal(published.length, 1);
        assert.equal(result.deviceReceipts?.length, wanted.length);
        assert.deepEqual(new Set(result.deviceReceipts?.map(r => r.device)), new Set(wanted));
        assert.ok(result.deviceReceipts?.every(r => r.run && r.at));
        if (mode === 'all') {
          assert.equal(result.status, 'done');
          assert.equal(result.success.length, 5);
          assert.ok(result.deviceReceipts?.every(r => r.status === 'done'));
          assert.match(cards[0]!, /^5\/5 devices completed\./);
        } else if (mode === 'silent') {
          assert.equal(result.status, 'failed');
          assert.equal(result.success.length, 4);
          assert.equal(result.deviceReceipts?.find(r => r.device === names[0])?.status, 'no-answer');
          assert.ok(cards[0]!.includes(`${names[0]}: no-answer`));
        } else {
          assert.equal(result.status, 'failed');
          assert.equal(result.success.length, 1);
          assert.equal(result.deviceReceipts?.find(r => r.device === names[5])?.status, 'failed');
          assert.ok(cards[0]!.includes(`${names[5]}: failed`));
        }
        ctx.recorder.event('desktop.fanout', { mode, selected: wanted.length, done: result.success.length, cards: cards.length });
      }
      assert.equal(clock.pendingTimers(), 0);
    });
    return { ok: true };
  },
}];
