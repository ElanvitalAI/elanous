// JUDGE-UP-NO-SCENE-0-4-23 — reproduce no-scene on JUDGE-SIGN-ORDER-REASON-CODE via judge-butler/body.ts and verify
// the real mail/JUDGE-SIGN-ORDER-REASON-CODE producer prevents recurrence while retaining the sign check.
import { mkdtempSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { BUTLER_SEAT, fileMemory } from '../../../judge-butler/memory.js';
import { loadJudgeStandards } from '../../../kit/judge-standards/index.js';
import { refusalCode, signOrders } from '../../../kit/judge-standards/sign-orders.js';
import { assessSimEvidence, loadSimEvidencePolicy, readSimSummaries } from '../../../kit/requirement-judge/sim-evidence.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { runSimWorlds } from '../kernel.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const TARGET_CELL = 'JUDGE-SIGN-ORDER-REASON-CODE';
const TARGET_SCENE = 'JUDGE-SIGN-ORDER-REASON-CODE';
const TARGET_MODULE = 'src/ux-sim/sim-world/mail/judge-sign-order-reason-code.ts';
const WORLDS = resolve(import.meta.dir, '../../worlds');
const REPO_ROOT = resolve(import.meta.dir, '../../../..');

const checkoutSourceAt = (_head: string, path: string): string | null => {
  try { return readFileSync(resolve(REPO_ROOT, path), 'utf8'); } catch { return null; }
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-UP-NO-SCENE-0-4-23',
  title: 'Prevent repeated judge no-scene refusals on JUDGE-SIGN-ORDER-REASON-CODE',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'no-scene-'));
    const previous = getElanousConfigDirOverride();
    const source = getElanousConfigDirOverrideSource();
    setElanousConfigDir(root);
    const store = openMsgStore(join(root, 'mail.sqlite'));
    try {
      const version = '9.9.9';
      const head = 'ab'.repeat(20);
      const pr = 48481;
      const memory = fileMemory(root);
      const policies = parse(readFileSync(join(REPO_ROOT, 'graphs/loop-agents/judge-butler/agent.yaml'), 'utf8')).policies;
      const standards = loadJudgeStandards();
      const cells = new Map<string, CellIn>([[
        TARGET_CELL,
        {
          id: TARGET_CELL,
          title: 'Make judge sign requests coded orders',
          status: 'yellow',
          owner: 'SIM-H-01',
          evidence: `#${pr} merged`,
          doneCriterion: `mail/${TARGET_SCENE} green`,
        },
      ]]);
      const facts = new Map<number, PrFacts>([[
        pr,
        {
          pr,
          merged: true,
          landedHead: head,
          files: [TARGET_MODULE],
          securityFindings: [],
          binding: { declared: [TARGET_CELL], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
          receipt: { head, dir: `PREGATE-GREEN/${pr}-${head.slice(0, 12)}-sim`, focusedFiles: 1, focused: { pass: 1, fail: 0 }, grade: 'L2', focusedExit: 0 },
        },
      ]]);

      let signedCount = 0;
      const makePorts = (summaries: ReturnType<typeof readSimSummaries>, simSourceAt: ButlerPorts['simSourceAt']): ButlerPorts => ({
        memory,
        signOrders: signOrders(store, BUTLER_SEAT),
        merged: new Set([pr]),
        readCell: id => cells.get(id) ?? null,
        freshFacts: c => new Map([...facts].filter(([p]) => c.evidence === `#${p} merged`)),
        sign: () => { signedCount++; },
        expireHolds: () => [],
        post: () => null,
        answerHand: () => null,
        escalateHand: () => null,
        simSummaries: () => summaries,
        simSourceAt,
      });

      const tick = (ports: ButlerPorts, nowMs: number) =>
        withPolicies(policies, () =>
          runTick(
            { version, now: new Date(nowMs), cells: [...cells.values()], prFacts: facts, blocks: [], holds: [], hands: [] },
            ports,
          ));

      // 1. Reproduce code:no-scene on JUDGE-SIGN-ORDER-REASON-CODE when no producer receipts exist.
      const orderBefore = store.post({
        from: 'OP',
        to: BUTLER_SEAT,
        kind: 'request',
        body: `Sign cell:${TARGET_CELL}`,
        refs: ['act:judge-sign', `cell:${TARGET_CELL}`],
      });
      const baseNow = Date.now();
      const reportBefore = await tick(makePorts([], checkoutSourceAt), baseNow);
      const receiptBefore = store.listReceipts({ messageId: orderBefore.id }).find(r => r.state === 'rejected' && r.source === 'loop-agent');
      const simInput = {
        cellId: TARGET_CELL,
        criterion: `mail/${TARGET_SCENE} green`,
        e4Line: null,
        requiredScenes: [`mail/${TARGET_SCENE}`],
        prs: [{ pr, head, files: [TARGET_MODULE] }],
      };
      const policy = { ...loadSimEvidencePolicy(), roots: [ctx.universeRoot] };
      const missingBefore = assessSimEvidence(simInput, { summaries: [], policy, sourceAt: checkoutSourceAt });
      const missingCode = missingBefore.need === 'missing' ? refusalCode(standards.signRefusal, missingBefore.why) : null;
      ctx.recorder.event('judge.reproduce-no-scene', {
        receiptReason: receiptBefore?.reason ?? null,
        missingCode,
        refused: reportBefore.signRefused.map(r => r.cell),
      });
      if (receiptBefore?.reason !== `code:no-scene ${TARGET_CELL}` || missingCode !== 'no-scene') {
        return simWorldFailure(
          JSON.stringify({ receiptBefore, missingBefore, refused: reportBefore.signRefused }),
          'Expected code:no-scene refusal on JUDGE-SIGN-ORDER-REASON-CODE before producer receipts',
        );
      }

      // 2. Run the real upstream producer (mail/JUDGE-SIGN-ORDER-REASON-CODE) for 5 seeds × both engines.
      for (let seed = 1; seed <= 5; seed++) {
        const result = await runSimWorlds({
          worldId: 'mail',
          stateRoot: ctx.universeRoot,
          runId: `${pr}-${head.slice(0, 12)}-s${seed}-${TARGET_SCENE}`,
          seed,
          engine: 'both',
          only: TARGET_SCENE,
          isolate: 'inline',
          packRoot: WORLDS,
          expectFile: join(WORLDS, 'sim-world-expect.json'),
          expectBaseFile: null,
        });
        if (result.scenarios.length !== 2 || result.scenarios.some(r => r.actual !== 'pass' || r.verdict !== 'pass')) {
          return simWorldFailure(JSON.stringify(result.scenarios), 'Producer mail/JUDGE-SIGN-ORDER-REASON-CODE must pass on both engines');
        }
      }

      const summaries = readSimSummaries(policy);
      const metAfter = assessSimEvidence(simInput, { summaries, policy, sourceAt: checkoutSourceAt });
      ctx.recorder.event('judge.producer-met', { need: metAfter.need, note: metAfter.need === 'met' ? metAfter.note : null });
      if (metAfter.need !== 'met' || metAfter.note !== `sim ${TARGET_SCENE} 시드 5·graph+legacy·regression 0`) {
        return simWorldFailure(JSON.stringify(metAfter), 'Expected judge to accept 5-seed receipts from mail/JUDGE-SIGN-ORDER-REASON-CODE');
      }

      const orderAfter = store.post({
        from: 'OP',
        to: BUTLER_SEAT,
        kind: 'request',
        body: `Sign cell:${TARGET_CELL} after producer`,
        refs: ['act:judge-sign', `cell:${TARGET_CELL}`, `head:${head}`],
      });
      const reportAfter = await tick(makePorts(summaries, checkoutSourceAt), baseNow + 60_000);
      const receiptAfter = store.listReceipts({ messageId: orderAfter.id }).find(r => r.state === 'rejected' && r.source === 'loop-agent');
      ctx.recorder.event('judge.after-producer', {
        refused: reportAfter.signRefused.map(r => r.cell),
        receiptAfter: receiptAfter?.reason ?? null,
        signedCount,
      });
      if (reportAfter.signRefused.some(r => r.cell === TARGET_CELL) || receiptAfter?.reason?.startsWith('code:no-scene')) {
        return simWorldFailure(
          JSON.stringify({ refused: reportAfter.signRefused, receiptAfter }),
          'Expected no code:no-scene refusal after producer receipts are delivered',
        );
      }

      // 3. Retain the sign check: missing/unreadable source at the receipt head must still refuse signing.
      const unreadable = assessSimEvidence(simInput, { summaries, policy, sourceAt: () => null });
      const signedBeforeCheck = signedCount;
      const orderUnreadable = store.post({
        from: 'OP',
        to: BUTLER_SEAT,
        kind: 'request',
        body: `Sign cell:${TARGET_CELL} unreadable source`,
        refs: ['act:judge-sign', `cell:${TARGET_CELL}`, 'evidence:unreadable'],
      });
      const reportUnreadable = await tick(makePorts(summaries, () => null), baseNow + 120_000);
      const receiptUnreadable = store.listReceipts({ messageId: orderUnreadable.id }).find(r => r.state === 'rejected' && r.source === 'loop-agent');
      ctx.recorder.event('judge.sign-check-retained', {
        unreadableNeed: unreadable.need,
        signedDelta: signedCount - signedBeforeCheck,
        refused: reportUnreadable.signRefused.map(r => r.cell),
        receiptUnreadable: receiptUnreadable?.reason ?? null,
      });
      if (unreadable.need !== 'missing' || signedCount !== signedBeforeCheck || !reportUnreadable.signRefused.some(r => r.cell === TARGET_CELL)) {
        return simWorldFailure(
          JSON.stringify({ unreadable, signedCount, signedBeforeCheck, refused: reportUnreadable.signRefused }),
          'Expected missing/unreadable source to still block signing',
        );
      }

      return { ok: true };
    } finally {
      store.close();
      if (previous) setElanousConfigDir(previous, source);
      else resetElanousConfigDir();
    }
  },
}];
