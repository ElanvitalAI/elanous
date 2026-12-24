import { mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { BUTLER_SEAT, fileMemory } from '../../../judge-butler/memory.js';
import { signOrders } from '../../../kit/judge-standards/sign-orders.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GREEN-SIGN-ORDER-NEW-EVIDENCE', title: 'A changed sign order reaches the real round',
  async run(ctx) {
    const previous = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    const failures: string[] = [];
    for (const part of ['C1-text', 'C1-ref', 'E1', 'U1'] as const) {
      const root = mkdtempSync(join(ctx.universeRoot, 'sign-new-evidence-'));
      setElanousConfigDir(root);
      const store = openMsgStore(join(root, 'mail.sqlite'));
      try {
        const id = 'ORDER-NEW', version = '9.9.9';
        let cell: CellIn = { id, title: id, status: 'yellow', owner: 'SIM-H-01', evidence: '#41201 merged',
          doneCriterion: 'Scene SM-GH-MIRROR-STALE-FALLBACK seed 1~5 × legacy/graph' };
        const facts = (pr: number): Map<number, PrFacts> => {
          const head = String(pr === 41201 ? 1 : 2).repeat(40);
          return new Map([[pr, { pr, merged: true, landedHead: head, files: ['src/example.ts'], securityFindings: [],
            binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
            receipt: { head, dir: `PREGATE-GREEN/${pr}-${head.slice(0, 12)}-sim`, focusedFiles: 1, focused: { pass: 1, fail: 0 }, grade: 'L2', focusedExit: 0 } }]]);
        };
        let fresh = 0;
        const ports: ButlerPorts = {
          memory: fileMemory(root), signOrders: signOrders(store, BUTLER_SEAT), merged: new Set([41201, 41202]),
          readCell: () => cell, freshFacts: () => { fresh++; return facts(cell.evidence === '#41201 merged' ? 41201 : 41202); },
          sign: () => { throw new Error('unexpected sign'); }, expireHolds: () => [], post: () => 1,
          answerHand: () => null, escalateHand: () => null, simSummaries: () => [],
          simSourceAt: (_head, path) => readFileSync(new URL('../../../../' + path, import.meta.url), 'utf8'),
        };
        const policies = parse(readFileSync(new URL('../../../../graphs/loop-agents/judge-butler/agent.yaml', import.meta.url), 'utf8')).policies;
        const tick = () => withPolicies(policies, () => runTick({ version, now: new Date(), cells: [cell],
          prFacts: facts(cell.evidence === '#41201 merged' ? 41201 : 41202), blocks: [], holds: [], hands: [] }, ports));
        const refs = ['act:judge-sign', `cell:${id}`, 'code:no-scene', 'evidence:first'];
        const send = (body: string, r: string[]) => store.post({ from: 'OP', to: BUTLER_SEAT, kind: 'request', body, refs: r });
        const first = send('Sign the cell', refs);
        await tick();
        const before = fresh;
        const firstReceipt = store.listReceipts({ messageId: first.id }).find(r => r.state === 'rejected');
        if (firstReceipt?.reason !== `code:no-scene ${id}` || before !== 1) {
          failures.push(`${part}: expected initial real rejection and 1 fresh check, observed ${firstReceipt?.reason ?? 'no receipt'} and ${before}`);
        }
        if (part !== 'E1') cell = { ...cell, evidence: '#41202 merged' };
        const retry = send(part === 'C1-text' ? 'Sign the revised cell' : 'Sign the cell',
          part === 'C1-ref' || part === 'U1' ? [...refs, 'evidence:second'] : refs);
        await tick();
        const receipt = store.listReceipts({ messageId: retry.id }).find(r => r.state === 'rejected');
        if (part === 'E1') {
          if (retry.deduped !== true || retry.id !== first.id || fresh !== before)
            failures.push(`${part}: expected identical retry folded into ${first.id} with ${before} checks, observed id ${retry.id}, folded ${retry.deduped === true}, checks ${fresh}`);
        } else if (retry.deduped === true || retry.id === first.id || fresh !== before + 1 || receipt?.reason !== `code:no-scene ${id}`) {
          failures.push(`${part}: expected changed order newly refused by real tick with ${before + 1} fresh checks, observed folded ${retry.deduped === true}, id ${retry.id}, checks ${fresh}, receipt ${receipt?.reason ?? 'none'}`);
        }
      } catch (error) {
        failures.push(`${part}: expected completed real tick, observed ${String(error).replace(/[\r\n]+/g, ' ')}`);
      } finally { store.close(); }
    }
    if (previous) setElanousConfigDir(previous, source); else resetElanousConfigDir();
    return failures.length ? { ok: false, reason: 'new-evidence', diff: failures.join('\u2028') } : { ok: true };
  },
}];
