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
    try {
      const prior = await existing[0]!.run(ctx);
      if (!prior.ok) return prior;
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes('Judge sign refusal requires a policy reason code and cell')) throw error;
      return { ok: false, reason: 'judge-order-not-settled', diff: error.message };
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
        assert.ok(policy.codes.some(([key]) => key === code));
        for (let i = 0; i < policy.threshold - 1; i++) countRefusal(state, policy, code, `${code}-${i}`, 1000);
        registerUpstream(state, policy, 1000, orders.addUpstream);
        assert.equal(listChecklist('9.9.8').items.length, codes.indexOf(code));
        countRefusal(state, policy, code, code, 1000);
        registerUpstream(state, policy, 1000, orders.addUpstream);
        countRefusal(state, policy, code, code, 1000);
        registerUpstream(state, policy, 1000, orders.addUpstream);
        const items = listChecklist('9.9.8').items;
        assert.equal(items.length, codes.indexOf(code) + 1);
        assert.equal(items.filter(c => c.id.includes(code.toUpperCase())).length, 1);
        assert.ok(items.every(c => !c.owner));
      }
      const post = (cell: string, code: string) => store.post({ from: 'OP', to: 'JUDGE-BUTLER', kind: 'request', body: `Sign ${cell} ${code}`, refs: ['act:judge-sign', `cell:${cell}`, `code:${code}`] }, { dedupe: true });
      const first = post('CELL-A', 'no-scene');
      assert.equal(first.deduped, undefined);
      orders.settle(first.id, 'CELL-A', 'no-scene');
      assert.equal(post('CELL-A', 'no-scene').deduped, true);
      assert.notEqual(post('CELL-B', 'no-scene').deduped, true);
      assert.notEqual(post('CELL-A', 'scene-red').deduped, true);
      return { ok: true };
    } catch (error) { return { ok: false, reason: 'judge-sign-measure', diff: String(error instanceof Error ? error.stack : error) }; }
    finally { store.close(); if (old) setElanousConfigDir(old, source); else resetElanousConfigDir(); }
  },
}];
