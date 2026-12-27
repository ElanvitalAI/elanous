import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { loadJudgeStandards } from '../../../kit/judge-standards/index.js';
import { countRefusal, registerUpstream, signOrders, type RefusalState } from '../../../kit/judge-standards/sign-orders.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { listChecklist } from '../../../release-loop/checklist.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as existing } from './judge-sign-order-reason-code.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GREEN-JUDGE-SIGN-ORDER-REASON-CODE', title: 'Judge sign orders and refusal codes',
  async run(ctx) {
    const failures: string[] = [], whole: string[] = [];
    const check = (label: string, expected: unknown, observed: unknown) => {
      if (!Bun.deepEquals(expected, observed)) failures.push(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}.`);
    };
    const measure = (label: string, fn: () => void) => {
      try { fn(); } catch (error) {
        if (!(error instanceof assert.AssertionError)) throw error;
        whole.push(`${label}: expected ${JSON.stringify(error.expected)}, observed ${JSON.stringify(error.actual)}.`);
      }
    };
    try {
      const prior = await existing[0]!.run(ctx);
      if (!prior.ok) whole.push(`whole result: expected success, observed ${JSON.stringify(prior.reason ?? prior.diff ?? 'failure')}.`);
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes('Judge sign refusal requires a policy reason code and cell')) throw error;
      check('C1 rejection error text', 'reason code from the policy code table', error.message);
      check('U1 rejection error text', 'reason code from the policy code table', error.message);
    }
    const old = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    const root = mkdtempSync(join(ctx.universeRoot, 'green-sign-'));
    setElanousConfigDir(root);
    const store = openMsgStore(join(root, 'mail.sqlite'));
    try {
      const policy = loadJudgeStandards().signRefusal!;
      const state: RefusalState = { version: '9.9.8' };
      const orders = signOrders(store, 'JUDGE-BUTLER');
      const codes = ['no-scene', 'scene-red'];
      for (const code of codes) {
        measure(`C1 policy entry for ${code}`, () => assert.equal(policy.codes.find(([key]) => key === code)?.[0], code));
        for (let i = 0; i < policy.threshold - 1; i++) countRefusal(state, policy, code, `${code}-${i}`, 1000);
        registerUpstream(state, policy, 1000, orders.addUpstream);
        const below = listChecklist('9.9.8').items;
        measure('whole result', () => assert.equal(below.length, codes.indexOf(code)));
        countRefusal(state, policy, code, code, 1000);
        registerUpstream(state, policy, 1000, orders.addUpstream);
        const nth = listChecklist('9.9.8').items;
        countRefusal(state, policy, code, code, 1000);
        registerUpstream(state, policy, 1000, orders.addUpstream);
        const items = listChecklist('9.9.8').items;
        measure('whole result', () => assert.equal(items.length, codes.indexOf(code) + 1));
        measure(`C1 ${code} registration count`, () => assert.equal(items.filter(c => c.id.includes(code.toUpperCase())).length, 1));
        measure('whole result', () => assert.ok(items.every(c => !c.owner)));
        const ofCode = (rows: typeof items) => rows.filter(c => c.source?.includes(`code:${code} `));
        const counts = { below: ofCode(below).length, nth: ofCode(nth).length };
        const repeat = { nth: ofCode(nth).length, after: ofCode(items).length, owners: ofCode(items).map(c => c.owner || '') };
        check(`C1 checklist counts before and at the limit (${code})`, { below: 0, nth: 1 }, counts);
        check(`E1 checklist count before the limit (${code})`, 0, counts.below);
        check(`U1 checklist counts before and at the limit (${code})`, { below: 0, nth: 1 }, counts);
        check(`C1 checklist counts and owners at and after the limit (${code})`, { nth: 1, after: 1, owners: [''] }, repeat);
        check(`E1 checklist counts and owners at and after the limit (${code})`, { nth: 1, after: 1, owners: [''] }, repeat);
      }
      const all = listChecklist('9.9.8').items;
      const byCode = { total: all.length, counts: codes.map(code => all.filter(c => c.source?.includes(`code:${code} `)).length), owners: all.map(c => c.owner || '') };
      check('C1 checklist total, per-code counts and owners', { total: 2, counts: [1, 1], owners: ['', ''] }, byCode);
      check('E1 checklist total, per-code counts and owners', { total: 2, counts: [1, 1], owners: ['', ''] }, byCode);
      const post = (cell: string, code: string) => store.post({ from: 'OP', to: 'JUDGE-BUTLER', kind: 'request', body: `Sign ${cell} ${code}`, refs: ['act:judge-sign', `cell:${cell}`, `code:${code}`] }, { dedupe: true });
      const first = post('CELL-A', 'no-scene');
      measure('C1 initial post dedupe flag', () => assert.equal(first.deduped, undefined));
      check('C1 posted ID found in pending orders', first.id, orders.pending().find(order => order.id === first.id)?.id);
      let settleError: string | undefined;
      try { orders.settle(first.id, 'CELL-A', 'no-scene'); } catch (error) { settleError = String(error); }
      const reason = store.listReceipts({ messageId: first.id }).find(r => r.state === 'rejected')?.reason;
      const codeValid = !!reason && policy.codes.some(([key]) => reason.startsWith(`code:${key} `));
      if (!codeValid) for (const row of ['C1', 'U1']) failures.push(`${row} rejected receipt reason: expected a policy reason code, observed ${JSON.stringify(reason ?? null)}.`);
      if (settleError) whole.push(`whole result: expected success, observed ${JSON.stringify(settleError)}.`);
      const repeated = post('CELL-A', 'no-scene');
      const repeatedOmitted = store.post({ from: 'OP', to: 'JUDGE-BUTLER', kind: 'request', body: 'Sign CELL-A no-scene', refs: ['act:judge-sign', 'cell:CELL-A', 'code:no-scene'] });
      const repeatedNoDedupe = store.post({ from: 'OP', to: 'JUDGE-BUTLER', kind: 'request', body: 'Sign CELL-A no-scene', refs: ['act:judge-sign', 'cell:CELL-A', 'code:no-scene'] }, { dedupe: false });
      const otherCell = post('CELL-B', 'no-scene');
      const otherCode = post('CELL-A', 'scene-red');
      measure('whole result', () => assert.equal(repeated.deduped, true));
      measure('C1 omitted-dedupe repeat flag', () => assert.equal(repeatedOmitted.deduped, true));
      measure('C1 disabled-dedupe repeat flag', () => assert.equal(repeatedNoDedupe.deduped, true));
      measure('C1 changed-cell post dedupe flag', () => assert.notEqual(otherCell.deduped, true));
      measure('C1 changed-code post dedupe flag', () => assert.notEqual(otherCode.deduped, true));
      const repetition = { repeated: repeated.deduped === true, repeatedOmitted: repeatedOmitted.deduped === true, repeatedNoDedupe: repeatedNoDedupe.deduped === true, otherCell: otherCell.deduped === true, otherCode: otherCode.deduped === true };
      if (!settleError) {
        check('C1 dedupe flags for repeated and changed orders', { repeated: true, repeatedOmitted: true, repeatedNoDedupe: true, otherCell: false, otherCode: false }, repetition);
        check('E1 dedupe flags for repeated and changed orders', { repeated: true, repeatedOmitted: true, repeatedNoDedupe: true, otherCell: false, otherCode: false }, repetition);
      }
      return failures.length || whole.length ? { ok: false, reason: 'judge-sign-measure', diff: [...failures, ...whole].join('\u2028') } : { ok: true };
    } catch (error) { return { ok: false, reason: 'judge-sign-measure', diff: String(error instanceof Error ? error.stack : error) }; }
    finally { store.close(); if (old) setElanousConfigDir(old, source); else resetElanousConfigDir(); }
  },
}];
