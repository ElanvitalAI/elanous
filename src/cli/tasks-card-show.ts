import { contractFromDocument, settledFromContract } from '../kit/goal-contract/index.js';
import { debug } from '../debug/log.js';
import { cardPrNumber, LIVE_MOVE_HISTORY_EVENT, LIVE_MOVE_RESULT_EVENT, nextMoveFor, readTaskAgentState, readTaskCard, shellQuote, taskAgentStatePath as taskStatePathDefault, taskCardLabelContext, type TaskCard } from '../task-agent/task-hand.js';
import { RUN_TAG_KEYS, runIdentityFieldText, runPriorityClass } from '../task-agent/run-identity.js';
import { recycleStalledLaunches, runLedgerReasonCodeFor, taLaunchLine, type TaRecycleOutcome } from '../task-agent/launch-result-loop.js';
import { readCardSalvageBranch, refreshCardRunBinding } from '../task-agent/card-evidence.js';
import { captureReviewResults } from '../task-agent/review-result-capture.js';
import type { TasksCliDeps } from './tasks-cli.js';
import { registerTaskAgentSink } from './tasks-read-cli.js';
import { readFileSync } from 'node:fs';
import { loadGoalAskRecords } from '../self-implement/goal-ask-store.js';

/**
 * CLI-ENTRY-LAZY — `tasks show ta-…`(TASK-AGENT 과제 카드) 상세. `tasks-read-cli.ts` 가 카드 id 일 때만 싣는다.
 */

/** HARNESS-PARENT-ON-MSB1 — 카드가 원격 부모면 그 런 원장(⊕ Pod 자식)을 HQ 거울로 당긴다. 실패는 관측만(«없음»으로 읽히지 않게). */
export async function mirrorRemoteCardLedger(cardId: string, deps: TasksCliDeps): Promise<void> {
  let card: TaskCard | undefined;
  try { card = readTaskCard(cardId, deps.taskStatePath); } catch { return; }
  if (!card?.parentHost || !card.runId) return;
  try {
    if (deps.remoteLedgerMirror) { deps.remoteLedgerMirror(card); return; }
    const { mirrorRemoteRunLedgers } = await import('../task-agent/parent-host.js');
    const { effectiveInstanceRoot } = await import('../instance/resolve.js');
    mirrorRemoteRunLedgers(card.parentHost, card.runId, effectiveInstanceRoot(), deps.cardRunEvidence?.ssh);
  } catch (error) {
    try { debug.log('task-agent', 'remote-ledger-mirror-failed', { card: cardId, host: card.parentHost.host, runId: card.runId, error: error instanceof Error ? error.message : String(error) }); } catch { /* fail-soft */ }
  }
}

function moveLine(card: TaskCard): string {
  const move = nextMoveFor(card);
  return `${move.kind}${move.command ? ` — elanous ${move.command.map(shellQuote).join(' ')}` : ''} (${move.reason})`;
}

/** TA 회수 outcome 한 줄 — skip-note 부착 상태는 stopRecorded 뿐 아니라 «카드 쓰기 결과»로 판정한다:
 * 쓰기 실패(cardWriteFailed)·재독 불명(cardWriteUnknown)인 회수는 skip-note 가 디스크에 없다/모른다 —
 * stopRecorded=true 만으로 «skip-note=칸 history» 로 오표시하지 않는다(JUD-C #129833 mustFix 1 · FU-39400 r5). */
export function taRecycleOutcomeLine(outcome: TaRecycleOutcome): string {
  // 출처: terra r5 mustFix 1 — #39574 · stopAttempted=false(잠금 획득·진입 전 오류로 stop 시도 자체가 없음)는
  // «실패» 가 아니라 «시도 안 함» 으로 구분한다. undefined(관측 없음 · spy 경로)와 true(시도했으나 실패)는 기존 «실패».
  const stopText = outcome.stopRecorded
    ? '기록됨'
    : outcome.stopAttempted === false
      ? `시도 안 함 — 재시도 대상 유지(${outcome.skipNote})`
      : `실패 — 재시도 대상 유지(${outcome.skipNote})`;
  const noteText = outcome.cardWriteUnknown
    ? 'skip-note 부착 불명 — 카드 쓰기 실패 뒤 재독 실패(다음 스윕 재조정)'
    : outcome.cardWriteFailed
      ? 'skip-note 미부착 — 카드 쓰기 실패(다음 스윕 재조정)'
      : outcome.stopRecorded ? 'skip-note=칸 history' : '마커=칸 history(회수 아님)';
  return `TA 회수: runId=${outcome.runId} · 원인=${outcome.cause} · 무진척 ${outcome.minutesStalled}분 · 정확 runId stop=${stopText} · ${noteText}`;
}

const GOAL_BODY_SUMMARY_LIMIT = 8_000;

function cardGoalEvidence(card: TaskCard, deps: TasksCliDeps): {
  goalFile: string | null; goalBody: string | null; hasTddPlan: boolean | null;
  hasBoundary: boolean | null; knowhowInjected: boolean | null;
} {
  let document: { goalFile: string; goalBody: string } | null = null;
  try {
    if (card.goalId && deps.cardGoalDocument) document = deps.cardGoalDocument(card.goalId);
    else if (card.goalId) {
      const record = loadGoalAskRecords({ goalId: card.goalId, limit: 1 })[0];
      if (record) document = { goalFile: record.goalFile, goalBody: readFileSync(record.goalFile, 'utf8') };
    }
  } catch (error) {
    try { debug.log('task-agent', 'card-goal-read-failed', { cardId: card.id, goalId: card.goalId, error: error instanceof Error ? error.message : String(error) }); } catch { /* fail-soft */ }
  }
  if (!document) return { goalFile: null, goalBody: null, hasTddPlan: null, hasBoundary: null, knowhowInjected: null };
  const body = document.goalBody;
  const hasTddPlan = /^#{1,6}\s+.*(?:TDD|test[- ]driven|테스트 주도).*$/im.test(body);
  const hasBoundary = /(?:완료 경계|완료 조건|acceptance criteria|completion boundary)/i.test(body);
  const knowhowInjected = /\[KNOWHOW-PACK\b[^\]]*\]/i.test(body);
  return {
    goalFile: document.goalFile,
    goalBody: body.length <= GOAL_BODY_SUMMARY_LIMIT ? body : `${body.slice(0, GOAL_BODY_SUMMARY_LIMIT)}… [truncated]`,
    hasTddPlan, hasBoundary, knowhowInjected,
  };
}

export function headLine(text: string): string {
  const first = text.split('\n')[0]!.trim();
  return first.length > 100 ? `${first.slice(0, 100)}…` : first;
}

/** 런 연결 한 줄 — 런 id 가 없으면 없다(옛 카드 · shadow). */
function runLinkLine(card: TaskCard): string[] {
  if (!card.runId) return [];
  const number = cardPrNumber(card);
  const url = typeof card.pr === 'object' ? card.pr.url : undefined;
  const pr = number !== undefined ? `#${number}${url ? ` ${url}` : ''}` : '-';
  return [`런: ${card.runId} · 골: ${card.goalId ?? '-'} · PR: ${pr}${card.runChildId ? ` · 자식 런: ${card.runChildId}` : ''}`];
}

/** RUN-IDENTITY-TAGS — 신분 한 줄 + Pod 라벨 한 줄(원장 정본 2줄 렌더 · 신분 없는 카드는 «미기록»으로 적고 기본값 정책을 밝힌다). */
export function cardIdentityLines(card: TaskCard): string[] {
  const identity = card.identity;
  const { labels } = taskCardLabelContext({ id: card.id });
  // 경계: Pod 에 실제로 붙는 라벨은 카드 id 하나뿐이다 — 신분 값은 Pod 라벨에 아직 안 실린다(RUN-IDENTITY-ADMIT 몫). 화면도 그렇게 말한다.
  const podLine = `Pod 라벨 ${Object.entries(labels).map(([key, value]) => `${key}=${value}`).join(' ')} (신분 값은 Pod 라벨 미탑재 — RUN-IDENTITY-ADMIT)`;
  if (!identity) return [`신분 미기록 — 원장에 identity 없음 · 승인·선점은 기본 class=${runPriorityClass(identity)} 로 읽는다`, podLine];
  // ⛔ 모르는 칸을 기본값으로 보이지 않는다 — 원장에 없는 칸은 «미기록»으로 적는다(확인된 칸만 값으로).
  const identityText = RUN_TAG_KEYS.map((key) => `${key}=${runIdentityFieldText(identity, key)}`).join(' · ');
  const originParts = [identity.origin?.checklistId, identity.origin?.version, identity.origin?.seat, identity.origin?.launcher].filter((part) => part !== undefined);
  return [
    `신분 ${identityText}${originParts.length > 0 ? ` — 출생 ${originParts.join(' · ')}` : ''}`,
    podLine,
  ];
}

async function prCardSettlement(card: TaskCard, reads: TasksCliDeps['cardSettlementReads']) {
  const pr = cardPrNumber(card);
  if (pr === undefined) return undefined;
  const land = reads ?? (await import('./land-graph-cli.js')).defaultLandDeps();
  const status = await land.prNow(pr);
  const board = card.checklistVersion && card.checklistId
    ? (await import('../release-loop/checklist.js')).listChecklist(card.checklistVersion).items.find(item => item.id === card.checklistId)
    : undefined;
  const preferred = contractFromDocument(status?.body ?? '');
  const contract = board?.contract ? { value: board.contract }
    : 'error' in preferred && preferred.missing ? contractFromDocument(card.text) : preferred;
  if ('error' in contract) return undefined;
  // The judge signs over every PR the cell cites (board evidence) — the card reads the same set, each at its own head.
  const { evidencePrRefs } = await import('../release-loop/green-triage.js');
  // Same PR set as the judge: the PRs bound on the cell's evidence; the card's own PR only when the cell cites none.
  const bound = board?.evidence ? evidencePrRefs(board.evidence) : [];
  const prs = bound.length ? bound : [pr];
  const statuses = new Map<number, NonNullable<typeof status>>(status ? [[pr, status]] : []);
  for (const other of prs) if (!statuses.has(other)) { const s = await land.prNow(other); if (s) statuses.set(other, s); }
  const unread = prs.filter(n => !statuses.has(n));
  // An unread PR state is not missing evidence — say unknown instead of naming a slot that may already be proven.
  if (unread.length) return { settled: 'unknown' as const, next: `PR state unreadable: ${unread.map(n => `#${n}`).join(', ')} — evidence not judged` };
  const { assessContractScenes, contractEvidence } = await import('../kit/requirement-judge/contract-evidence.js');
  const { contractReviewEvidence } = await import('../kit/requirement-judge/contract-review.js');
  const { gitSceneSourceAt, readSimSummaries, simSummariesInText } = await import('../kit/requirement-judge/sim-evidence.js');
  const { HQ_REPO_DIR } = await import('../release-loop/green-triage.js');
  const repo = reads?.repo ?? HQ_REPO_DIR;
  const heads = prs.map(n => ({ pr: n, head: statuses.get(n)!.head }));
  let reviewCoreClear = true, securityClear = true;
  const paths: string[] = [], focusedTests: string[] = [];
  for (const { pr: n, head } of heads) {
    const receipt = land.receipt(n, head);
    const review = contractReviewEvidence(land.stateRoot, n, head, receipt, repo);
    if (review.error) throw new Error(review.error);
    reviewCoreClear &&= !!review.reviewCoreClear;
    securityClear &&= !!review.securityClear && !land.security(n, head).length;
    paths.push(...(statuses.get(n)!.files ?? []));
    if (receipt?.focusedExit === 0 && !receipt.red) focusedTests.push(...receipt.focused);
  }
  const sim = assessContractScenes(contract.value, { cellId: card.checklistId ?? card.id, criterion: '', e4Line: null, prs: heads },
    { summaries: [...(reads?.summaries ? reads.summaries() : readSimSummaries()), ...heads.flatMap(({ pr: n }) => simSummariesInText(statuses.get(n)!.body))],
      // JUDGE-RULE-NO-INJECTED-RESULT: the scene source at each PR head (the HQ repo blob · the judge reads the same)
      sourceAt: gitSceneSourceAt(repo) });
  const { simEvidenceLine } = await import('../judge-butler/done-when.js');
  const eventReceipts = (board?.evidence && board ? board.evidence.split(/\r?\n/).flatMap(evidence => simEvidenceLine({ id: board.id, status: board.status, evidence }) ?? []) : []);
  const evidence = contractEvidence(contract.value, {
    sim, eventReceipts, paths, focusedTests, reviewCoreClear, securityClear,
  });
  const result = settledFromContract(contract.value, evidence);
  const { proofKey, proofRows, sceneRef } = await import('../kit/goal-contract/settled.js');
  const unasked = proofRows(contract.value).filter(row => sceneRef(row.proof) && evidence.passedProofs.has(proofKey(row.proof)));
  return unasked.length ? { ...result, next: `${result.next} — scene row answers not read: ${unasked.map(row => row.id).join(', ')}` } : result;
}

type CardSettlement = ReturnType<typeof settledFromContract> | { settled: 'unknown'; next: string };

function taskCardLines(card: TaskCard, settlement?: CardSettlement): string[] {
  return [
    [card.id, card.status, card.seat ?? '-', card.checklistId ?? '-', card.createdAt, card.text].join('\t'),
    ...cardIdentityLines(card),
    ...(card.targetPaths !== undefined ? [`대상 경로: ${card.targetPaths.length ? card.targetPaths.join(' · ') : '(유효한 경로 없음)'}`] : []),
    ...(card.mission ? [`미션: ${card.mission} · after: ${card.after?.length ? card.after.join(', ') : '-'}`] : []),
    ...runLinkLine(card),
    ...(card.runId ? [taLaunchLine(card)] : []), // TA-LAUNCH-RESULT-LOOP — 발사마다 관측 한 줄(runId·칸·head·단계)
    ...liveMoveLines(card),
    settlement ? `Next: ${settlement.next ?? 'Settled'}` : `다음 수: ${moveLine(card)}`,
  ];
}

/** TA-LIVE-MOVE-CARD-HISTORY — 카드 history 의 live-move 줄(실행·그림자)을 한 줄씩. 없으면 없다(옛 카드 그대로). */
function liveMoveLines(card: TaskCard): string[] {
  return (card.history ?? []).filter((item) => item.event === LIVE_MOVE_HISTORY_EVENT || item.event === LIVE_MOVE_RESULT_EVENT).map((item) => item.event === LIVE_MOVE_RESULT_EVENT ? [
    // TA-REVIEW-RESULT-CAPTURE — 회수한 리뷰 결과(또는 «결과 없음») 줄.
    `결과: ${item.at}`, `${item.kind ?? '?'}`, `PR ${item.pr !== undefined ? `#${item.pr}` : '-'}${item.head ? ` head ${item.head.slice(0, 12)}` : ''}`,
    `verdict=${item.verdict ?? '—'} reviewed=${item.reviewed ?? '—'} must-fix=${item.mustFix ?? '—'} route=${item.reviewRoute ?? '—'}`,
    `효과: ${item.effect ?? 'unknown'}`, (item.detail ?? '').replace(/\r\n|\r|\n/g, (match) => (match === '\r' ? '\\r' : '\\n')),
  ].join(' · ') : [
    `수: ${item.at}`, `${item.kind ?? '?'} ${item.executorResult ?? '?'}`, `executed=${item.executed === true} ok=${item.ok === undefined ? '—' : item.ok}`,
    `PR ${item.pr !== undefined ? `#${item.pr}` : '-'}${item.head ? ` head ${item.head.slice(0, 12)}` : ''}`,
    `효과: ${item.effect ?? 'unknown'}`, (item.detail ?? '').replace(/\r\n|\r|\n/g, (match) => (match === '\r' ? '\\r' : '\\n')),
  ].join(' · '));
}

/** 미션 카드 — 머리 한 줄 ⊕ 조각 한 줄씩(상태·다음 수·선행) ⊕ 간선 한 줄씩. */
function missionLines(mission: TaskCard, pieces: TaskCard[]): string[] {
  const edges = pieces.flatMap((piece) => (piece.after ?? []).map((before) => `간선: ${before} -> ${piece.id}`));
  return [
    [mission.id, 'mission', mission.seat ?? '-', mission.checklistId ?? '-', mission.createdAt, `조각 ${pieces.length} · 간선 ${edges.length} · 출처 ${mission.splitSource ?? '-'}`, headLine(mission.text)].join('\t'),
    ...pieces.map((piece) => [`조각: ${piece.id}`, piece.status, nextMoveFor(piece).kind, `after: ${piece.after?.length ? piece.after.join(',') : '-'}`, headLine(piece.text),
      ...(piece.runId ? [`런: ${piece.runId}${cardPrNumber(piece) !== undefined ? ` · PR #${cardPrNumber(piece)}` : ''}`] : [])].join('\t')),
    ...edges,
    ...(mission.greenProposal ? [`green 제안: ${mission.greenProposal.at} · 칸 ${mission.greenProposal.checklistId ?? '-'} · 근거 ${Object.entries(mission.greenProposal.evidence).map(([id, ref]) => `${id}=${ref}`).join(', ')}`] : []),
  ];
}

/** `tasks show <ta-…>` — 카드 ⊕ 런 근거 묶기 ⊕ 다음 수. 출력·종료 코드는 `out`·`process.exitCode` 로만 낸다. */
export async function showTaskCard(id: string, opts: { json?: boolean }, deps: TasksCliDeps, out: (line: string) => void): Promise<void> {
  await registerTaskAgentSink(deps.registerSink);
  let card: TaskCard | undefined;
  try {
    card = readTaskCard(id, deps.taskStatePath);
    // 런 id 가 있으면 원장에서 골 id · PR 을 묶는다(찾았을 때만 적는다 · 실패는 그대로 보인다).
    const bindable = card?.pieces ? card.pieces : card ? [card.id] : [];
    for (const cardId of bindable) {
      // HARNESS-PARENT-ON-MSB1: 원격 부모 런은 원장이 그 호스트에 있다 — HQ 거울로 먼저 당긴다(읽기 전용).
      await mirrorRemoteCardLedger(cardId, deps);
      // shadow 는 묶을 카드가 있을 때만 싣는다 — 없는 카드·TOX 상세 조회는 이 클러스터를 안 싣는다(CLI-ENTRY-LAZY).
      const { replayRemoteCardMoves } = await import('../task-agent/shadow.js');
      try { await replayRemoteCardMoves(cardId, deps.taskStatePath ?? taskStatePathDefault(), deps.cardRunEvidence ?? {}); } catch (error) {
        try { debug.log('task-agent', 'card-binding-replay-failed', { card: cardId, reason: error instanceof Error ? error.message : String(error) }); } catch { /* fail-soft */ }
      }
      try { await refreshCardRunBinding(cardId, deps.taskStatePath ?? taskStatePathDefault(), deps.cardRunEvidence ?? {}); } catch (error) {
        // 근거 없음으로 보인다 — 원장 부재와 갈리게 실패는 남긴다.
        try { debug.log('task-agent', 'card-bind-failed', { card: cardId, via: 'show', error: error instanceof Error ? error.message : String(error) }); } catch { /* fail-soft */ }
      }
      // TA-REVIEW-RESULT-CAPTURE — 떼어 띄운 live review 의 결과 파일을 이 카드 history 로 회수한다(대기 중인 요청이 있을 때만 쓴다 · 던지지 않는다).
      captureReviewResults(deps.taskStatePath ?? taskStatePathDefault(), { cardIds: [cardId], ...(deps.reviewResultNow ? { now: deps.reviewResultNow } : {}) });
    }
    if (card) card = readTaskCard(id, deps.taskStatePath);
  } catch (error) {
    out(error instanceof Error ? error.message : '과제 카드 읽기 실패');
    process.exitCode = 1;
    return;
  }
  if (!card) { out(`과제 카드 없음: ${id}`); process.exitCode = 1; return; }
  if (card.pieces) {
    let all: Record<string, TaskCard>;
    try { all = readTaskAgentState<{ tasks?: Record<string, TaskCard> }>(deps.taskStatePath ?? taskStatePathDefault()).tasks ?? {}; } catch (error) {
      out(error instanceof Error ? error.message : '과제 카드 읽기 실패');
      process.exitCode = 1;
      return;
    }
    const pieces = card.pieces.map((pieceId) => all[pieceId]).filter((piece): piece is TaskCard => piece !== undefined);
    const missingPieces = card.pieces.filter((pieceId) => !all[pieceId]);
    if (opts.json) {
      out(JSON.stringify({ card, nextMove: nextMoveFor(card), pieces: pieces.map((piece) => ({ card: piece, nextMove: nextMoveFor(piece) })), missingPieces }));
      if (missingPieces.length) process.exitCode = 1;
    }
    else {
      for (const line of missionLines(card, pieces)) out(line);
      for (const missing of missingPieces) { out(`조각 카드 없음: ${missing} — 선후 기록이 불완전하다`); process.exitCode = 1; }
    }
    return;
  }
  // TA-LAUNCH-RESULT-LOOP(수 2) — 관측 고리: 보는 순간 15분 무진척 발사면 자동 회수(정확 runId stop ⊕ 원인 분류 skip-note).
  // 카드 status 는 기존 전이 소유 — 여기선 history 에 skip-note 만 더한다(보존). 멱등: 이미 회수된 카드는 건너뛴다.
  const recycled = recycleStalledLaunches([card], {
    ...(deps.reviewResultNow ? { nowMs: deps.reviewResultNow().getTime() } : {}),
    // 원인 분류의 정본은 런 원장 stop 기록이다(읽기 전용) — 미배선 시 항상 unknown→unclassified 였다(JUD-B #118928).
    ...(deps.reasonCodeFor ? { reasonCodeFor: deps.reasonCodeFor } : { reasonCodeFor: runLedgerReasonCodeFor }),
    statePath: deps.taskStatePath ?? taskStatePathDefault(),
  });
  if (recycled.length) card = readTaskCard(id, deps.taskStatePath) ?? card;
  // DRAFT-NOT-ARCHIVE: 멈춘 런이 draft PR 대신 남긴 수확 가지(원장 `salvaged`). 못 읽었으면 «못 읽음»(⛔ 없음 아님).
  let salvage: Awaited<ReturnType<typeof readCardSalvageBranch>> = { salvageBranch: null };
  try { salvage = await readCardSalvageBranch(card, deps.cardRunEvidence ?? {}); }
  catch (error) { salvage = { salvageBranch: null, readErrors: [error instanceof Error ? error.message : String(error)] }; }
  const salvageUnread = !salvage.salvageBranch && !!salvage.readErrors?.length;
  const settlement = await prCardSettlement(card, deps.cardSettlementReads).catch((error): CardSettlement => {
    const reason = error instanceof Error ? error.message : String(error);
    debug.log('task-agent', 'pr-card-settlement-unavailable', { card: card.id, reason });
    return { settled: 'unknown', next: `settlement evidence unavailable: ${reason}` };
  });
  if (opts.json) out(JSON.stringify({ card, settlement, nextMove: nextMoveFor(card), ...cardGoalEvidence(card, deps), salvageBranch: salvage.salvageBranch, ...(salvageUnread ? { salvageBranchUnread: true } : {}), ...(recycled.length ? { taRecycled: recycled } : {}) }));
  else {
    for (const line of taskCardLines(card, settlement)) out(line);
    for (const outcome of recycled) out(taRecycleOutcomeLine(outcome)); // 부착 상태 네 갈래 표시(JUD-C #129833 mustFix 1)
    if (card.parentHost) out(`부모 호스트: ${card.parentHost.host}${card.parentHost.pid ? ` (pid ${card.parentHost.pid})` : ''} · PR 까지만 — 병합은 HQ${card.parentHost.log ? ` · 로그 ${card.parentHost.host}:${card.parentHost.log}` : ''}`);
    if (salvage.salvageBranch) out(`수확 가지: ${salvage.salvageBranch} (draft PR 대신)`);
    else if (salvageUnread) out('수확 가지: 못 읽음(원장 읽기 실패)');
  }
}
