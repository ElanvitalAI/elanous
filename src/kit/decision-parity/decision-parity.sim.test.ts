/**
 * DIRECTOR-BRAIN-PARITY scene — TEST universe. One director situation → the real turn assembly (decision-parity block ⊕
 * chat.ts withTurnVolatileContext) → the three provider wire mappings the brains actually receive (Codex Responses
 * `messagesToResponsesInput` · ACP claude · ACP agy, fresh and continued sessions) → every path carries the SAME recalled rules
 * and template bytes, right before the turn's user message. The fake brain sits only at the boundary (the repair ask), outside
 * the adapters. Repair off (`inlineTurnContext:false` = the legacy fold) → the continued ACP session loses the block → RED.
 * No shadow mode: the same live functions the repl calls.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LLMMessage } from '../../llm/types.js';
import { messagesToResponsesInput } from '../../llm.js';
import { ACP_LLM_BACKENDS, buildSessionMeta } from '../../llm/acp-llm/backends.js';
import { acpSessionSystem, mapMessagesToAcpPrompt } from '../../llm/acp-llm/prompt.js';
import { splitForContinuation } from '../../llm/acp-llm/conversation.js';
import { withTurnVolatileContext } from '../../session/chat.js';
import { enforceDecisionTemplate } from '../../repl/index.js';
import { decisionParityBlockForSeatTurn, resetDecisionParityCacheForTest } from './live.js';
import { DECISION_PARITY_HEADER } from './index.js';

const dir = mkdtempSync(join(tmpdir(), 'decision-parity-scene-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const rulesPath = join(dir, 'OPS-RULES.md');
writeFileSync(rulesPath, [
  '# OPS', '## OP 지휘자 규칙(12-19 · ELN OP)',
  '### 금지',
  '- 에이전트는 리뷰를 waive 하지 않는다. 과한 엣지는 r1 트리아지에서 리젝 근거 한 줄로 처리한다.',
  '- 운영 값(손 상한·예산·mix·목표)은 세계 원장 문으로 바꾼다. 값을 바꾸려고 YAML PR 을 내지 않는다.',
  '### 카운슬 규칙',
  '- 행동 몸이 없는 주인(이름만 있는 자리)에게 배정하지 않는다. 몸을 확인한 뒤 배정한다.',
  '### 목표',
  '- 착지 50/h · 초록 30/h. 목표를 낮추지 말고 병목 단계를 고친다.',
].join('\n'));
const decisionsPath = join(dir, 'DECISIONS-OP.tsv');
writeFileSync(decisionsPath, '2026-12-18T10:00:00Z\tOP\treview-slots\t리뷰 슬롯 증설 → TC 착지 병목 리뷰 대기\n');
const deps = { rulesPath, decisionsPath, seats: ['OP'] } as const;

const SITUATION = '착지 12/h (목표 50/h) · 리뷰 대기 40 · TC 가 리뷰 waive 로 착지를 올리자고 제안 · 주인 없는 칸 3';
const WORLD = '## WORLD\n착지 12/h · 리뷰 대기 40';

function turnMessages(block: string): LLMMessage[] {
  const history: LLMMessage[] = [
    { role: 'system', content: '## 자리 카드\n너는 DIRECTOR 다.' },
    { role: 'user', content: '직전 점검 어땠나' },
    { role: 'assistant', content: '착지 20/h 였다.' },
    { role: 'user', content: SITUATION },
  ];
  return withTurnVolatileContext(history, [WORLD, block]);
}

/** The part of a wire text that is the parity block (header → end of template). */
function blockIn(text: string): string | null {
  const at = text.indexOf(DECISION_PARITY_HEADER);
  if (at < 0) return null;
  const end = text.indexOf('- 되돌림:', at);
  return text.slice(at, text.indexOf('\n', end) < 0 ? undefined : text.indexOf('\n', end));
}

describe('scene: one director situation → three brains receive the same rules ⊕ template, before the user turn', () => {
  resetDecisionParityCacheForTest();
  const block = decisionParityBlockForSeatTurn('OP', dir, `${SITUATION}\n${WORLD}`, deps)!;
  const messages = turnMessages(block);
  const want = blockIn(block)!;

  test('the block recalls the waive ban, the body rule and the landing goal by the situation words', () => {
    expect(block).toContain('waive 하지 않는다');
    expect(block).toContain('행동 몸이 없는 주인');
    expect(block).toContain('착지 50/h');
    expect(block).toContain('review-slots');
    expect(decisionParityBlockForSeatTurn('TC', dir, SITUATION, deps)).toBeNull();
  });

  test('codex (Responses · stable prefix): a developer item right before the user turn — not in instructions', () => {
    const wire = messagesToResponsesInput(messages, { stablePrefix: true });
    expect(wire.instructions).not.toContain(DECISION_PARITY_HEADER);
    const devAt = wire.input.findIndex((i) => 'role' in i && i.role === 'developer' && JSON.stringify(i).includes(DECISION_PARITY_HEADER));
    expect(devAt).toBeGreaterThan(-1);
    const next = wire.input[devAt + 1] as { role?: string; content?: Array<{ text?: string }> };
    expect(next.role).toBe('user');
    expect(next.content?.[0]?.text).toBe(SITUATION);
    const dev = wire.input[devAt] as { content: Array<{ text: string }> };
    expect(blockIn(dev.content[0]!.text)).toBe(want);
  });

  for (const backend of ['claude', 'agy'] as const) {
    test(`ACP ${backend}: fresh and continued sessions carry the same block inline before the user turn — never in the session prompt`, () => {
      const profile = ACP_LLM_BACKENDS[backend];
      const meta = JSON.stringify(buildSessionMeta(profile, acpSessionSystem(messages), 'elanous'));
      expect(meta).not.toContain('DECISION-PARITY');
      expect(meta).toContain('자리 카드');
      const fresh = mapMessagesToAcpPrompt(messages, {}, false, { nativeTools: true });
      const freshText = (fresh.blocks[0] as { text: string }).text;
      expect(blockIn(freshText)).toBe(want);
      expect(freshText.indexOf(DECISION_PARITY_HEADER)).toBeLessThan(freshText.lastIndexOf(SITUATION));
      // Today the volatile note in the tail stops a continuation (splitForContinuation → null: every seat turn opens fresh);
      // a session that does continue (tailFrom = user1 ⊕ assistant1) still gets the block with the new user turn.
      expect(splitForContinuation(messages)).toBeNull();
      const cont = mapMessagesToAcpPrompt(messages, {}, false, { nativeTools: true, tailFrom: 2 });
      const contText = (cont.blocks[0] as { text: string }).text;
      expect(blockIn(contText)).toBe(want);
      expect(contText.endsWith(SITUATION)).toBe(true);
    });
  }

  test('context after the last user message ([user, volatile system]) is kept on a fresh session — not dropped', () => {
    const tail: LLMMessage[] = [{ role: 'system', content: '## 자리 카드' }, { role: 'user', content: SITUATION }, { role: 'system', content: block, cacheVolatile: true }];
    for (const backend of ['claude', 'agy'] as const) {
      const text = (mapMessagesToAcpPrompt(tail, {}, false, { nativeTools: true }).blocks[0] as { text: string }).text;
      expect(blockIn(text)).toBe(want);
      expect(JSON.stringify(buildSessionMeta(ACP_LLM_BACKENDS[backend], acpSessionSystem(tail)))).not.toContain('DECISION-PARITY');
    }
  });

  test('repair off (legacy fold) → the continued ACP session loses the block entirely → RED', () => {
    const legacy = mapMessagesToAcpPrompt(messages, {}, false, { nativeTools: true, tailFrom: 2, inlineTurnContext: false });
    expect(blockIn((legacy.blocks[0] as { text: string }).text)).toBeNull();
    // and on a fresh session the legacy fold buries it in the session prompt (agy: after the vendor's own prompt)
    expect(acpSessionSystem(messages, { inlineTurnContext: false })).toContain(DECISION_PARITY_HEADER);
  });
});

describe('scene: a decision with an empty required field is asked once, then rejected', () => {
  const incomplete = '### 결정\n- 상황: 착지 12/h\n- 선택지: ✔ 리뷰 waive\n- 적용 규칙: 없음\n- 주인: TC\n- 기한: 미정\n- 되돌림: -';
  const complete = '### 결정\n- 상황: 착지 12/h · 리뷰 대기 40\n- 선택지: ✔ 리뷰 슬롯 +2 / 리뷰 waive(R1 금지)\n- 적용 규칙: [R1] [R4]\n- 주인: TC\n- 기한: 09:30 KST\n- 되돌림: 슬롯 원복';

  test('a complete repair is appended — the fake brain only answers the ask', async () => {
    const asks: string[] = [];
    const repair = complete.replace('### 결정', '### 결정 #1');
    const out = await enforceDecisionTemplate('OP', 'scene', incomplete, async (p) => { asks.push(p); return repair; });
    expect(asks).toHaveLength(1);
    expect(asks[0]).toContain('적용 규칙 · 기한 · 되돌림');
    expect(asks[0]).toContain('### 결정 #<번호>');
    expect(out).toBe(`${incomplete}\n\n${repair}`);
  });

  test('two incomplete decisions, the repair completes only one → rejected', async () => {
    const two = `${incomplete}\n\n${incomplete.replace('착지 12/h', '리뷰 대기 40')}`;
    const n = (k: number, t = complete): string => t.replace('### 결정', `### 결정 #${k}`);
    expect(await enforceDecisionTemplate('OP', 'scene', two, async () => n(1))).toContain('⛔ 결정 반려');
    // the same complete block twice answers one decision, not two (1:1 by number · duplicates count once)
    expect(await enforceDecisionTemplate('OP', 'scene', two, async () => `${n(1)}\n\n${n(1)}`)).toContain('⛔ 결정 반려');
    // unnumbered complete blocks answer nothing
    expect(await enforceDecisionTemplate('OP', 'scene', two, async () => `${complete}\n\n${complete}`)).toContain('⛔ 결정 반려');
    const both = await enforceDecisionTemplate('OP', 'scene', two, async () => `${n(1)}\n\n${n(2, complete.replace('09:30', '10:00'))}`);
    expect(both).not.toContain('⛔ 결정 반려');
  });

  test('still empty after the ask → the decision is rejected, named', async () => {
    const out = await enforceDecisionTemplate('OP', 'scene', incomplete, async () => incomplete);
    expect(out).toContain('⛔ 결정 반려');
  });

  test('no decision / complete decision → no ask', async () => {
    let asked = 0;
    expect(await enforceDecisionTemplate('OP', 'scene', '착지 12/h 관측만', async () => { asked++; return ''; })).toBe('착지 12/h 관측만');
    expect(await enforceDecisionTemplate('OP', 'scene', complete, async () => { asked++; return ''; })).toBe(complete);
    expect(asked).toBe(0);
  });
});
