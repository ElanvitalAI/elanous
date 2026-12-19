import { describe, expect, test } from 'bun:test';
import {
  buildDecisionParityBlock, decisionRejectNotice, decisionRepairPrompt, judgeDecisionReply, parseRuleSection, recallDecisionRows, recallRules,
} from './index.js';
import { acpConfiguredEffort } from '../../session/chat.js';

const RULES_MD = [
  '## 다른 절', '- 무관한 줄',
  '## OP 지휘자 규칙(12-19 · ELN OP)', '> 출처',
  '### 금지',
  '- force push · `gh pr merge` · pkill/killall 금지. 착지는 `pr land`·열차로 한다.',
  '- 에이전트는 리뷰를 waive 하지 않는다. 과한 엣지는 r1 트리아지에서 리젝 근거 한 줄로 처리한다.',
  '### 목표',
  '- 착지 50/h · 초록 30/h. 목표를 낮추지 말고 병목 단계를 고친다.',
  '### 발행 밤 절차 (하루 1판)',
  '- 03:5x `eln release current` 로 다음 판 승인을 확인한다.',
  '## 다음 절', '- 빠지는 줄',
].join('\n');

const COMPLETE = ['### 결정', '- 상황: 착지 12/h (목표 50/h · fed kpi)', '- 선택지: ✔ 리뷰 슬롯 증설 / 리뷰 waive', '- 적용 규칙: [R2] [R3]',
  '- 주인: TC', '- 기한: 09:30 KST', '- 되돌림: 슬롯 원복 `eln config set`'].join('\n');

describe('decision-parity — rules', () => {
  test('parses only the director section, numbered in file order with its sub-heading', () => {
    const rules = parseRuleSection(RULES_MD);
    expect(rules.map((r) => r.id)).toEqual(['R1', 'R2', 'R3', 'R4']);
    expect(rules[1]!.section).toBe('금지');
    expect(rules[3]!.section).toBe('발행 밤 절차');
    expect(rules.some((r) => r.text.includes('무관한') || r.text.includes('빠지는'))).toBe(false);
  });

  test('recall picks the rules the situation words hit, deterministic order', () => {
    const rules = parseRuleSection(RULES_MD);
    const got = recallRules(rules, 'TC 가 리뷰 waive 를 제안 · 착지 12/h', { topK: 2 }).map((r) => r.id);
    expect(got).toEqual(['R2', 'R1']); // R2 waive·리뷰 hits most · R1⊕R3 tie on 착지 → file order
    expect(recallRules(rules, 'TC 가 리뷰 waive 를 제안 · 착지 12/h', { topK: 2 })).toEqual(recallRules(rules, 'TC 가 리뷰 waive 를 제안 · 착지 12/h', { topK: 2 }));
    expect(recallRules(rules, '날씨 이야기')).toEqual([]);
  });

  test('decision rows recall + block size cap keeps the template', () => {
    const tsv = '2026-12-06T15:10:48Z\tOP\tland-tick-budget\tland-one 43097 rc=97 no reservation → TRAIN-MANAGER 착지 tick order\n2026-12-06T15:20:13Z\tOP\treview-launch\t43153 serial';
    expect(recallDecisionRows(tsv, 'TRAIN-MANAGER 착지 tick 멈춤')[0]).toContain('land-tick-budget');
    // source: #48135 — a cap below the full block so the cut path runs (the test's own budget) · +60 = one cut rule line's slack
    const block = buildDecisionParityBlock({ rules: parseRuleSection(RULES_MD), decisionsTsv: tsv, situation: '리뷰 waive 착지', maxChars: 700 });
    // source: #48135 — the cap above plus the slack of the last kept line (index.ts budget loop)
    expect(block.length).toBeLessThanOrEqual(760);
    expect(block).toContain('### 결정');
    expect(block).toContain('- 주인:');
  });
});

describe('decision-parity — template judge', () => {
  test('no decision → none · complete block → ok', () => {
    expect(judgeDecisionReply('보고만: 착지 12/h').verdict).toBe('none');
    expect(judgeDecisionReply(COMPLETE).verdict).toBe('ok');
  });

  test('empty / placeholder / echoed-hint fields are missing · a loose «결정:» line misses all but the situation', () => {
    const v = judgeDecisionReply(COMPLETE.replace('- 주인: TC', '- 주인: 미정').replace('- 기한: 09:30 KST', '- 기한: <KST 시각>'));
    expect(v.verdict).toBe('incomplete');
    expect(v.decisions[0]!.missing).toEqual(['owner', 'due']);
    const loose = judgeDecisionReply('결정: TC 에 맡긴다');
    expect(loose.verdict).toBe('incomplete');
    expect(loose.decisions[0]!.missing).toEqual(['options', 'rule', 'owner', 'due', 'rollback']);
    expect(decisionRepairPrompt(v)).toContain('주인 · 기한');
    expect(decisionRejectNotice(v)).toContain('결정 반려');
  });

  test('an owner without an action body is missing when the port says so', () => {
    const v = judgeDecisionReply(COMPLETE, { isActionBody: (o) => o !== 'TC' });
    expect(v.decisions[0]!.missing).toEqual(['owner']);
  });
});

describe('decision-parity — ACP effort from the config (as Codex already gets it)', () => {
  test('ACP provider gains the configured level · a call effort wins · non-ACP / off unchanged', () => {
    expect(acpConfiguredEffort('acp:claude', 'high', undefined)).toEqual({ reasoningEffort: 'high' });
    expect(acpConfiguredEffort('acp:agy', 'high', { model: 'agy:x', reasoningEffort: 'low' })).toEqual({ model: 'agy:x', reasoningEffort: 'low' });
    expect(acpConfiguredEffort('openai-codex', 'high', { model: 'm' })).toEqual({ model: 'm' });
    expect(acpConfiguredEffort('acp:claude', 'off', undefined)).toBeUndefined();
  });
});
