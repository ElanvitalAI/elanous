import { readFileSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { BUTLER_SEAT, fileMemory } from '../../../judge-butler/memory.js';
import { signOrders } from '../../../kit/judge-standards/sign-orders.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { MsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

const refs = (cell: string, evidence = 'evidence:one') => ['act:judge-sign', `cell:${cell}`, 'code:no-scene', evidence];
const post = (s: MsgStore, from: string, cell: string, body = 'Sign', evidence = 'evidence:one', dedupe = true) =>
  s.post({ from, to: 'JUDGE-BUTLER', kind: 'request', body, refs: refs(cell, evidence) }, { dedupe });
const refuse = (s: MsgStore, id: number, cell: string) => s.recordReceipt({ messageId: id, recipient: 'JUDGE-BUTLER', source: 'loop-agent', state: 'rejected', reason: `code:no-scene ${cell}` });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49427', title: 'Judge sign retries and automated refusal',
  async run(ctx) {
    const failures: string[] = [];
    const check = (part: string, expected: unknown, observed: unknown) => { if (expected !== observed) failures.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`); };
    const s = new MsgStore(':memory:', { addressBook: null, readers: null, cosDoor: null });
    try {
      const a = post(s, 'OP', 'F1'); refuse(s, a.id, 'F1');
      const changed = post(s, 'OP', 'F1', 'Sign', 'evidence:two');
      check('F1 changed evidence creates a new order', false, !!changed.deduped);
      const bodyOriginal = post(s, 'OP', 'F1-BODY'); refuse(s, bodyOriginal.id, 'F1-BODY');
      const changedBody = post(s, 'OP', 'F1-BODY', 'Sign revised');
      check('F1 changed body creates a new order', false, !!changedBody.deduped);
      const sameOriginal = post(s, 'OP', 'F1-SAME'); refuse(s, sameOriginal.id, 'F1-SAME');
      const same = post(s, 'OP', 'F1-SAME');
      check('F1 unchanged retry returns refusal', sameOriginal.id, same.id);
      const first = post(s, 'OP', 'F2'); refuse(s, first.id, 'F2');
      post(s, 'TC', 'F2');
      const retry = post(s, 'OP', 'F2');
      check('F2 sender retry returns own refusal', first.id, retry.id);
      const original = post(s, 'OP', 'F4'); refuse(s, original.id, 'F4');
      const appended = post(s, 'OP', 'F4', 'Sign', 'evidence:two', false);
      check('F4 no-dedupe appends', false, appended.id === original.id);
      const request = s.post({ from: 'TC', to: 'JUDGE-BUTLER', kind: 'request', body: 'Sign', refs: refs('F3'), door: 'graph:tc' });
      let rejected = false;
      try { s.post({ from: 'JUDGE-BUTLER', to: 'TC', kind: 'rejection', body: 'invalid reason', replyTo: request.id, door: 'graph:judge' }, { outcome: true }); } catch { rejected = true; }
      check('F3 invalid automated refusal is rejected', true, rejected);
      let wrongCell = false;
      try { s.post({ from: 'JUDGE-BUTLER', to: 'TC', kind: 'rejection', body: 'code:no-scene WRONG', replyTo: request.id, door: 'graph:judge' }, { outcome: true }); } catch { wrongCell = true; }
      check('F3 wrong original cell is rejected', true, wrongCell);
      let valid = false;
      try {
        const result = s.post({ from: 'JUDGE-BUTLER', to: 'TC', kind: 'rejection', body: 'code:no-scene F3', replyTo: request.id, door: 'graph:judge' }, { outcome: true });
        valid = 'consumed' in result && result.consumed === 'receipt' && s.listReceipts({ messageId: request.id }).some(r => r.state === 'rejected' && r.reason === 'code:no-scene F3');
      } catch { /* captured below */ }
      check('F3 valid automated refusal records receipt', true, valid);

      const root = mkdtempSync(join(ctx.universeRoot, 'sign-review-'));
      const previous = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
      setElanousConfigDir(root);
      const tickStore = new MsgStore(join(root, 'mail.sqlite'), { addressBook: null, readers: null, cosDoor: null });
      try {
        const id = 'F1-TICK', pr = 41211, head = '1'.repeat(40);
        const cell: CellIn = { id, title: id, status: 'yellow', owner: 'SIM-H-01', evidence: `#${pr} merged`, doneCriterion: 'Scene SM-GH-MIRROR-STALE-FALLBACK seed 1~5 × legacy/graph' };
        const fact: PrFacts = { pr, merged: true, landedHead: head, files: ['src/example.ts'], securityFindings: [],
          binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
          receipt: { head, dir: `PREGATE-GREEN/${pr}-${head.slice(0, 12)}-sim`, focusedFiles: 1, focused: { pass: 1, fail: 0 }, grade: 'L2', focusedExit: 0 } };
        const facts = new Map([[pr, fact]]);
        const before = post(tickStore, 'OP', id); refuse(tickStore, before.id, id);
        const next = post(tickStore, 'OP', id, 'Sign', 'evidence:two');
        let fresh = 0;
        const ports: ButlerPorts = { memory: fileMemory(root), signOrders: signOrders(tickStore, BUTLER_SEAT), merged: new Set([pr]),
          readCell: key => key === id ? cell : null, freshFacts: () => { fresh++; return facts; },
          sign: () => { throw new Error('Unexpected sign'); }, expireHolds: () => [], post: () => 1,
          answerHand: () => null, escalateHand: () => null, simSummaries: () => [],
          simSourceAt: (_head, path) => readFileSync(new URL('../../../../' + path, import.meta.url), 'utf8') };
        const policies = parse(readFileSync(new URL('../../../../graphs/loop-agents/judge-butler/agent.yaml', import.meta.url), 'utf8')).policies;
        await withPolicies(policies, () => runTick({ version: '9.9.9', now: new Date(), cells: [cell], prFacts: facts, blocks: [], holds: [], hands: [] }, ports));
        check('F1 changed order is freshly checked by tick', true, fresh > 0);
        check('F1 changed order gets tick refusal receipt', true, next.id !== before.id && tickStore.listReceipts({ messageId: next.id }).some(r => r.state === 'rejected' && r.source === 'loop-agent'));
      } finally {
        tickStore.close();
        if (previous) setElanousConfigDir(previous, source); else resetElanousConfigDir();
      }
      return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
    } finally { s.close(); }
  },
}];
