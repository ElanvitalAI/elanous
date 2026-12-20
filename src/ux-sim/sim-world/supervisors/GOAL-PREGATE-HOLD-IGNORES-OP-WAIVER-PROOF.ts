import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { opCoreWaiverFile, opCoreWaiverMutation, OP_CORE_SCOPE } from '../../../land-graph/op-core-waiver.js';
import { loadReviewHoldPolicy, scopedReviewFile } from '../../../land-graph/review-hold.js';
import type { SimWorldScenario } from '../types.js';

const scenario = (scoped: boolean): SimWorldScenario => ({
  id: scoped ? 'GOAL-PREGATE-HOLD-IGNORES-OP-WAIVER-2-PROOF' : 'GOAL-PREGATE-HOLD-IGNORES-OP-WAIVER-PROOF',
  title: scoped ? 'Pregate checks both newer scoped delta FAILs alongside the full review' : 'Pregate accepts a FAIL only when OP disposes all three musts on this head',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'review-results');
    mkdirSync(dir, { recursive: true });
    const store = liveDeskStore(ctx.universeRoot);
    const kinds = loadJobKinds();
    const pr = 1, head = 'a'.repeat(40);
    const mustFix = ['Lost queue entry', 'Duplicate delivery', 'Stale receipt'];
    const at = '2026-12-20T01:00:00Z';
    const review = (file: string, at: string, mustFix: string[]) =>
      writeFileSync(join(dir, file), JSON.stringify({
        pr, headCommit: head, reviewed: true, verdict: 'FAIL', at, mustFix,
        findings: mustFix.map(text => ({ class: 'core', text })), securityFindings: [],
      }));
    review(`${scoped ? 'pr' : 'review'}-${pr}-${head.slice(0, 12)}.json`, at, mustFix);
    const all = [...mustFix];
    if (scoped) {
      const delta = scopedReviewFile('delta', pr, head);
      const first = ['Lost retry', 'Missing acknowledgement'];
      const second = ['Wrong owner', 'Expired lease', 'Missing handoff'];
      review(delta, '2026-12-20T01:00:10Z', first);
      review(delta.replace('.json', '.00000000-0000-4000-8000-000000000001.json'), '2026-12-20T01:00:20Z', second);
      all.push(...first, ...second);
    }
    const approvedBy = loadReviewHoldPolicy().opCoreScope!.approvedByMarker;
    const stamp = (headCommit: string, texts = all, time = '2026-12-20T01:01:00Z') =>
      writeFileSync(join(dir, opCoreWaiverFile(pr, headCommit)), JSON.stringify({
        pr, headCommit, waiver: { by: 'OP', approvedBy, scope: OP_CORE_SCOPE, at: time,
          dispositions: texts.map((must, i) => ({ finding: i + 1, must,
            disposition: 'reviewer-error', evidence: 'The replay contradicts this finding' })) },
      }));
    const attempt = () => {
      try {
        const out = submit(store, kinds, { kind: 'pregate-light', by: 'OP', params: { pr: String(pr), head } }, Date.now());
        return out.reused ? 'reused' : out.job.status;
      } catch (e) { return (e as Error).message; }
    };
    const missing = attempt();
    stamp(head.slice(0, 12) + 'b'.repeat(28));
    const other = attempt();
    stamp(head, all.slice(0, -1));
    const partial = attempt();
    let fullOnly;
    if (scoped) {
      stamp(head, mustFix);
      fullOnly = attempt();
    }
    stamp(head, [...all.slice(0, -1), all[0]!]);
    const duplicate = attempt();
    stamp(head, all, scoped ? '2026-12-20T01:00:15Z' : at);
    const stale = attempt();
    stamp(head);
    const saved = opCoreWaiverMutation.off;
    let mutation;
    try { opCoreWaiverMutation.off = true; mutation = attempt(); }
    finally { opCoreWaiverMutation.off = saved; }
    const allowed = attempt();
    const results = { missing, other, partial, fullOnly, duplicate, stale, mutation, allowed };
    ctx.recorder.event('pregate-waiver', results);
    if (allowed !== 'queued' || [missing, other, partial, duplicate, stale, mutation, ...(scoped ? [fullOnly] : [])].some(
      r => r !== `review-must-open: PR #${pr} head ${head} review FAIL must 3`)) {
      return { ok: false, reason: 'Unexpected pregate waiver decision', diff: JSON.stringify(results) };
    }
    return { ok: true };
  },
});

export const simWorldScenarios = [scenario(false), scenario(true)];
