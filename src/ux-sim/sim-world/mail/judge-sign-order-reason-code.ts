import { readFileSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { mailVoiceInbox } from '../../../judge-butler/live.js';
import { BUTLER_SEAT, fileMemory } from '../../../judge-butler/memory.js';
import { loadJudgeStandards } from '../../../kit/judge-standards/index.js';
import { signOrders } from '../../../kit/judge-standards/sign-orders.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { listChecklist } from '../../../release-loop/checklist.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-SIGN-ORDER-REASON-CODE',
  title: 'Repeated judge refusals open one upstream cell and return coded receipts without reply mail',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'sign-orders-'));
    const previous = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    setElanousConfigDir(root);
    const store = openMsgStore(join(root, 'mail.sqlite'));
    try {
      const version = '9.9.9', memory = fileMemory(root);
      const policies = parse(readFileSync(new URL('../../../../graphs/loop-agents/judge-butler/agent.yaml', import.meta.url), 'utf8')).policies;
      const cells = new Map<string, CellIn>(), facts = new Map<number, PrFacts>();
      let fresh = 0, mail = 0;
      const ports: ButlerPorts = {
        memory, signOrders: signOrders(store, BUTLER_SEAT), merged: new Set(),
        readCell: id => cells.get(id) ?? null,
        freshFacts: c => { fresh++; return new Map([...facts].filter(([pr]) => c.evidence === `#${pr} merged`)); },
        sign: () => { throw new Error('Unexpected sign'); },
        expireHolds: () => [], post: () => ++mail, answerHand: () => null, escalateHand: () => null,
        simSummaries: () => [],
        simSourceAt: (_head, path) => readFileSync(new URL('../../../../' + path, import.meta.url), 'utf8'),
      };
      const counts: number[] = [], receipts: string[] = [];
      for (const n of [1, 2, 3, 4, 4]) {
        const id = `ORDER-${n}`, pr = 41200 + n;
        const repeat = cells.has(id), head = String(n).repeat(40);
        cells.set(id, { id, title: id, status: 'yellow', owner: 'SIM-H-01', evidence: `#${pr} merged`,
          doneCriterion: 'Scene SM-GH-MIRROR-STALE-FALLBACK seed 1~5 × legacy/graph' });
        facts.set(pr, { pr, merged: true, landedHead: head, files: ['src/example.ts'], securityFindings: [],
          binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
          receipt: { head, dir: `PREGATE-GREEN/${pr}-${head.slice(0, 12)}-sim`, focusedFiles: 1, focused: { pass: 1, fail: 0 }, grade: 'L2', focusedExit: 0 } });
        const order = store.post({ from: 'OP', to: BUTLER_SEAT, kind: 'request', body: `Sign cell:${id} request ${counts.length}`,
          refs: n === 1 ? ['act:judge-sign'] : ['act:judge-sign', `cell:${id}`] });
        const before = { fresh, mail };
        const report = await withPolicies(policies, () => runTick({ version, now: new Date(), cells: [...cells.values()],
          prFacts: facts, blocks: [], holds: [], hands: [] }, { ...ports, merged: new Set(facts.keys()) }));
        const receipt = store.listReceipts({ messageId: order.id }).find(r => r.state === 'rejected' && r.source === 'loop-agent');
        receipts.push(receipt?.reason ?? '');
        const board = listChecklist(version).items;
        counts.push(board.length);
        if (board.some(c => c.owner || !c.id.includes('NO-SCENE')) || receipt?.reason !== `code:no-scene ${id}`
          || mailVoiceInbox(store).pending(Date.now()).length || (repeat && (before.fresh !== fresh || before.mail !== mail
            || !report.signRefused.some(r => r.cell === id && r.carriedMin != null)))) {
          return { ok: false, reason: 'order-outcome', diff: JSON.stringify({ counts, receipts, before, fresh, mail, refused: report.signRefused }) };
        }
      }
      const review = store.post({ from: 'OP', to: 'REVIEW-LOOP', kind: 'request', body: 'Assign a reviewer' });
      if (mailVoiceInbox(store).pending(Date.now()).some(m => m.id === review.id))
        return { ok: false, reason: 'unrelated-review-in-voice', diff: String(review.id) };
      const question = store.post({ from: 'OP', to: BUTLER_SEAT, kind: 'request', body: 'Explain the evidence',
        refs: ['cell:ORDER-4', `head:${'4'.repeat(40)}`] });
      if (question.deduped) return { ok: false, reason: 'voice-at-send', diff: JSON.stringify(question) };
      const again = store.post({ from: 'OP', to: BUTLER_SEAT, kind: 'request', body: 'Please sign again',
        refs: ['act:judge-sign', 'cell:ORDER-4', 'code:no-scene', `head:${'4'.repeat(40)}`] }, { dedupe: true });
      if (!again.deduped || again.repeatReason !== 'code:no-scene ORDER-4') {
        return { ok: false, reason: 'repeat-at-send', diff: JSON.stringify(again) };
      }
      const originalRetry = store.post({ from: 'OP', to: BUTLER_SEAT, kind: 'request', body: 'Retry by code',
        refs: ['act:judge-sign', 'cell:ORDER-RETRY', 'code:no-scene'] });
      ports.signOrders!.settle(originalRetry.id, 'ORDER-RETRY', 'no-scene');
      const retry = store.post({ from: 'OP', to: 'loop:judge-butler', kind: 'request', body: 'Retry by code',
        refs: ['act:judge-sign', 'cell:ORDER-RETRY', 'code:no-scene'] }, { dedupe: true });
      if (!retry.deduped || retry.id !== originalRetry.id || retry.repeatReason !== 'code:no-scene ORDER-RETRY' || ports.signOrders!.pending().length)
        return { ok: false, reason: 'repeat-without-head', diff: JSON.stringify(retry) };
      const changed = store.post({ from: 'OP', to: BUTLER_SEAT, kind: 'request', body: 'Sign updated head',
        refs: ['act:judge-sign', 'cell:ORDER-4', 'code:no-scene', `head:${'5'.repeat(40)}`] }, { dedupe: true });
      if (changed.deduped) return { ok: false, reason: 'new-head-suppressed', diff: JSON.stringify(changed) };
      const cases = memory.cases().filter(c => c.kind === 'door-block' || c.kind === 'sign-refused');
      if (counts.join() !== '0,0,1,1,1' || cases.length !== 4 || cases.some(c => c.code !== 'no-scene')) {
        return { ok: false, reason: 'upstream-count', diff: JSON.stringify({ counts, receipts, cases, windows: memory.readState().refusalWindows }) };
      }
      const ordinary = store.post({ from: 'OP', to: BUTLER_SEAT, kind: 'request', body: 'What changed?', refs: ['cell:X'] });
      const green = store.post({ from: 'OP', to: BUTLER_SEAT, kind: 'request', body: 'Check green', refs: ['act:judge-sign', 'cell:GREEN'] });
      for (const reason of ['missing code', 'code:unlisted GREEN', 'code:no-scene WRONG']) {
        try {
          store.recordReceipt({ messageId: green.id, recipient: BUTLER_SEAT, source: 'cli', state: 'rejected', reason });
          return { ok: false, reason: 'invalid-refusal-accepted', diff: reason };
        } catch (error) {
          if (!String(error).includes('policy reason code')) throw error;
        }
      }
      const completed: CellIn[] = [{ id: 'ORDER-4', status: 'done', title: 'Completed' }, { id: 'GREEN', status: 'green', title: 'Green' }];
      const orders = ports.signOrders!;
      const tick = (now: number, addUpstream = orders.addUpstream, target = version) =>
        withPolicies(policies, () => runTick({ version: target, now: new Date(now), cells: completed,
          prFacts: new Map(), blocks: [], holds: [], hands: [] }, { ...ports, signOrders: { ...orders, addUpstream } }));
      const now = Date.now();
      await tick(now);
      for (const msg of [ordinary, question]) {
        if (!mailVoiceInbox(store).pending(now).some(m => m.id === msg.id)
          || store.listReceipts({ messageId: msg.id }).some(r => r.state === 'rejected')) {
          return { ok: false, reason: 'cell-only-voice', diff: JSON.stringify(msg.id) };
        }
      }
      for (const [msg, evidence] of [[changed, 'cell:ORDER-4 done'], [green, 'cell:GREEN green']] as const) {
        const terminal = store.listReceipts({ messageId: msg.id }).filter(r => r.state === 'done' || r.state === 'rejected');
        if (orders.pending().length || terminal.length !== 1 || terminal[0]?.state !== 'done' || terminal[0].reason !== 'cell already done'
          || terminal[0].evidence !== evidence) {
          return { ok: false, reason: 'already-done', diff: JSON.stringify(terminal) };
        }
      }
      const policy = loadJudgeStandards().signRefusal!;
      for (let i = 1; i <= policy.threshold; i++) {
        store.post({ from: 'OP', to: BUTLER_SEAT, kind: 'request', body: `Check missing ${i}`, refs: ['act:judge-sign', `cell:MISSING-${i}`] });
      }
      let attempts = 0;
      const fail = () => { attempts++; throw new Error('Checklist unavailable'); };
      await tick(now, fail);
      const later = now + policy.windowMs + 1;
      await tick(later, fail);
      const writes: string[][] = [];
      const recover: typeof orders.addUpstream = (...args) => { writes.push(args); return orders.addUpstream(...args); };
      await tick(later + 1, recover, '9.9.10');
      await tick(later + 2, recover, '9.9.10');
      const upstream = listChecklist(version).items.filter(c => c.id.includes('UP-OTHER-'));
      if (attempts !== 2 || writes.length !== 1 || writes[0]?.join() !== [version, 'other', `MISSING-${policy.threshold}`].join()
        || upstream.length !== 1 || upstream[0]?.owner) {
        return { ok: false, reason: 'registration-recovery', diff: JSON.stringify({ attempts, writes, upstream }) };
      }
      return { ok: true };
    } finally {
      store.close();
      if (previous) setElanousConfigDir(previous, source);
      else resetElanousConfigDir();
    }
  },
}];
