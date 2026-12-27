// Synthetic landed PRs exercise the real judge tick; external facts and the brain are fake.
// This does not assert that the historical roster's evidence or next-round loading is correct.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runTick, type ButlerPorts, type ButlerView } from '../../../judge-butler/body.js';
import type { PrFacts } from '../../../judge-butler/done-when.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { addItem, listChecklist, setItem } from '../../../release-loop/checklist.js';
import { setSchedule } from '../../../release-loop/release-schedule.js';
import { tickChecklist } from '../../../kit/judge-queue/checklist.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { observeCoordinatorOrgan, prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import { classifyBoardRequirements, decomposeDoneCriterion } from '../../../kit/requirement-judge/index.js';
import { loadFleetConductorPolicy, runConductorNode, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { home, json } from '../../../kit/supply-refill/depth.js';
import { rosterNode } from '../../../kit/supply-refill/roster.js';
import { simCellContract } from '../fleet/cell-contract.js';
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

    // 1. Inject synthetic msg:438004 through the real TC organ mail intake entry point.
    const organRoot = join(ctx.universeRoot, 'organ-state');
    const msg438004 = {
      id: 438004,
      from: 'OP',
      to: 'TC',
      kind: 'request',
      at: '2026-12-19T00:55:00.000Z',
      body: '[OP · 기한 13:00] 로스터 0.4.20: 지난 6h 착지 47 중 로스터 칸 19(MUST 7: HOST-READINESS-GATE·GATE-HOSTS-EFFECTIVE-TAGS·IDLE-PROBE-8S-TIMEOUT·SEAT-AUTOPILOT-DEFAULT-OFF·SEAT-GOAL-CONTINUE-SWITCH·SEAT-MAIL-WAKE-CROWN-COS-ONLY·ELAN-CONTEXT-RECEPTOR)가 착지했는데 체크리스트 150칸 전부 yellow. 착지→done 갱신(증명 장면 판정) 경로 원인 확인·수리 → 로스터 소진·다음 판 당겨오기가 돌게. 칸 ROSTER-LANDED-NOT-DONE.',
    };
    const organReplies: Array<{ to: string; from: string; body: string }> = [];
    const obs = await observeCoordinatorOrgan({
      stateRoot: organRoot,
      agentId: 'tc-super-agent',
      now: new Date('2026-12-19T01:00:00.000Z'),
      mail: {
        unread: (to, max) => (to === 'TC' ? [msg438004].slice(0, max) : []),
        reply: (to, from, body) => { organReplies.push({ to, from, body }); },
        ack: () => {},
        fileGoal: (cell) => cell,
        cosCard: () => true,
      },
      stageFacts: () => ({ facts: { lands_per_hour: 50, open_prs: 5 }, ageMin: 1 }),
      stageTargets: () => ({ lands_per_hour: 30, open_prs: 20 }),
      subTicks: () => ({}),
    });
    const intakeRows = readRx(prescriptionsPath(organRoot, 'tc'));
    if (!obs.mail?.rows?.includes('tc:mail#438004') || !intakeRows.some(r => r.id === 'tc:mail#438004') || !organReplies.some(r => r.to === 'OP')) {
      return { ok: false, diff: `expected msg:438004 intake in TC organ ledger and OP reply; rows=${JSON.stringify(obs.mail?.rows ?? [])} replies=${organReplies.length}` };
    }

    // 2. Check qualifying and nonqualifying evidence through the actual decision path (decomposeDoneCriterion + classifyBoardRequirements).
    const decisionRoot = join(ctx.universeRoot, 'decision-board');
    setElanousConfigDir(decisionRoot);
    const conductorDir = join(decisionRoot, 'loop-agents/fleet-conductor');
    mkdirSync(conductorDir, { recursive: true });
    writeFileSync(join(conductorDir, 'ledger.json'), '{"goals":{},"batches":{},"pregates":{}}');

    const qHead = 'aa'.repeat(20);
    const nqHead = 'bb'.repeat(20);
    const decisionFacts = new Map<number, PrFacts>([
      [48113, {
        pr: 48113, merged: true, landedHead: qHead, files: ['src/f48113.ts', 'src/f48113.test.ts'], securityFindings: [],
        binding: { declared: ['QUALIFYING-CELL'], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
        receipt: { head: qHead, dir: `PREGATE-GREEN/48113-${qHead.slice(0, 12)}-simhost`, focusedFiles: 1, focused: { pass: 9, fail: 0 }, grade: 'L2', focusedExit: 0 },
      }],
      [48999, {
        pr: 48999, merged: true, landedHead: nqHead, files: ['src/storage/ledger.ts', 'src/storage/ledger.test.ts'], securityFindings: [],
        binding: { declared: ['NONQUALIFYING-CELL'], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
        receipt: { head: nqHead, dir: `PREGATE-GREEN/48999-${nqHead.slice(0, 12)}-simhost`, focusedFiles: 1, focused: { pass: 9, fail: 0 }, grade: 'L2', focusedExit: 0 },
      }],
    ]);
    addItem('0.4.20', { id: 'QUALIFYING-CELL', title: 'Qualifying cell', owner: 'TC', doneCriterion: 'focused tests pass on the landed head' });
    setItem('0.4.20', 'QUALIFYING-CELL', { evidence: '#48113 merged' }, 'TC');
    addItem('0.4.20', { id: 'NONQUALIFYING-CELL', title: 'Nonqualifying cell', owner: 'TC', doneCriterion: 'focused tests pass on the landed head and migration receipt is attached' });
    setItem('0.4.20', 'NONQUALIFYING-CELL', { evidence: '#48999 merged' }, 'TC');

    const fakeModel = async (prompt: string): Promise<string> => {
      if (prompt.startsWith('Split the criterion semantically')) {
        const criterion = JSON.parse(prompt.split('Criterion: ')[1]!) as string;
        return JSON.stringify({ segments: [{ text: criterion, classification: 'must' }] });
      }
      if (prompt.startsWith('Independently audit this decomposition')) {
        return JSON.stringify({ approved: true, reason: 'full criterion preserved' });
      }
      const inputJson = prompt.slice(prompt.indexOf('Input: ') + 'Input: '.length);
      const input = JSON.parse(inputJson) as { requirements: Array<{ id: string; text: string; classification?: 'must' | 'edge' }>; evidence: Array<{ id: string; text: string }> };
      const focusedReceipt = input.evidence.find(e => e.text.includes('PREGATE-GREEN'));
      const migrationReceipt = input.evidence.find(e => e.text.includes('migration receipt'));
      return JSON.stringify({
        requirements: input.requirements.map(req => {
          const needsMigration = req.text.includes('migration receipt');
          const fulfilled = !!focusedReceipt && (!needsMigration || !!migrationReceipt);
          const evidenceIds = [focusedReceipt?.id, ...(needsMigration ? [migrationReceipt?.id] : [])].filter((id): id is string => !!id);
          return fulfilled
            ? { id: req.id, classification: req.classification ?? 'must', fulfilled: true, evidenceIds, reason: 'focused receipt verified', gap: 'none', clause: '' }
            : { id: req.id, classification: req.classification ?? 'must', fulfilled: false, evidenceIds, reason: focusedReceipt ? 'migration receipt missing from evidence' : 'focused receipt missing from evidence', gap: 'contradicted', clause: focusedReceipt ? 'migration receipt is attached' : 'focused receipt is attached' };
        }),
      });
    };

    const decisionBoard = tickChecklist('0.4.20');
    const decisionPorts: ButlerPorts = {
      memory: fileMemory(join(ctx.universeRoot, 'decision-state')),
      merged: new Set(decisionFacts.keys()),
      clockMs: () => Date.parse('2026-12-19T01:00:00.000Z'),
      sign: decisionBoard.sign,
      readCell: decisionBoard.reader(item => item),
      freshFacts: c => new Map([...decisionFacts].filter(([pr]) => (c.evidence ?? '').includes(`#${pr}`))),
      decomposeCriterion: (cellId, criterion) => decomposeDoneCriterion(cellId, criterion, { callLLM: fakeModel }),
      judgeCriterion: input => classifyBoardRequirements(input, { callLLM: fakeModel }),
      expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
    };
    const decisionTick = await runTick(
      { now: new Date('2026-12-19T01:00:00.000Z'), version: '0.4.20', cells: listChecklist('0.4.20').items, prFacts: decisionFacts, holds: [], blocks: [], hands: [], signDeadlineMs: null },
      decisionPorts,
    );
    const decisionItems = listChecklist('0.4.20').items;
    const qualifyingStatus = decisionItems.find(c => c.id === 'QUALIFYING-CELL')?.status;
    const nonqualifyingStatus = decisionItems.find(c => c.id === 'NONQUALIFYING-CELL')?.status;
    if (qualifyingStatus !== 'green' || nonqualifyingStatus !== 'yellow' || !decisionTick.signed.includes('QUALIFYING-CELL') || decisionTick.signed.includes('NONQUALIFYING-CELL')) {
      return { ok: false, diff: `expected QUALIFYING-CELL=green and NONQUALIFYING-CELL=yellow; got qualifying=${qualifyingStatus}, nonqualifying=${nonqualifyingStatus}, signed=${JSON.stringify(decisionTick.signed)}` };
    }

    // 3. Verify roster exhaustion and next-round loading (0.4.21 -> 0.4.20).
    const nowMs = Date.now();
    setSchedule('0.4.20', { cutAt: new Date(nowMs + 2 * 86_400_000).toISOString(), landBy: new Date(nowMs + 2 * 86_400_000).toISOString() }, 'TC');
    setSchedule('0.4.21', { cutAt: new Date(nowMs + 5 * 86_400_000).toISOString(), landBy: new Date(nowMs + 5 * 86_400_000).toISOString() }, 'TC');
    addItem('0.4.21', { id: 'NEXT-ROUND-CELL', title: 'Next round cell', priority: 'P0', doneCriterion: 'next round cell passes focused tests', contract: simCellContract('NEXT-ROUND-CELL') });

    const conductorPorts: ConductorPorts = {
      boards: () => ['0.4.20'],
      throughput: () => ({ lands: 0, target: 30 }),
      roster: () => [],
      boardList: () => listChecklist('0.4.20').items,
      boardSet: () => true,
      brain: async () => null,
      hosts: () => ['sim'],
      accountPin: () => ({ account: null, why: 'sim' }),
      launch: () => ({ ok: true, detail: 'ok' }),
      readBatch: () => null,
      pregateStart: () => ({ ok: true, detail: 'sim' }),
      pregatePoll: () => null,
      prView: () => null,
      prReady: () => false,
      mail: () => false,
    };
    const conductorCtx = { runId: 'exhausted', dir: conductorDir, ports: conductorPorts, policy: loadFleetConductorPolicy(), now: new Date(nowMs) };
    for (const op of ['read', 'route', 'write', 'verify', 'place', 'report']) await runConductorNode(op, conductorCtx);
    const tickSnap = json(join(home(decisionRoot), 'tick.json')) as { placeable?: number; version?: string } | null;
    if (!tickSnap || tickSnap.version !== '0.4.20' || tickSnap.placeable !== 0) {
      return { ok: false, diff: `expected exhausted 0.4.20 tick (placeable=0); got ${JSON.stringify(tickSnap)}` };
    }

    const out: Record<string, unknown> = {};
    for (const op of ['measure', 'collect', 'author', 'lint', 'add']) {
      out[op] = await rosterNode(
        { input: { vars: { stateRoot: decisionRoot } }, nodeInput: { operation: op }, outputs: out as never },
        { working: '0.4.20', scheduled: ['0.4.20', '0.4.21'] },
        async cells => { for (const cell of cells) cell.contract = simCellContract(cell.id); },
      );
    }
    const movedIntoCurrent = listChecklist('0.4.20').items.some(c => c.id === 'NEXT-ROUND-CELL');
    const stillInNext = listChecklist('0.4.21').items.some(c => c.id === 'NEXT-ROUND-CELL');
    if (!movedIntoCurrent || stillInNext) {
      return { ok: false, diff: `expected NEXT-ROUND-CELL pulled from 0.4.21 into 0.4.20; in0420=${movedIntoCurrent} in0421=${stillInNext} out=${JSON.stringify(out)}` };
    }
    return { ok: true };
    } finally { if (previous) setElanousConfigDir(previous); else resetElanousConfigDir(); }
  },
}];
