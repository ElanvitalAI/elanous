// Synthetic landed PRs exercise the real judge tick; external facts and the brain are fake.
// This does not assert that the historical roster's evidence or next-round loading is correct.
import { join } from 'node:path';
import { runTick, type ButlerPorts, type ButlerView } from '../../../judge-butler/body.js';
import type { PrFacts } from '../../../judge-butler/done-when.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { addItem, listChecklist, setItem } from '../../../release-loop/checklist.js';
import { tickChecklist } from '../../../kit/judge-queue/checklist.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-438004',
  title: 'Landed cells proceed through judge evidence review',
  async run(ctx) {
    const previous = getElanousConfigDirOverride();
    setElanousConfigDir(join(ctx.universeRoot, 'board'));
    try {
    const facts = new Map<number, PrFacts>();
    // IDs and merge commits are historical; criterion, PR facts and receipts below are synthetic,
    // not a reconstruction of the unavailable historical checklist or its evidence.
    const landed = [
      ['HOST-READINESS-GATE', 48113, '3d80d40851b2dc1499c71f6a74d5564aa5b35e18'],
      ['GATE-HOSTS-EFFECTIVE-TAGS', 48120, '29253ed4a63bc377f0719fb95c153f4c61391157'],
      ['IDLE-PROBE-8S-TIMEOUT', 48133, '9d1173517b6216dea07b97eaafa339a9bfafa2a2'],
      ['SEAT-AUTOPILOT-DEFAULT-OFF', 48121, '88782f1549daaad5756e5aa6908d8be612779684'],
      ['SEAT-GOAL-CONTINUE-SWITCH', 48121, '88782f1549daaad5756e5aa6908d8be612779684'],
      ['SEAT-MAIL-WAKE-CROWN-COS-ONLY', 48121, '88782f1549daaad5756e5aa6908d8be612779684'],
      ['ELAN-CONTEXT-RECEPTOR', 48119, '037e3f5c6a6f3f75dfab5a29f25f0a01cc0ccb38'],
    ] as const;
    for (let i = 1; i <= 19; i++) {
      const [id, pr, head] = landed[i - 1] ?? [`SIM-ROSTER-${i}`, 50000 + i, i.toString(16).padStart(2, '0').repeat(20)];
      addItem('0.4.20', { id, title: id, owner: 'TC', doneCriterion: 'focused tests pass on the landed head' });
      setItem('0.4.20', id, { evidence: `#${pr} merged` }, 'TC');
      facts.set(pr, { pr, merged: true, landedHead: head, files: [`src/f${pr}.ts`, `src/f${pr}.test.ts`], securityFindings: [], binding: { declared: [...(facts.get(pr)?.binding?.declared ?? []), id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, receipt: { head, dir: `PREGATE-GREEN/${pr}-${head.slice(0, 12)}-simhost`, focusedFiles: 1, focused: { pass: 9, fail: 0 }, grade: 'L2', focusedExit: 0 } });
    }
    const board = tickChecklist('0.4.20');
    // A separate writer changing a row after the snapshot must not be overwritten.
    const stale = board.byId.get('HOST-READINESS-GATE')!;
    setItem('0.4.20', stale.id, { evidence: `${stale.evidence}\nnew evidence` }, 'TC');
    let refused = false;
    try {
      board.sign(stale.id, 'incorrect green', { title: stale.title, status: stale.status, evidence: stale.evidence ?? '', doneCriterion: stale.doneCriterion },
        { decidedBy: 'JUDGE-BUTLER', supervisedBy: 'JUD' }, write => write());
    } catch { refused = true; }
    const current = listChecklist('0.4.20').items.find(item => item.id === stale.id);
    if (!refused || current?.status !== 'yellow' || !current.evidence?.includes('new evidence'))
      return { ok: false, diff: 'stale checklist snapshot was not refused without losing evidence' };
    const freshBoard = tickChecklist('0.4.20');
    const ports: ButlerPorts = {
      memory: fileMemory(join(ctx.universeRoot, 'state')),
      merged: new Set(facts.keys()), clockMs: () => Date.parse('2026-12-19T01:00:00.000Z'),
      sign: freshBoard.sign,
      readCell: freshBoard.reader(item => item),
      freshFacts: c => new Map([...facts].filter(([pr]) => (c.evidence ?? '').includes(`#${pr}`))),
      decomposeCriterion: async (_id, text) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
      judgeCriterion: async input => ({ trusted: true, policyVersion: 'sim', requirements: input.requirements.map(q => ({ id: q.id, classification: 'must' as const, fulfilled: true, evidenceIds: [input.evidence[0]!.id], reason: 'focused receipt' })) }),
      expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
    };
    const view = (): ButlerView => ({ now: new Date('2026-12-19T01:00:00.000Z'), version: '0.4.20', cells: listChecklist('0.4.20').items, prFacts: facts, holds: [], blocks: [], hands: [], signDeadlineMs: null });
    const first = await runTick(view(), ports);
    if (first.signed.length !== 19 || listChecklist('0.4.20').items.filter(c => c.status === 'green').length !== 19)
      return { ok: false, diff: `expected 19 qualifying cells green; signed ${first.signed.length}; refused ${JSON.stringify(first.notSigned)}` };
    const second = await runTick(view(), ports);
    if (second.signed.length !== 0) return { ok: false, diff: `repeat signed ${second.signed.length}, expected 0` };
    return { ok: true };
    } finally { if (previous) setElanousConfigDir(previous); else resetElanousConfigDir(); }
  },
}];
