// SIM-WORLD memory · SESSION-REHYDRATE (0.4.2 P0).
// Drives the real seat-memory + session-rehydrate doors inside an isolated universe (LLM 0 · network 0 · manual HANDOFF 0):
//   SESSION-REHYDRATE-CONTINUITY  restart · codex<->claude model switch · seat move → 5/5 recall on first turn · 0 manual HANDOFF
//   SESSION-REHYDRATE-FAULTS      bundle read fail + retry · bundle write fail + restart check · concurrent multi-actor isolation · empty work set · symlink rejection
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { saveSeatMemory, seatMemoryDir } from '../../../seat-memory/seat-memory.js';
import {
  buildRehydrateBundleForActor, createRehydrateProcessState, loadRehydrateBundle,
  rehydrateActorFirstTurn, saveRehydrateBundle,
} from '../../../session/session-rehydrate.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

function recallScore(text: string | null, expected: {
  cell: string; pr: string; lease: string; directive: string; goal: string; verified: string; decision: string; summary: string;
}): number {
  if (!text) return 0;
  let score = 0;
  if (text.includes(expected.cell)) score += 1;
  if (text.includes(expected.pr)) score += 1;
  if (text.includes(expected.lease)) score += 1;
  if (text.includes(expected.directive)) score += 1;
  if (text.includes(expected.goal) && text.includes(expected.verified) && text.includes(expected.decision) && text.includes(expected.summary)) score += 1;
  return score;
}

async function runContinuity(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, `rehydrate-cont-s${ctx.seed}-${ctx.engine}`);
  const stateRoot = join(root, 'state');
  const memBase = join(root, 'mem');
  mkdirSync(stateRoot, { recursive: true });

  const suffix = `${ctx.seed}-${ctx.engine}`;
  const actorId = `actor-alpha-${suffix}`;
  const otherActorId = `actor-beta-${suffix}`;
  const seatA = `SEAT-A-${ctx.seed}`;
  const seatB = `SEAT-B-${ctx.seed}`;
  const now = new Date('2026-12-01T00:00:00.000Z');

  // Seed real seat-memory projection + crown directive card for actorId (no manual HANDOFF file anywhere)
  const memDir = seatMemoryDir(seatA, memBase);
  const directiveName = `crown-1201-no-manual-handoff-${suffix}`;
  const savedDirective = saveSeatMemory({
    name: directiveName,
    description: '수기 HANDOFF 금지 · 행위자 복원 묶음으로 첫 턴 자동 복원',
    type: 'feedback',
    body: '세션은 행위자의 연속이며 수기 HANDOFF 문서를 작성하지 않는다.',
  }, memDir, seatA, {
    origin: 'sim.rehydrate',
    now,
    meta: { kind: '교정', scope: 'seat', sourceEventId: `sim:${directiveName}`, reason: 'session rehydrate continuity directive' },
  });
  if (!savedDirective.ok) return fail('directive-save-failed', savedDirective.error);
  const savedFact = saveSeatMemory({
    name: `project-ledger-fact-${suffix}`,
    description: `행위자 ${actorId} 의 작업 기억 투영`,
    type: 'project',
    body: `현재 묶음 기준선 ${suffix}`,
  }, memDir, seatA, { origin: 'sim.rehydrate', now });
  if (!savedFact.ok) return fail('fact-save-failed', savedFact.error);

  const expected = {
    cell: `CELL-CONT-${suffix}`,
    pr: `#49${ctx.seed}01`,
    lease: `lease-${suffix}`,
    directive: directiveName,
    goal: `목표-${suffix}: 재기동과 모델 교체 후 무손실 연속`,
    verified: `확인-${suffix}: focused 12/12 pass`,
    decision: `결정-${suffix}: 착지 레인 선택 대기`,
    summary: `요약-${suffix}: 핵심 구현 완료 후 검증 단계 진입`,
  };

  // Save a second actor's bundle to prove zero cross-actor contamination
  const otherSaved = saveRehydrateBundle(otherActorId, {
    seat: `SEAT-OTHER-${ctx.seed}`,
    provider: 'codex',
    model: 'codex-runtime',
    projection: { memoryIndexLines: [`- [other-mem-${suffix}]`], directives: [`crown-other-secret-${suffix}`] },
    workSet: { cells: [{ kind: 'cell', id: `CELL-OTHER-${suffix}` }], prs: [{ kind: 'pr', id: `#99${ctx.seed}99` }], leases: [] },
    summary: { goal: `OTHER-GOAL-${suffix}`, lastVerifiedState: 'other', pendingDecisions: [], conversationSummary: 'other' },
  }, { stateRoot, now: () => now });
  if (!otherSaved.ok) return fail('other-save-failed', otherSaved.error ?? 'unknown');

  // Build and save primary actor bundle from real seat-memory + workSet + summary
  const saved = buildRehydrateBundleForActor(actorId, {
    seat: seatA,
    provider: 'codex',
    model: 'codex-runtime',
    seatMemoryDir: memDir,
    workSet: {
      cells: [{ kind: 'cell', id: expected.cell, status: 'yellow', title: '연속 복원 대상 칸' }],
      prs: [{ kind: 'pr', id: expected.pr, status: 'OPEN', detail: 'PREGATE-GREEN' }],
      leases: [{ kind: 'lease', id: expected.lease, detail: `writer=${actorId}` }],
    },
    summary: {
      goal: expected.goal,
      lastVerifiedState: expected.verified,
      pendingDecisions: [expected.decision],
      conversationSummary: expected.summary,
    },
  }, { stateRoot, now: () => now });
  if (!saved.ok || !saved.bundle || saved.bundle.manualHandoffUsed !== false) {
    return fail('save-failed', JSON.stringify(saved));
  }
  if (existsSync(join(root, 'HANDOFF.md'))) return fail('manual-handoff-present', 'unexpected HANDOFF.md');

  // (1) Process restart: brand new process state → first turn recalls 5/5
  const restartedProc = createRehydrateProcessState();
  const tRestart = rehydrateActorFirstTurn(
    { actorId, sessionId: `sess-restart-${suffix}`, seat: seatA, provider: 'codex', model: 'codex-runtime' },
    { stateRoot, processState: restartedProc, now: () => now },
  );
  const sRestart = recallScore(tRestart.text, expected);
  if (!tRestart.ok || !tRestart.injected || tRestart.transition !== 'restart' || sRestart !== 5) {
    return fail('restart-recall-short', `score=${sRestart}/5 transition=${tRestart.transition} text=${tRestart.text}`);
  }
  if (tRestart.text?.includes(`CELL-OTHER-${suffix}`) || tRestart.text?.includes(`crown-other-secret-${suffix}`)) {
    return fail('cross-actor-leak-restart', tRestart.text ?? '');
  }

  // Duplicate turn on same process/model/seat does NOT re-inject
  const tSame = rehydrateActorFirstTurn(
    { actorId, sessionId: `sess-restart-${suffix}`, seat: seatA, provider: 'codex', model: 'codex-runtime' },
    { stateRoot, processState: restartedProc, now: () => now },
  );
  if (!tSame.ok || tSame.injected || tSame.transition !== 'already-injected') {
    return fail('duplicate-inject', JSON.stringify(tSame));
  }

  // (2) Model switch codex -> claude → first turn recalls 5/5
  const tToClaude = rehydrateActorFirstTurn(
    { actorId, sessionId: `sess-restart-${suffix}`, seat: seatA, provider: 'claude', model: 'claude-runtime' },
    { stateRoot, processState: restartedProc, now: () => now },
  );
  const sToClaude = recallScore(tToClaude.text, expected);
  if (!tToClaude.ok || !tToClaude.injected || tToClaude.transition !== 'model-switch' || sToClaude !== 5) {
    return fail('codex-to-claude-short', `score=${sToClaude}/5 transition=${tToClaude.transition}`);
  }

  // (3) Model switch claude -> codex → first turn recalls 5/5
  const tBackToCodex = rehydrateActorFirstTurn(
    { actorId, sessionId: `sess-back-${suffix}`, seat: seatA, provider: 'codex', model: 'codex-runtime' },
    { stateRoot, processState: restartedProc, now: () => now },
  );
  const sBack = recallScore(tBackToCodex.text, expected);
  if (!tBackToCodex.ok || !tBackToCodex.injected || tBackToCodex.transition !== 'model-switch' || sBack !== 5) {
    return fail('claude-to-codex-short', `score=${sBack}/5 transition=${tBackToCodex.transition}`);
  }

  // (4) Seat relocation SEAT-A -> SEAT-B with same actorId → first turn recalls 5/5
  const tSeatMove = rehydrateActorFirstTurn(
    { actorId, sessionId: `sess-move-${suffix}`, seat: seatB, provider: 'claude', model: 'claude-runtime' },
    { stateRoot, processState: restartedProc, now: () => now },
  );
  const sMove = recallScore(tSeatMove.text, expected);
  if (!tSeatMove.ok || !tSeatMove.injected || tSeatMove.transition !== 'seat-move' || sMove !== 5) {
    return fail('seat-move-short', `score=${sMove}/5 transition=${tSeatMove.transition}`);
  }

  ctx.recorder.event('session-rehydrate.continuity', {
    seed: ctx.seed,
    engine: ctx.engine,
    recall: { restart: sRestart, codexToClaude: sToClaude, claudeToCodex: sBack, seatMove: sMove },
    manualHandoff: 0,
  });
  return { ok: true };
}

async function runFaults(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, `rehydrate-faults-s${ctx.seed}-${ctx.engine}`);
  const stateRoot = join(root, 'state');
  mkdirSync(stateRoot, { recursive: true });
  const now = new Date('2026-12-01T00:00:00.000Z');
  const suffix = `${ctx.seed}-${ctx.engine}`;

  // Fault 1: Bundle read failure → recorded + retried → recovers on attempt 1
  const readActor = `actor-read-${suffix}`;
  const savedRead = saveRehydrateBundle(readActor, {
    projection: { memoryIndexLines: ['- [m-read]'], directives: ['crown-read-ok'] },
    workSet: { cells: [{ kind: 'cell', id: `CELL-READ-${suffix}` }], prs: [], leases: [] },
    summary: { goal: 'read-goal', lastVerifiedState: 'ok', pendingDecisions: [], conversationSummary: 'ok' },
  }, { stateRoot, now: () => now });
  if (!savedRead.ok || !savedRead.bundle) return fail('fault1-setup', savedRead.error ?? 'save failed');
  const validJson = JSON.stringify(savedRead.bundle);
  const readRes = rehydrateActorFirstTurn(
    { actorId: readActor, sessionId: 'sess-r1', provider: 'codex', model: 'codex-runtime' },
    {
      stateRoot,
      processState: createRehydrateProcessState(),
      readBundleText: (_path, attempt) => {
        if (attempt === 0) throw new Error('EIO: transient read error');
        return validJson;
      },
    },
  );
  if (!readRes.ok || !readRes.injected || !readRes.events.some((e) => e.kind === 'read-failed') || !readRes.events.some((e) => e.kind === 'read-retry')) {
    return fail('fault1-read-retry', JSON.stringify(readRes.events));
  }

  // Fault 2: Bundle write failure → failure recorded + prior valid bundle survives restart intact
  const writeActor = `actor-write-${suffix}`;
  const baseWrite = saveRehydrateBundle(writeActor, {
    projection: { memoryIndexLines: ['- [m-v1]'], directives: ['crown-v1'] },
    workSet: { cells: [{ kind: 'cell', id: `CELL-V1-${suffix}` }], prs: [], leases: [] },
    summary: { goal: 'goal-v1', lastVerifiedState: 'v1', pendingDecisions: [], conversationSummary: 'v1' },
  }, { stateRoot, now: () => now });
  if (!baseWrite.ok) return fail('fault2-setup', baseWrite.error ?? 'save failed');
  const failWrite = saveRehydrateBundle(writeActor, {
    projection: { memoryIndexLines: ['- [m-v2]'], directives: ['crown-v2'] },
    workSet: { cells: [{ kind: 'cell', id: `CELL-V2-${suffix}` }], prs: [], leases: [] },
    summary: { goal: 'goal-v2', lastVerifiedState: 'v2', pendingDecisions: [], conversationSummary: 'v2' },
  }, {
    stateRoot,
    now: () => now,
    writeAtomic: () => { throw new Error('ENOSPC: disk full'); },
  });
  if (failWrite.ok || failWrite.event.kind !== 'write-failed') {
    return fail('fault2-write-not-failed', JSON.stringify(failWrite));
  }
  const afterRestart = rehydrateActorFirstTurn(
    { actorId: writeActor, sessionId: 'sess-w2', provider: 'claude', model: 'claude-runtime' },
    { stateRoot, processState: createRehydrateProcessState() },
  );
  if (!afterRestart.ok || !afterRestart.injected || afterRestart.bundle?.generation !== 1 || !afterRestart.text?.includes(`CELL-V1-${suffix}`)) {
    return fail('fault2-post-restart-corrupted', JSON.stringify(afterRestart));
  }

  // Fault 3: Concurrent rehydration of 5 distinct actors → zero cross-actor mix-up
  const actors = [1, 2, 3, 4, 5].map((i) => `actor-conc-${i}-${suffix}`);
  for (const [i, id] of actors.entries()) {
    const s = saveRehydrateBundle(id, {
      projection: { memoryIndexLines: [`- [mem-${i}-${suffix}]`], directives: [`crown-dir-${i}-${suffix}`] },
      workSet: { cells: [{ kind: 'cell', id: `CELL-CONC-${i}-${suffix}` }], prs: [{ kind: 'pr', id: `#5${ctx.seed}0${i}` }], leases: [] },
      summary: { goal: `GOAL-CONC-${i}-${suffix}`, lastVerifiedState: `v-${i}`, pendingDecisions: [], conversationSummary: `sum-${i}` },
    }, { stateRoot, now: () => now });
    if (!s.ok) return fail('fault3-setup', `${id}: ${s.error}`);
  }
  const sharedProc = createRehydrateProcessState();
  const concurrentResults = await Promise.all(
    actors.map((id, i) => Promise.resolve().then(() => rehydrateActorFirstTurn(
      { actorId: id, sessionId: `sess-c-${i}`, provider: i % 2 === 0 ? 'codex' : 'claude', model: i % 2 === 0 ? 'codex-runtime' : 'claude-runtime' },
      { stateRoot, processState: sharedProc },
    ))),
  );
  for (const [i, res] of concurrentResults.entries()) {
    if (!res.ok || !res.injected || !res.text?.includes(`CELL-CONC-${i}-${suffix}`) || !res.text?.includes(`GOAL-CONC-${i}-${suffix}`)) {
      return fail('fault3-missing-own', `actor=${actors[i]} res=${JSON.stringify(res)}`);
    }
    for (let j = 0; j < actors.length; j += 1) {
      if (j !== i && res.text?.includes(`CELL-CONC-${j}-${suffix}`)) {
        return fail('fault3-cross-actor-mix', `actor=${actors[i]} leaked=${j}`);
      }
    }
  }

  // Fault 4: Empty work set → first turn explicitly records empty work set while preserving projection & summary
  const emptyActor = `actor-empty-${suffix}`;
  const savedEmpty = saveRehydrateBundle(emptyActor, {
    projection: { memoryIndexLines: [`- [mem-empty-${suffix}]`], directives: [`crown-empty-${suffix}`] },
    workSet: { cells: [], prs: [], leases: [] },
    summary: { goal: `GOAL-EMPTY-${suffix}`, lastVerifiedState: 'idle', pendingDecisions: ['다음 칸 집기'], conversationSummary: '작업 완료 후 대기' },
  }, { stateRoot, now: () => now });
  if (!savedEmpty.ok) return fail('fault4-setup', savedEmpty.error ?? 'save failed');
  const emptyRes = rehydrateActorFirstTurn(
    { actorId: emptyActor, sessionId: 'sess-empty', provider: 'claude', model: 'claude-runtime' },
    { stateRoot, processState: createRehydrateProcessState() },
  );
  if (
    !emptyRes.ok || !emptyRes.injected || emptyRes.emptyWorkSet !== true
    || !emptyRes.events.some((e) => e.kind === 'empty-workset')
    || !emptyRes.text?.includes('빈 작업 집합')
    || !emptyRes.text?.includes(`GOAL-EMPTY-${suffix}`)
    || !emptyRes.text?.includes(`crown-empty-${suffix}`)
  ) {
    return fail('fault4-empty-workset', JSON.stringify(emptyRes));
  }

  // Security boundary: symlink target rejected on load
  const outsideFile = join(root, 'outside.json');
  writeFileSync(outsideFile, validJson, 'utf8');
  const linkActor = `actor-link-${suffix}`;
  symlinkSync(outsideFile, join(stateRoot, 'session-rehydrate', `${linkActor}.json`));
  const linkLoad = loadRehydrateBundle(linkActor, { stateRoot });
  if (linkLoad.ok) return fail('fault5-symlink-allowed', JSON.stringify(linkLoad));

  ctx.recorder.event('session-rehydrate.faults', { seed: ctx.seed, engine: ctx.engine, checked: 5 });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SESSION-REHYDRATE-CONTINUITY',
    title: 'actor bundle restores projection, cells, PRs, leases, directives, and summary 5/5 across restart, codex<->claude switch, and seat move with 0 manual HANDOFF',
    run: runContinuity,
  },
  {
    id: 'SESSION-REHYDRATE-FAULTS',
    title: 'read failure + retry, write failure + restart integrity, concurrent multi-actor isolation, empty work set, and symlink boundary all pass',
    run: runFaults,
  },
];
