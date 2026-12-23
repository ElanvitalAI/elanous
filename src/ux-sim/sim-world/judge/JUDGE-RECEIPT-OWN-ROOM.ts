import { join, resolve } from 'node:path';
import { runTick, type ButlerPorts, type ButlerView } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { butlerWorld, DeskWorld, deskPort } from '../supervisors/gate-desk.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const CAP = 3;

/** 출처: judge tick 2026-12-22T21:48:05Z — 29 new and 31 repeated run requests used the cap of 60, so 346 cells that only lacked a receipt got no request. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-RECEIPT-OWN-ROOM', title: 'A tick full of run requests still asks for the receipts of landed PRs, and each kind stays within the cap',
  async run(ctx) {
    const w = new DeskWorld(() => ({ mins: 3, end: 'done' }));
    try {
      const b = butlerWorld(w, CAP + 2); // more cells with a run to ask for than the cap allows
      const prs = Array.from({ length: CAP + 2 }, (_, i) => 48001 + ctx.seed * 10 + i);
      for (const pr of prs) {
        b.cells.set(`C-${pr}`, { id: `C-${pr}`, title: `C-${pr}`, status: 'yellow', owner: 'OP', evidence: `#${pr}`, doneCriterion: 'the result is confirmed', updatedAt: '2026-12-01T09:00:00.000Z', updatedBy: 'OP' } as CellIn & { status: string; evidence: string });
        b.facts.set(pr, { pr, merged: true, landedHead: pr.toString(16).padStart(40, 'b'), receipt: null, files: ['src/a.ts'], securityFindings: [], reviewCoreClear: true,
          binding: { declared: [`C-${pr}`], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] } } as unknown as PrFacts);
      }
      const policies = lintAgentDir(join(REPO, 'graphs/loop-agents/judge-butler'), { triggersDir: join(REPO, 'graphs/triggers') }).compiled?.policies ?? {};
      const real = deskPort(w);
      let broken = true; // the desk fails on the first receipt request; the room it asked for stays free
      const desk = { ...real, submit: (...args: Parameters<typeof real.submit>) => {
        if (args[0] === 'pregate-light' && broken) { broken = false; throw new Error('the desk store is busy'); }
        return real.submit(...args);
      } };
      const tick = () => withPolicies({ ...policies, desk_submit_per_tick: CAP }, () => runTick(b.view() as ButlerView, b.ports(desk) as ButlerPorts));
      const count = () => ({ receipts: w.jobs().filter(j => j.kind === 'pregate-light').length, runs: w.jobs().filter(j => j.kind === 'e4-evidence').length });
      await tick();
      const first = count();
      w.now += 60_000;
      await tick();
      const second = count();
      ctx.recorder.event('judge.receipt-room', { first, second, prs });
      const want = JSON.stringify([{ receipts: CAP - 1, runs: CAP }, { receipts: prs.length - 1, runs: CAP + 2 }]); // one failed · the others went in, the failed one is asked again after the retry window
      const got = JSON.stringify([first, second]);
      return got === want ? { ok: true } : { ok: false, diff: `requests after tick 1 and tick 2: ${got}, expected ${want}` };
    } finally { w.cleanup(); }
  },
}];
