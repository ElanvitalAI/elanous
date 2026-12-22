import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runTick, type ButlerPorts, type ButlerView } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const T0 = Date.parse('2026-12-22T04:27:00.000Z');
const HOUR = 3_600_000;
const headOf = (pr: number) => pr.toString(16).padStart(40, 'a');

/** 출처: 12-22 13:27 KST — 36 «Evidence command missing» requests in a day; 18 of the 19 cells already had a landed PR (#48814 receipt
 *  «425 pass 1 fail», focused exit 0, never measured again). */
export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'JUDGE-LANDED-CELL-EVIDENCE-PROOF', title: 'A cell whose PR landed gets its red receipt measured again and no request for a command',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'landed-evidence'); mkdirSync(root, { recursive: true });
    const fact = (pr: number, id: string, focused: { pass: number; fail: number }, run: string): PrFacts => ({ pr, merged: true, landedHead: headOf(pr),
      receipt: { head: headOf(pr), dir: `/sim/PREGATE-RED/${pr}-${run}`, focusedFiles: 1, focused, focusedExit: 0, focusedList: ['src/a.test.ts'], grade: 'L2' },
      files: ['src/a.ts'], securityFindings: [], binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, reviewCoreClear: true } as unknown as PrFacts);
    const cell = (id: string, evidence: string): CellIn => ({ id, title: id, status: 'yellow', owner: 'OP', evidence, doneCriterion: 'the result is confirmed',
      updatedAt: new Date(T0 - HOUR).toISOString(), updatedBy: 'OP' });
    const cells = [cell('RED-LANDED', '#48814'), cell('OTHER-PR', '#49312')];
    const facts = new Map<number, PrFacts>([[48814, fact(48814, 'RED-LANDED', { pass: 425, fail: 1 }, 'run1')], [49312, fact(49312, 'SOMEONE-ELSE', { pass: 5, fail: 0 }, 'run1')]]);
    const policies = lintAgentDir(join(REPO, 'graphs/loop-agents/judge-butler'), { triggersDir: join(REPO, 'graphs/triggers') }).compiled?.policies ?? {};
    const mails: Array<{ key: string; to: string }> = [], jobs: Array<Record<string, string>> = [];
    const memory = fileMemory(root);
    const tick = async (at: number) => {
      const ports = { memory, merged: new Set([48814, 49312]), clockMs: () => at, readCell: (id: string) => cells.find(c => c.id === id) ?? null,
        sign: () => { throw new Error('nothing here is signable'); }, freshFacts: () => facts, expireHolds: () => [], answerHand: () => null, escalateHand: () => null,
        post: (key: string, to: string, body: string) => { if (body.startsWith('Evidence command missing')) mails.push({ key, to }); return mails.length + 1; },
        desk: { submit: (kind: string, params: Record<string, string>) => { if (kind === 'pregate-light') jobs.push(params); return { key: `${kind}-${jobs.length}`, status: 'queued', reused: false }; },
          collect: () => [] } } as unknown as ButlerPorts;
      const view: ButlerView = { now: new Date(at), version: '0.4.24', cells, prFacts: facts, holds: [], blocks: [], hands: [], signDeadlineMs: at + policies.tick_sign_min_sec! * 1000 };
      return withPolicies(policies, () => runTick(view, ports));
    };
    const first = await tick(T0), asked = jobs.length;
    await tick(T0 + 2 * HOUR);
    const sameReceipt = jobs.length;
    // Each new run that still fails is measured again until the limit; a clean one ends it.
    for (let run = 2; run <= 6; run++) { facts.set(48814, fact(48814, 'RED-LANDED', { pass: 425, fail: 1 }, `run${run}`)); await tick(T0 + run * 2 * HOUR); }
    const limited = jobs.length;
    ctx.recorder.event('judge.landed-evidence', { mails, jobs, capsule: first.capsuleEvidence });
    const bad = (why: string) => ({ ok: false as const, diff: `${why}: ${JSON.stringify({ mails, jobs, asked, sameReceipt, limited, capsule: first.capsuleEvidence })}` });
    const cellsMailed = new Set(mails.map(m => m.key.split(':')[2]));
    if (cellsMailed.has('RED-LANDED')) return bad('a landed cell was asked for a command');
    if (!cellsMailed.has('OTHER-PR')) return bad('a cell without its own landed PR was not asked');
    if (asked !== 1 || jobs[0]!.pr !== '48814' || jobs[0]!.merged !== 'true' || jobs[0]!.regate !== '48814-run1') return bad('the red receipt was not measured again');
    if (sameReceipt !== 1 || limited !== policies.receipt_remeasure_max) return bad('the re-measure limit');
    return { ok: true };
  },
}];
