import type { Command } from 'commander';
import { writeStdoutJson } from './stdout-json.js';

/**
 * `review-stats` 사람용 출력은 안전한 수치 0과 표본 부재를 구별한다.
 * 퍼널과 같은 규율을 따르되, 해당 포매터를 옮기면 도메인 결합이 생기므로 이 렌더 경로에 둔다.
 * 두 사본은 한쪽만 고쳐질 수 있는 위험이 있지만, 이번 변경 범위를 렌더링으로 한정하기 위해 받아들인다.
 */
export function formatReviewStatsPercentage(rate: number, denominator: number): string {
  return denominator > 0 ? `${(rate * 100).toFixed(0)}%` : '미측정';
}

export function registerReviewStats(agentCmd: Command): void {
  agentCmd
    .command('review-stats')
    .description('★ G9 학습루프 — 무인 리뷰 결정 결과 통계(무게별 회귀율) + 무게 경계 보정 제안. 관측=elanous logs --category review-loop')
    .option('--json', '구조화 출력')
    .action(async (opts: Record<string, any>) => {
      const { openReviewOutcomeDb, queryReviewStats, detectFollowups } = await import('../agent-mission/review-outcomes.js');
      const db = openReviewOutcomeDb();
      // ★ FU 감지 최신화 — 무인 머지 후 같은 파일 수정 PR 이 나왔으면 followup-fixed 로 갱신(회귀율 정확도↑).
      let fuNote = '';
      try {
        const { ghDoorText } = await import('../git-fs/gh-cli.js');
        const ghRun = (args: string[]): string => ghDoorText(args, 30000);
        const fus = detectFollowups(db, { gh: ghRun, now: new Date().toISOString() });
        if (fus.length > 0) fuNote = `  (FU 감지: ${fus.length}건 followup-fixed 갱신 — #${fus.join(', #')})`;
      } catch { /* fail-soft — gh 실패 시 기존 데이터로 통계 */ }
      const s = queryReviewStats(db);
      db.close();
      if (opts.json === true) { await writeStdoutJson(JSON.stringify(s, null, 2) + '\n'); return; }
      const lightN = s.light.merged + s.light.bad;
      const heavyN = s.heavy.merged + s.heavy.bad;
      console.log(`[review-stats · G9 학습루프] 무인 리뷰 결정 결과 (총 ${s.total}건)`);
      if (fuNote) console.log(fuNote);
      console.log(`  light(1차+tsc): 머지 ${s.light.merged} · 회귀 ${s.light.bad} · 회귀율 ${formatReviewStatsPercentage(s.light.regressionRate, lightN)}`);
      console.log(`  heavy(2차 심판): 머지 ${s.heavy.merged} · 회귀 ${s.heavy.bad} · 회귀율 ${formatReviewStatsPercentage(s.heavy.regressionRate, heavyN)}`);
      // 보정 제안 — 위험 방향은 HITL(제안만), 안전 방향은 review-loop 이 자동 승격.
      const suggestions: string[] = [];
      if (lightN >= 5 && s.light.regressionRate > 0.3) suggestions.push(`⚠️ light 회귀율 높음(${formatReviewStatsPercentage(s.light.regressionRate, lightN)}) — 무게 임계를 낮춰 더 많이 heavy 로(config autoReview.depth.maxLightFiles/Lines↓). review-loop 이 이미 안전 방향 자동 승격 중.`);
      if (heavyN >= 5 && s.heavy.regressionRate > 0.2) suggestions.push(`⚠️ heavy(2차 심판)도 회귀(${formatReviewStatsPercentage(s.heavy.regressionRate, heavyN)}) — 심판/게이트 근본 검토 필요(대표 결정).`);
      if (lightN >= 10 && s.light.regressionRate < 0.05) suggestions.push(`💡 light 회귀 거의 없음(${formatReviewStatsPercentage(s.light.regressionRate, lightN)}) — G8 자동부착(autoReview.mode=auto) 확대 검토 가능(대표 결정·위험 방향이라 HITL).`);
      if (suggestions.length === 0) console.log(`  제안: 없음(데이터 부족 또는 안정).`);
      else { console.log(`  보정 제안:`); for (const x of suggestions) console.log(`    - ${x}`); }
    });
}
