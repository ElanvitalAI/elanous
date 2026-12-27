// PROMISE-KEPT-JUDGE-SIGN-ORDER-REASON-CODE — The code does what JUDGE-SIGN-ORDER-REASON-CODE promised
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { BUTLER_SEAT, fileMemory } from '../../../judge-butler/memory.js';
import { loadJudgeStandards } from '../../../kit/judge-standards/index.js';
import { signOrders } from '../../../kit/judge-standards/sign-orders.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { listChecklist } from '../../../release-loop/checklist.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as greenExisting } from './GREEN-JUDGE-SIGN-ORDER-REASON-CODE.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-JUDGE-SIGN-ORDER-REASON-CODE',
    title: 'The code does what JUDGE-SIGN-ORDER-REASON-CODE promised',
    async run(ctx) {
      const e1 = await greenExisting[0]!.run(ctx);
      if (!e1.ok) {
        assert.fail(`E1 existing GREEN-JUDGE-SIGN-ORDER-REASON-CODE failed: ${e1.diff ?? e1.reason ?? 'unknown'}`);
      }
      ctx.recorder.event('E1', { ok: e1.ok });

      const old = getElanousConfigDirOverride();
      const source = getElanousConfigDirOverrideSource();
      const root = mkdtempSync(join(ctx.universeRoot, 'promise-kept-sign-'));
      setElanousConfigDir(root);
      const store = openMsgStore(join(root, 'mail.sqlite'));
      try {
        const version = '9.9.9';
        const policy = loadJudgeStandards().signRefusal!;
        const policies = parse(readFileSync(new URL('../../../../graphs/loop-agents/judge-butler/agent.yaml', import.meta.url), 'utf8')).policies;
        const cells = new Map<string, CellIn>();
        const facts = new Map<number, PrFacts>();
        const ports: ButlerPorts = {
          memory: fileMemory(root),
          signOrders: signOrders(store, BUTLER_SEAT),
          merged: new Set(),
          readCell: id => cells.get(id) ?? null,
          freshFacts: c => new Map([...facts].filter(([pr]) => c.evidence === `#${pr} merged`)),
          sign: () => { throw new Error('Unexpected sign'); },
          expireHolds: () => [],
          post: () => 1,
          answerHand: () => null,
          escalateHand: () => null,
          simSummaries: () => [],
          simSourceAt: (_head, path) => readFileSync(new URL('../../../../' + path, import.meta.url), 'utf8'),
        };

        // C1: N-1 refusals create 0 upstream cells; N and N+1 create 1 owner-empty upstream cell deduplicated by code.
        const upstreamCounts: number[] = [];
        for (let i = 1; i <= policy.threshold + 1; i++) {
          const id = `C1-CELL-${i}`;
          const pr = 42000 + i;
          const head = String(i).repeat(40);
          cells.set(id, { id, title: id, status: 'yellow', owner: 'SIM-H-01', evidence: `#${pr} merged`, doneCriterion: 'Scene SM-GH-MIRROR-STALE-FALLBACK seed 1~5 × legacy/graph' });
          facts.set(pr, {
            pr, merged: true, landedHead: head, files: ['src/example.ts'], securityFindings: [],
            binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
            receipt: { head, dir: `PREGATE-GREEN/${pr}-${head.slice(0, 12)}-sim`, focusedFiles: 1, focused: { pass: 1, fail: 0 }, grade: 'L2', focusedExit: 0 },
          });
          const order = store.post({ from: 'OP', to: BUTLER_SEAT, kind: 'request', body: `Sign ${id}`, refs: ['act:judge-sign', `cell:${id}`] });
          assert.equal(ports.signOrders!.pending().some(o => o.id === order.id), true, 'C1 order queued for JUDGE-BUTLER');
          await withPolicies(policies, () => runTick({
            version, now: new Date(), cells: [...cells.values()], prFacts: facts, blocks: [], holds: [], hands: [],
          }, { ...ports, merged: new Set(facts.keys()) }));
          const rejected = store.listReceipts({ messageId: order.id }).find(r => r.state === 'rejected');
          assert.ok(rejected?.reason && policy.codes.some(([key]) => rejected.reason!.startsWith(`code:${key} `)), `C1 refusal carries policy reason code, got ${rejected?.reason ?? 'none'}`);
          const upstream = listChecklist(version).items.filter(item => item.id.includes('NO-SCENE'));
          assert.equal(upstream.every(item => !item.owner), true, 'C1 upstream cell owner must be empty');
          upstreamCounts.push(upstream.length);
        }
        assert.deepEqual(upstreamCounts.slice(0, policy.threshold - 1), new Array(policy.threshold - 1).fill(0), 'C1 N-1 refusals create no upstream cell');
        assert.deepEqual(upstreamCounts.slice(policy.threshold - 1), [1, 1], 'C1 N and N+1 refusals create exactly one upstream cell');
        ctx.recorder.event('C1-threshold', { upstreamCounts });

        // U1 & C1: repeated sign orders for the same cell and code are refused at send on all paths (dedupe true, omitted, false).
        const targetCell = 'SEND-REFUSE-CELL';
        const orderBody = `Sign ${targetCell} no-scene`;
        const orderRefs = ['act:judge-sign', `cell:${targetCell}`, 'code:no-scene'];
        const first = store.post({ from: 'OP', to: BUTLER_SEAT, kind: 'request', body: orderBody, refs: orderRefs });
        assert.equal(first.deduped, undefined, 'initial sign order is accepted');
        ports.signOrders!.settle(first.id, targetCell, 'no-scene');

        const repeatTrue = store.post({ from: 'OP', to: BUTLER_SEAT, kind: 'request', body: orderBody, refs: orderRefs }, { dedupe: true });
        const repeatOmitted = store.post({ from: 'OP', to: BUTLER_SEAT, kind: 'request', body: orderBody, refs: orderRefs });
        const repeatDisabled = store.post({ from: 'OP', to: BUTLER_SEAT, kind: 'request', body: orderBody, refs: orderRefs }, { dedupe: false });
        assert.equal(repeatTrue.deduped, true, 'C1 repeated sign order with dedupe:true is refused at send');
        assert.equal(repeatTrue.id, first.id, 'C1 repeatTrue returns original order id');
        assert.equal(repeatOmitted.deduped, true, 'U1 repeated sign order with dedupe omitted is refused at send');
        assert.equal(repeatOmitted.id, first.id, 'U1 repeatOmitted returns original order id');
        assert.equal(repeatDisabled.deduped, true, 'U1 repeated sign order with dedupe:false is refused at send');
        assert.equal(repeatDisabled.id, first.id, 'U1 repeatDisabled returns original order id');
        assert.equal(repeatDisabled.repeatReason, `code:no-scene ${targetCell}`, 'U1 repeatReason preserves refusal code and cell');

        const storedRows = store.db.query("SELECT id FROM msg_messages WHERE body = ? ORDER BY id").all(orderBody) as Array<{ id: number }>;
        assert.equal(storedRows.length, 1, 'U1 no second row inserted when dedupe is omitted or disabled');

        const diffCell = store.post({ from: 'OP', to: BUTLER_SEAT, kind: 'request', body: 'Sign OTHER-CELL no-scene', refs: ['act:judge-sign', 'cell:OTHER-CELL', 'code:no-scene'] }, { dedupe: false });
        const diffCode = store.post({ from: 'OP', to: BUTLER_SEAT, kind: 'request', body: `Sign ${targetCell} scene-red`, refs: ['act:judge-sign', `cell:${targetCell}`, 'code:scene-red'] }, { dedupe: false });
        assert.notEqual(diffCell.deduped, true, 'different cell is not refused at send');
        assert.notEqual(diffCode.deduped, true, 'different code is not refused at send');
        ctx.recorder.event('U1-send-refusal', { first: first.id, storedRows: storedRows.length });

        return { ok: true };
      } finally {
        store.close();
        if (old) setElanousConfigDir(old, source);
        else resetElanousConfigDir();
      }
    },
  },
];
