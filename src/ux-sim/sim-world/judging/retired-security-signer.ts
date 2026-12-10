import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import { collectPrFacts } from '../../../judge-butler/collector.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { ChecklistItem } from '../../../release-loop/checklist.js';
import { renderGreenTriage, triageGreen } from '../../../release-loop/green-triage.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUD-RETIRED-SECURITY4-SIGN-ROUTE',
  title: 'The judge butler signs after a clear landed-head security review',
  devices: [],
  async run({ recorder }) {
    const root = mkdtempSync(join(tmpdir(), 'security-signer-'));
    const now = new Date('2026-12-07T00:00:00Z');
    const version = '0.4.6';
    const head = 'a'.repeat(40);
    const pr = 100;
    const id = 'SECURITY-CELL';
    const cell: ChecklistItem = { id, title: 'Security change', status: 'yellow', updatedAt: now.toISOString(), updatedBy: 'OP', evidence: `#${pr} merged · PREGATE-GREEN/${pr}-${head.slice(0, 12)}-sim/receipt.json` };
    const merged = new Map([[pr, head]]);
    const reviews = new Map<string, { verdict: string; securityFindings: readonly string[] }>();
    const freshFacts = () => collectPrFacts([pr], {
      merged, landedHead: () => head, cells: [cell],
      prMeta: () => ({ head, files: ['src/oauth/callback.ts'], title: cell.title, body: `칸: ${id}` }),
      receipt: () => ({ head, dir: 'receipt', focusedFiles: 1, focused: { exit: 0 } }),
      security: (_pr, reviewHead) => [...(reviews.get(reviewHead)?.securityFindings ?? [])],
      terra: (_pr, reviewHead) => reviews.get(reviewHead) ?? null,
    });
    const memory = fileMemory(root);
    const state = memory.readState();
    state.sent[`security:${id}`] = now.toISOString();
    memory.writeState(state);
    const requests: Array<{ pr: number; head: string }> = [];
    const ports: ButlerPorts = {
      memory, merged: new Set([pr]), readCell: () => cell, freshFacts,
      sign: (_id, evidence, _expected, actor) => Object.assign(cell, { status: 'green', evidence, updatedBy: actor.decidedBy }),
      post: () => null, expireHolds: () => [], answerHand: () => null, escalateHand: () => null,
      requestSecurityReview: request => { requests.push(request); return 'sim-review'; },
    };
    const tick = () => runTick({ now, version, cells: [cell], prFacts: freshFacts(), holds: [], blocks: [], hands: [] }, ports);
    try {
      const pending = await tick();
      const triage = renderGreenTriage(triageGreen(version, [cell], {
        merged, greenLanes: [],
        receiptProbe: () => ({ state: 'parsed', expectedHead: head, receiptHead: head, focusedCount: 1, focusedExit: 0 }),
        butlerQueue: { at: now.toISOString(), rows: pending.queue ?? [] },
      }));
      recorder.event('security-review:pending', { requests, triage });
      reviews.set('b'.repeat(40), { verdict: 'pass', securityFindings: [] });
      const stale = await tick();
      recorder.event('security-review:stale-head', { signed: stale.signed, status: cell.status });
      reviews.set(head, { verdict: 'warn', securityFindings: ['synthetic security finding'] });
      const blocked = await tick();
      recorder.event('security-review:finding', { signed: blocked.signed, status: cell.status });
      reviews.set(head, { verdict: 'pass', securityFindings: [] });
      const clear = await tick();
      recorder.event('security-review:clear', { signed: clear.signed, status: cell.status, signer: cell.updatedBy });
      const ok = requests.some(r => r.pr === pr && r.head === head)
        && triage.includes('JUDGE-BUTLER (security-4)') && !triage.includes('JUD (security-4)')
        && triage.includes('verified-signable 0') && stale.signed.length === 0
        && pending.signed.length === 0 && blocked.signed.length === 0
        && clear.signed.join() === id && cell.status === 'green' && cell.updatedBy === 'JUDGE-BUTLER';
      return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ requests, triage, blocked: blocked.signed, clear: clear.signed, status: cell.status }) };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
