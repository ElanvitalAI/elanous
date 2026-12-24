import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Hold } from '../../../hold-ledger/hold-ledger.js';
import { runTick, type ButlerPorts, type ButlerView } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { createFileCapsuleSignSink } from '../../../kit/loop-scale-out/capsule-executor.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { gateOpenPrHeads, judgeQueueItems, scaleDispatchAndExecute } from '../../../loop-agent/v3/scale-dispatch.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const T0 = Date.parse('2026-12-24T05:53:00.000Z');
const HOUR = 3_600_000;
const headOf = (pr: number) => pr.toString(16).padStart(40, 'a');
const FILE_RUN = 'bun test src/judge-butler/judge-door-guard.sim.test.ts';

/** 출처: 12-24 14:53 KST — of 761 rows given to the judge's workers 737 carried a landed pull request and were dropped by the gate that
 *  keeps only open ones; the other 24 ran after every install (285 runs, 4.9 server hours in 6 h) and could not change their verdict. */
export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'JUDGE-WORKERS-RUN-WHAT-IS-OPEN', title: 'The judge workers run the evidence a landed or held cell still lacks, once, and nothing that cannot count',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'judge-workers'); mkdirSync(root, { recursive: true });
    const agent = lintAgentDir(join(REPO, 'graphs/loop-agents/judge-butler'), { triggersDir: join(REPO, 'graphs/triggers') }).compiled;
    if (!agent?.scale) return { ok: false, diff: 'no scale policy' };
    const facts = new Map<number, PrFacts>(), cells: CellIn[] = [];
    const add = (id: string, pr: number, o: { owner?: string; pass?: boolean; evidence?: string; command?: string } = {}) => {
      facts.set(pr, { pr, merged: true, landedHead: headOf(pr), receipt: { head: headOf(pr), dir: `/sim/PREGATE-RED/${pr}-run1`, focusedFiles: 1,
        focused: { pass: 5, fail: o.pass ? 0 : 1 }, focusedExit: o.pass ? 0 : 1, focusedList: ['src/a.test.ts'], grade: 'L2' }, files: ['src/a.ts'], securityFindings: [],
        binding: { declared: [o.owner ?? id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, reviewCoreClear: true } as unknown as PrFacts);
      cells.push({ id, title: id, status: 'yellow', owner: 'OP', evidence: [`#${pr}`, o.evidence ?? ''].join('\n').trim(), updatedAt: new Date(T0 - HOUR).toISOString(), updatedBy: 'OP',
        doneCriterion: 'The result is confirmed', doneProof: { kind: 'command', command: o.command ?? FILE_RUN } } as CellIn);
    };
    add('LANDED-NO-RUN', 101);
    add('HELD-NO-RUN', 102, { pass: true });
    add('ANOTHER-CELLS-PR', 103, { owner: 'SOMEONE-ELSE' });
    add('HAS-ITS-RUN', 104, { evidence: `E4 test 층 — ${FILE_RUN} · 칸 HAS-ITS-RUN · runId r1 · rc 0` });
    add('SCENE-MAIN-LACKS', 105, { command: 'eln sim run judge/NO-SUCH-SCENE' });
    add('SCENE-MAIN-HAS', 106, { command: 'eln sim run judge/JUDGE-LANDED-CELL-EVIDENCE-PROOF' });
    const hold = { id: 'H-1', owner: 'OP', cells: ['HELD-NO-RUN'], reason: 'Only the signature waits', unlock: 'OP says go', at: new Date(T0).toISOString(), by: 'OP',
      expiresAt: new Date(T0 + 10 * HOUR).toISOString(), state: 'active' } as unknown as Hold;
    const signed: string[] = [], ran: string[] = [];
    const memory = fileMemory(root);
    const registry = new WorkerRegistryStore(join(root, 'workers.sqlite'), () => new Date(T0));
    try {
      // `installed` = the build the round runs from: it moves with every install, a landed head does not.
      const round = async (at: number, installed: string) => {
        const ports = { memory, merged: new Set(facts.keys()), clockMs: () => at, readCell: (id: string) => cells.find(c => c.id === id) ?? null, sign: (id: string) => { signed.push(id); },
          freshFacts: () => facts, expireHolds: () => [], answerHand: () => null, escalateHand: () => null, post: () => 1 } as unknown as ButlerPorts;
        const view: ButlerView = { now: new Date(at), version: '0.4.25', cells, prFacts: facts, holds: [hold], blocks: [], hands: [], signDeadlineMs: at + HOUR };
        const report = await withPolicies(agent.policies, () => runTick(view, ports));
        // Pull request 999 is the only open one: none of these cells' is.
        const items = gateOpenPrHeads(judgeQueueItems(report, at, 120_000, installed), new Map([[999, headOf(999)]])).kept;
        await scaleDispatchAndExecute({ agent, registry, nowMs: at, incoming: () => items, hosts: () => [{ name: 'sim-host', freeSlots: 8, healthy: true }],
          budgetGate: { authorize: () => ({ ok: true }) }, supplyLanes: () => null, kindCaps: () => ({}), postCard: () => {}, reconcile: true, now: () => at,
          ledgerPath: join(root, 'receipts.jsonl'), signSink: createFileCapsuleSignSink({ signerId: 'SIM-JUDGE', stateRoot: root, agentId: agent.id }),
          runner: { run: async ({ lease, invocation }) => {
            ran.push(`${lease.item.cell} ${invocation.args.includes('evidence') ? 'evidence' : 'pull-request'}`);
            return { ok: true, exitCode: 0, summary: '5 pass 0 fail' };
          } } });
      };
      // An install before every round, and enough rounds for every run the queue may still hold.
      for (let n = 0; n < 8; n++) await round(T0 + n * HOUR, String(n).repeat(40));
      ctx.recorder.event('judge.workers', { ran, signed });
      const bad = (why: string) => ({ ok: false as const, diff: `${why}: ${JSON.stringify({ ran, signed })}` });
      if ([...ran].sort().join() !== 'HELD-NO-RUN evidence,LANDED-NO-RUN evidence,SCENE-MAIN-HAS evidence') return bad('each run that can count, once');
      if (signed.includes('HELD-NO-RUN')) return bad('a held cell was signed');
      return { ok: true };
    } finally { registry.close(); }
  },
}];
