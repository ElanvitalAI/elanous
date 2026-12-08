// ALL-ELANOUS-DIFF-LIVE-1 — Run events determine all seven measures
// SIM-WORLD self-implement · ALL-ELANOUS-DIFF-LIVE-EVENT-MEASURES:
// 런의 이벤트 원장(receipt 요약들)에서 일곱 측정치가 그대로 도출되는지 실구동으로 검증한다.
// 원천: `measuresFromRunEvents`(`src/self-implement/off-diff-evidence.ts`) — receipt.summary 를
// 조립 없이 이어붙여 `parseOffDiffEvidence` 로 분류한다. 관측값은 칸 시험(합성 이벤트)과 같은
// 리터럴이며, 시험과 같은 계약을 씬이 다시 확인한다(관측=기대 대조, 제품에서 값을 다시 읽지 않는다).
import { measuresFromRunEvents, MAX_OFF_DIFF_EVIDENCE_RESULT_CHARS } from '../../../self-implement/off-diff-evidence.js';
import type { SimWorldScenario } from '../types.js';

/** 합성 이벤트 — 런이 실제로 남기는 모양(goal → plan → receipt 들 → done)을 흉내 낸다. */
const syntheticRunEvents = (receipts: readonly string[]): readonly unknown[] => [
  { type: 'goal', goal: '합성 골', workdir: '/tmp', git: true, mode: 'synthetic' },
  { type: 'plan', round: 1, parts: [] },
  ...receipts.map((summary) => ({ type: 'receipt', receipt: { summary } })),
  { type: 'done', verdict: 'done', rounds: 1, turns: 3, humanAsks: 0, artifacts: [], reason: 'synthetic' },
];

async function runScene(): Promise<{ ok: true } | { ok: false; reason: string; diff: string }> {
  // A 관측 ① — receipt 원장에서 일곱 측정치 전부(파트 1 정상 쌍 + 파트 2 결손 3종).
  const measures = measuresFromRunEvents(
    syntheticRunEvents([
      ['EVIDENCE: 격리 시험 통과 || bun test focused.test.ts', 'RESULT: 12 pass, 0 fail'].join('\n'),
      [
        'EVIDENCE: 확인 방법 없는 주장',
        'EVIDENCE: 진짜 주장 || real-command',
        `RESULT: ${'x'.repeat(MAX_OFF_DIFF_EVIDENCE_RESULT_CHARS + 1)}`,
        'RESULT: 고아 결과',
      ].join('\n'),
    ]),
  );

  const obs = {
    items: measures.items.length,
    firstItem: measures.items[0],
    secondClaim: measures.items[1]?.claim,
    secondTruncated: (measures.items[1]?.result ?? '').includes('[RESULT truncated:'),
    discardedMissingVerify: measures.discardedMissingVerify,
    discardedEmptyClaim: measures.discardedEmptyClaim,
    missingResult: measures.missingResult,
    orphanResult: measures.orphanResult,
    anchoredEvidence: measures.anchoredEvidence,
    truncatedResult: measures.truncatedResult,
  };

  const want = {
    items: 2,
    firstItem: { claim: '격리 시험 통과', verify: 'bun test focused.test.ts', result: '12 pass, 0 fail' },
    secondClaim: '진짜 주장',
    secondTruncated: true,
    discardedMissingVerify: 1,
    discardedEmptyClaim: 0,
    missingResult: 1,
    orphanResult: 1,
    anchoredEvidence: 3,
    truncatedResult: 1,
  };

  if (JSON.stringify(obs) !== JSON.stringify(want)) {
    return { ok: false, reason: 'event-measures-mismatch', diff: JSON.stringify({ obs, want }) };
  }

  // B 관측 ② — receipt 없는 런: 화면 글(pane-message)로 측정치를 발명하지 않는다.
  const emptyRun = measuresFromRunEvents(
    [
      { type: 'goal', goal: '합성 골', workdir: '/tmp', git: true, mode: 'synthetic' },
      { type: 'pane-message', part: 'p1', body: 'elanous', direction: 'from', kind: 'progress', text: 'EVIDENCE: 화면 글은 영수가 아니다 || fake' },
      { type: 'done', verdict: 'done', rounds: 1, turns: 3, humanAsks: 0, artifacts: [], reason: 'synthetic' },
    ],
  );

  const obsEmpty = {
    items: emptyRun.items.length,
    anchored: emptyRun.anchoredEvidence,
    missingVerify: emptyRun.discardedMissingVerify,
    orphan: emptyRun.orphanResult,
  };
  const wantEmpty = { items: 0, anchored: 0, missingVerify: 0, orphan: 0 };
  if (JSON.stringify(obsEmpty) !== JSON.stringify(wantEmpty)) {
    return { ok: false, reason: 'no-receipt-invention-mismatch', diff: JSON.stringify({ obs: obsEmpty, want: wantEmpty }) };
  }

  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ALL-ELANOUS-DIFF-LIVE-EVENT-MEASURES',
    title: 'Run events determine all seven measures',
    run: runScene,
  },
];
