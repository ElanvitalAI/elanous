import { afterAll, describe, expect, spyOn, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { judgeVerdictLedgerPath, readJudgeVerdictLedger } from './throughput-controller-live.js';
import { decideThroughput, evaluateJudgeCandidateVerdicts, renderThroughputBlock } from './throughput-controller.js';
import * as checklist from '../release-loop/checklist.js';
import * as currentVersion from '../ops-dashboard/current-version.js';
import * as greenTriage from '../release-loop/green-triage.js';
import { base, rng } from '../../test/fixtures/throughput-controller-sim-fixtures.js';

describe('PULSE-LEVER-RESPECTS-VERDICT — synthetic E4', () => {
  const e4Root = mkdtempSync(join(tmpdir(), 'pulse-verdict-e4-'));
  afterAll(() => rmSync(e4Root, { recursive: true, force: true }));
  const now = new Date('2026-12-01T02:30:00.000Z');

  function makeTriageRow(id: string, pr: number, head12: string, readiness: greenTriage.GreenTriageReadiness = 'verified-pass') {
    return {
      id,
      owner: 'TC',
      bucket: 'judge' as const,
      prs: [pr],
      mergedPrs: [pr],
      receipt: `PREGATE-GREEN/${pr}-${head12}-lanehost`,
      reason: `#${pr} merged · receipt PREGATE-GREEN/${pr}-${head12}-lanehost`,
      readiness,
      readinessDetail: readiness === 'verified-pass' ? 'same-head receipt + focused pass' : 'prior independent FAIL',
    };
  }

  function mockLiveTriage(rows: ReturnType<typeof makeTriageRow>[], version = '0.4.2') {
    const checklistSpy = spyOn(checklist, 'listChecklist').mockReturnValue({ items: [] } as unknown as ReturnType<typeof checklist.listChecklist>);
    const versionSpy = spyOn(currentVersion, 'resolveCurrentVersion').mockReturnValue({
      version, source: 'plan', theme: null, rosterCount: null, schedule: null, published: false,
    });
    const triageSpy = spyOn(greenTriage, 'triageGreen').mockReturnValue({
      version,
      counts: { judge: rows.length, evidence: 0, supply: 0 },
      rows: { judge: rows, evidence: [], supply: [] },
      warnings: [],
    });
    return () => { checklistSpy.mockRestore(); versionSpy.mockRestore(); triageSpy.mockRestore(); };
  }

  test('excludes same-(version,cell,head) NOT_SIGNED from L-GREEN-BATCH, surfaces remaining items & repair owner, marks unknown/absent as 미확인, and preserves HOLD + #41059 readiness', async () => {
    const stateRoot = join(e4Root, 'mixed-state');
    const seatState = join(e4Root, 'mixed-seat');
    const judDir = join(seatState, 'JUD', 'evidence', '20261201');
    mkdirSync(judDir, { recursive: true });
    mkdirSync(join(stateRoot, 'hold-ledger'), { recursive: true });

    writeFileSync(join(stateRoot, 'hold-ledger', 'events.jsonl'), `${JSON.stringify({
      at: new Date(now.getTime() - 90 * 60_000).toISOString(), by: 'TC', op: 'add', id: 'hold-active', owner: 'TC',
      cells: ['CELL-HELD'], reason: 'active security hold', unlock: 'review pass', expiresAt: new Date(now.getTime() + 4 * 60 * 60_000).toISOString(),
    })}\n`);

    writeFileSync(join(judDir, 'green-batch-sim.json'), JSON.stringify({
      version: '0.4.2',
      judge: 'JUD',
      recorded_at: '2026-12-01T01:10:00.000Z',
      cells: [
        {
          id: 'CELL-NS-OWNER', pr: 42001, head: 'aaaa11111111aaaa11111111aaaa11111111aaaa',
          decision: 'NOT_SIGNED',
          remaining: ['focused exit 0 재실행', '원출력 결속'],
          repair_owner: 'SEAT-REPAIR-A',
        },
        {
          id: 'CELL-NS-UNKNOWN', pr: 42002, head: 'bbbb22222222bbbb22222222bbbb22222222bbbb',
          decision: 'NOT_SIGNED',
          remaining: ['독립 보안 처분 회수'],
          repair_owner: '미확정',
        },
        { id: 'CELL-SIGN-1', pr: 42003, head: 'cccc33333333cccc33333333cccc33333333cccc', decision: 'SIGNABLE', remaining: [] },
        { id: 'CELL-SIGN-2', pr: 42004, head: 'dddd44444444dddd44444444dddd44444444dddd', decision: 'PASS', remaining: [] },
        { id: 'CELL-SIGN-3', pr: 42005, head: 'eeee55555555eeee55555555eeee55555555eeee', decision: 'GREEN_READY', remaining: [] },
        { id: 'CELL-HELD', pr: 42006, head: 'ffff66666666ffff66666666ffff66666666ffff', decision: 'SIGNABLE', remaining: [] },
        { id: 'CELL-READINESS-FAIL', pr: 42007, head: '1234567890ab1234567890ab1234567890ab1234', decision: 'SIGNABLE', remaining: [] },
        { id: 'CELL-WRONG-VER', version: '0.4.1', pr: 42008, head: '9876543210fe9876543210fe9876543210fe9876', decision: 'SIGNABLE', remaining: [] },
      ],
    }, null, 2));

    const restore = mockLiveTriage([
      makeTriageRow('CELL-NS-OWNER', 42001, 'aaaa11111111'),
      makeTriageRow('CELL-NS-UNKNOWN', 42002, 'bbbb22222222'),
      makeTriageRow('CELL-SIGN-1', 42003, 'cccc33333333'),
      makeTriageRow('CELL-SIGN-2', 42004, 'dddd44444444'),
      makeTriageRow('CELL-SIGN-3', 42005, 'eeee55555555'),
      makeTriageRow('CELL-HELD', 42006, 'ffff66666666'),
      makeTriageRow('CELL-READINESS-FAIL', 42007, '1234567890ab', 'independent-fail'),
      makeTriageRow('CELL-NO-VERDICT', 42009, 'abcdef123456'),
      makeTriageRow('CELL-WRONG-VER', 42008, '9876543210fe'),
    ], '0.4.2');

    try {
      const { liveThroughputSnapshot } = await import('./throughput-controller-live.js');
      const liveSnap = await liveThroughputSnapshot({ stateRoot, seatState }, now);
      // Active HOLD excluded CELL-HELD before verdict evaluation
      expect(liveSnap.judgeReady?.map(c => c.cell)).not.toContain('CELL-HELD');

      const verdict = decideThroughput({
        ...base(rng(11)),
        now: now.toISOString(),
        version: '0.4.2',
        landsLastHour: 10,
        greensLastHour: 0,
        judgeReady: liveSnap.judgeReady,
        judgeVerdicts: liveSnap.judgeVerdicts,
      });

      expect(verdict.binding.kind).toBe('green-judge');
      expect(verdict.lever.id).toBe('L-GREEN-BATCH');
      expect(verdict.lever.owner).toBe('JUDGE-BUTLER');
      expect(verdict.judgeVerdictSummary?.ledgerStatus).toBe('loaded');
      expect(verdict.judgeVerdictSummary?.signable).toEqual(['CELL-SIGN-1', 'CELL-SIGN-2', 'CELL-SIGN-3']);

      // Immediate signing batch contains ONLY the 3 signable, non-held, readiness-verified cells
      expect(verdict.lever.actions).toHaveLength(1);
      const action = verdict.lever.actions[0]!;
      expect(action.to).toEqual(['JUDGE-BUTLER']);
      expect(action.key).toBe('jud-green-batch:CELL-SIGN-1,CELL-SIGN-2,CELL-SIGN-3');
      const signPart = action.body.split('|')[0]!;
      expect(signPart).toContain('CELL-SIGN-1(#42003)');
      expect(signPart).toContain('CELL-SIGN-2(#42004)');
      expect(signPart).toContain('CELL-SIGN-3(#42005)');
      expect(signPart).not.toContain('CELL-NS-OWNER');
      expect(signPart).not.toContain('CELL-NS-UNKNOWN');
      expect(signPart).not.toContain('CELL-NO-VERDICT');
      expect(signPart).not.toContain('CELL-WRONG-VER');
      expect(signPart).not.toContain('CELL-HELD');
      expect(signPart).not.toContain('CELL-READINESS-FAIL');

      // Excluded NOT_SIGNED items surface remaining work + confirmed repair owner (or 미확인 when unknown)
      expect(verdict.judgeVerdictSummary?.notSigned).toEqual([
        expect.objectContaining({
          cell: 'CELL-NS-OWNER', status: 'not-signed', repairOwner: 'SEAT-REPAIR-A', repairOwnerConfirmed: true,
          remaining: ['focused exit 0 재실행', '원출력 결속'],
        }),
        expect.objectContaining({
          cell: 'CELL-NS-UNKNOWN', status: 'not-signed', repairOwner: null, repairOwnerConfirmed: false,
          remaining: ['독립 보안 처분 회수'],
        }),
      ]);
      expect(verdict.lever.what).toContain('CELL-NS-OWNER[수리 주인: SEAT-REPAIR-A · 남은 항목: focused exit 0 재실행; 원출력 결속]');
      expect(verdict.lever.what).toContain('CELL-NS-UNKNOWN[수리 주인: 미확인 · 남은 항목: 독립 보안 처분 회수]');
      expect(action.body).toContain('SEAT-REPAIR-A');
      expect(action.body).toContain('focused exit 0 재실행');
      expect(action.body).toContain('CELL-NS-UNKNOWN[수리 주인: 미확인');

      // Absent verdict and wrong-version verdict are marked 미확인, never assumed signable
      expect(verdict.judgeVerdictSummary?.unverified.map(u => u.cell)).toEqual(['CELL-NO-VERDICT', 'CELL-WRONG-VER']);
      expect(verdict.unmeasured).toContain('judge-repair-owner-unknown');
      expect(verdict.unmeasured).toContain('judge-verdict-unverified(2)');

      const rendered = renderThroughputBlock(verdict);
      expect(rendered).toContain('지금 서명 제외 (NOT_SIGNED)');
      expect(rendered).toContain('SEAT-REPAIR-A');
      expect(rendered).toContain('판정 미확인 (서명 추정 금지)');
      expect(rendered).toContain('CELL-NO-VERDICT');
      expect(rendered).toContain('CELL-WRONG-VER');
    } finally {
      restore();
    }
  }, 30_000);

  test('verdict ledger absent or read failure marks all candidates 미확인 and never assumes signable', () => {
    const candidates = [
      { cell: 'CELL-A', prs: [42101], head: 'aaaa00001111' },
      { cell: 'CELL-B', prs: [42102], head: 'bbbb00002222' },
      { cell: 'CELL-C', prs: [42103], head: 'cccc00003333' },
      { cell: 'CELL-D', prs: [42104], head: 'dddd00004444' },
    ];

    // 1) Verdict ledger absent
    const absentRoots = { stateRoot: join(e4Root, 'absent-state'), seatState: join(e4Root, 'absent-seat') };
    const absentLedger = readJudgeVerdictLedger(absentRoots);
    expect(absentLedger.status).toBe('absent');
    const absentEval = evaluateJudgeCandidateVerdicts({ version: '0.4.2', candidates, ledger: absentLedger });
    const absentVerdict = decideThroughput({
      ...base(rng(12)),
      now: now.toISOString(),
      version: '0.4.2',
      greensLastHour: 0,
      judgeReady: candidates.map(c => ({ cell: c.cell, prs: c.prs, readiness: 'verified-pass' as const })),
      judgeVerdicts: absentEval,
    });
    expect(absentVerdict.judgeVerdictSummary?.signable).toEqual([]);
    expect(absentVerdict.judgeVerdictSummary?.unverified).toHaveLength(4);
    expect(absentVerdict.binding.kind).not.toBe('green-judge');
    expect(absentVerdict.lever.actions.some(a => a.do === 'jud-green-batch')).toBe(false);
    expect(absentVerdict.unmeasured).toContain('judge-verdicts(absent)');
    expect(renderThroughputBlock(absentVerdict)).toContain('판정 미확인 (서명 추정 금지)');

    // 2) Corrupt JSONL ledger read failure
    const badState = join(e4Root, 'bad-jsonl-state');
    const badSeat = join(e4Root, 'bad-jsonl-seat');
    const ledgerFile = judgeVerdictLedgerPath(badState);
    mkdirSync(join(badState, 'judge-verdicts'), { recursive: true });
    writeFileSync(ledgerFile, '{"version":"0.4.2","cell":"CELL-A","head":"aaaa00001111","decision":"SIGNABLE"}\n{BROKEN_JSON\n');
    const badLedger = readJudgeVerdictLedger({ stateRoot: badState, seatState: badSeat });
    expect(badLedger.status).toBe('read-error');
    const badEval = evaluateJudgeCandidateVerdicts({ version: '0.4.2', candidates, ledger: badLedger });
    const badVerdict = decideThroughput({
      ...base(rng(13)),
      now: now.toISOString(),
      version: '0.4.2',
      greensLastHour: 0,
      judgeReady: candidates.map(c => ({ cell: c.cell, prs: c.prs, readiness: 'verified-pass' as const })),
      judgeVerdicts: badEval,
    });
    expect(badVerdict.judgeVerdictSummary?.signable).toEqual([]);
    expect(badVerdict.judgeVerdictSummary?.unverified.every(u => u.reason.includes('원장 읽기 실패') && u.reason.includes('미확인'))).toBe(true);
    expect(badVerdict.binding.kind).not.toBe('green-judge');
    expect(badVerdict.unmeasured).toContain('judge-verdicts(read-error)');

    // 3) Malformed JSON file inside JUD/evidence/<YYYYMMDD>/ fails closed even if another file is valid
    const badJudState = join(e4Root, 'bad-jud-state');
    const badJudSeat = join(e4Root, 'bad-jud-seat');
    const badJudDay = join(badJudSeat, 'JUD', 'evidence', '20261201');
    mkdirSync(badJudDay, { recursive: true });
    writeFileSync(join(badJudDay, 'a-valid.json'), JSON.stringify({
      version: '0.4.2',
      cells: [{ id: 'CELL-A', head: 'aaaa00001111', decision: 'SIGNABLE', remaining: [] }],
    }));
    writeFileSync(join(badJudDay, 'b-corrupt.json'), '{ not valid json');
    expect(readJudgeVerdictLedger({ stateRoot: badJudState, seatState: badJudSeat }).status).toBe('read-error');
  });

  test('new HEAD and post-repair re-verdict re-evaluate under current verdict; all-NOT_SIGNED suppresses repeat L-GREEN-BATCH spam', () => {
    const stateRoot = join(e4Root, 'reval-state');
    const seatState = join(e4Root, 'reval-seat');
    mkdirSync(join(stateRoot, 'judge-verdicts'), { recursive: true });
    const ledgerFile = judgeVerdictLedgerPath(stateRoot);

    writeFileSync(ledgerFile, [
      // Post-repair re-verdict on same HEAD: older NOT_SIGNED superseded by newer SIGNABLE
      { at: '2026-12-01T01:00:00.000Z', version: '0.4.2', cell: 'CELL-REVERDICT', head: '111122223333', decision: 'NOT_SIGNED', remaining: ['회귀 수정'], repair_owner: 'SEAT-REPAIR-A' },
      { at: '2026-12-01T02:00:00.000Z', version: '0.4.2', cell: 'CELL-REVERDICT', head: '111122223333', decision: 'SIGNABLE', remaining: [] },
      // New HEAD with current SIGNABLE verdict: old HEAD NOT_SIGNED no longer blocks
      { at: '2026-12-01T01:00:00.000Z', version: '0.4.2', cell: 'CELL-NEW-HEAD-OK', head: '444455556666', decision: 'NOT_SIGNED', remaining: ['이전 HEAD 결손'], repair_owner: 'SEAT-REPAIR-B' },
      { at: '2026-12-01T02:05:00.000Z', version: '0.4.2', cell: 'CELL-NEW-HEAD-OK', head: '777788889999', decision: 'SIGNABLE', remaining: [] },
      // New HEAD without current verdict yet: old HEAD NOT_SIGNED ignored, new HEAD marked 미확인 (not signable)
      { at: '2026-12-01T01:00:00.000Z', version: '0.4.2', cell: 'CELL-NEW-HEAD-PENDING', head: 'aaaa11112222', decision: 'NOT_SIGNED', remaining: ['구 HEAD 결손'], repair_owner: 'SEAT-REPAIR-B' },
      // Baseline signable cell to reach JUDGE_READY_MIN=3 with the two re-evaluated cells
      { at: '2026-12-01T02:00:00.000Z', version: '0.4.2', cell: 'CELL-STEADY', head: 'bbbb33334444', decision: 'SIGNABLE', remaining: [] },
      // Still NOT_SIGNED after partial repair (updated remaining replaces older remaining)
      { at: '2026-12-01T01:00:00.000Z', version: '0.4.2', cell: 'CELL-STILL-NS', head: 'cccc55556666', decision: 'NOT_SIGNED', remaining: ['구 항목'], repair_owner: 'SEAT-REPAIR-A' },
      { at: '2026-12-01T02:10:00.000Z', version: '0.4.2', cell: 'CELL-STILL-NS', head: 'cccc55556666', decision: 'NOT_SIGNED', remaining: ['최신 남은 항목'], repair_owner: 'SEAT-REPAIR-B' },
    ].map(r => JSON.stringify(r)).join('\n') + '\n');

    const ledger = readJudgeVerdictLedger({ stateRoot, seatState });
    expect(ledger.status).toBe('loaded');

    const candidates = [
      { cell: 'CELL-REVERDICT', prs: [42201], head: '111122223333' },
      { cell: 'CELL-NEW-HEAD-OK', prs: [42202], head: '777788889999' },
      { cell: 'CELL-NEW-HEAD-PENDING', prs: [42203], head: 'dddd99990000' },
      { cell: 'CELL-STEADY', prs: [42204], head: 'bbbb33334444' },
      { cell: 'CELL-STILL-NS', prs: [42205], head: 'cccc55556666' },
    ];
    const evalState = evaluateJudgeCandidateVerdicts({ version: '0.4.2', candidates, ledger });
    const verdict = decideThroughput({
      ...base(rng(14)),
      now: now.toISOString(),
      version: '0.4.2',
      greensLastHour: 0,
      judgeReady: candidates.map(c => ({ cell: c.cell, prs: c.prs, readiness: 'verified-pass' as const })),
      judgeVerdicts: evalState,
    });

    expect(verdict.binding.kind).toBe('green-judge');
    expect(verdict.judgeVerdictSummary?.signable).toEqual(['CELL-REVERDICT', 'CELL-NEW-HEAD-OK', 'CELL-STEADY']);
    expect(verdict.judgeVerdictSummary?.unverified).toEqual([
      expect.objectContaining({ cell: 'CELL-NEW-HEAD-PENDING', status: 'unverified' }),
    ]);
    expect(verdict.judgeVerdictSummary?.unverified[0]!.reason).toContain('새 HEAD 현행 판정 부재');
    expect(verdict.judgeVerdictSummary?.notSigned).toEqual([
      expect.objectContaining({
        cell: 'CELL-STILL-NS',
        status: 'not-signed',
        remaining: ['최신 남은 항목'],
        repairOwner: 'SEAT-REPAIR-B',
        repairOwnerConfirmed: true,
      }),
    ]);

    // When all candidates are NOT_SIGNED, L-GREEN-BATCH does not fire (0 repeat sign requests) while remaining+owner stay visible
    const allNsOnly = [
      { cell: 'CELL-STILL-NS', prs: [42205], head: 'cccc55556666' },
      { cell: 'CELL-NEW-HEAD-PENDING', prs: [42203], head: 'aaaa11112222' },
    ];
    const allNsVerdict = decideThroughput({
      ...base(rng(15)),
      now: now.toISOString(),
      version: '0.4.2',
      greensLastHour: 0,
      judgeReady: allNsOnly.map(c => ({ cell: c.cell, prs: c.prs, readiness: 'verified-pass' as const })),
      judgeVerdicts: evaluateJudgeCandidateVerdicts({ version: '0.4.2', candidates: allNsOnly, ledger }),
    });
    expect(allNsVerdict.binding.kind).not.toBe('green-judge');
    expect(allNsVerdict.lever.actions.some(a => a.do === 'jud-green-batch')).toBe(false);
    const block = renderThroughputBlock(allNsVerdict);
    expect(block).toContain('지금 서명 제외 (NOT_SIGNED)');
    expect(block).toContain('CELL-STILL-NS[수리 주인: SEAT-REPAIR-B · 남은 항목: 최신 남은 항목]');
    expect(block).toContain('CELL-NEW-HEAD-PENDING[수리 주인: SEAT-REPAIR-B · 남은 항목: 구 HEAD 결손]');
  });
});
