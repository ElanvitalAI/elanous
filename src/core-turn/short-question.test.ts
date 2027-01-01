import { describe, expect, test } from 'bun:test';
import { classifyTuiChatIntent, severalShortQuestion } from './short-question';

test('recognizes explicit Korean and numbered English multi-AI short questions', () => {
  expect(severalShortQuestion('여러 AI에게 물어봐: 지구는 둥글어?')).toBe('ko');
  expect(severalShortQuestion('Ask two AIs: Is Earth round?')).toBe('en');
  expect(severalShortQuestion('Ask two AIs: Deploy the code')).toBeUndefined();
});

// TUI-H1-ROUTE-WRITEVERB-FP (재점검 A · TF 10-17 #28487):
// «도구 쓰지 말고 답해: … 첫 줄을 그대로 옮기고» 는 복사·전사 지시다 — write-verb 오탐으로
// 코딩·구현 goal loop 로 가면 core-turn.route 가 route≠코딩·구현 을 결정한 것과 어긋난다.
describe('TUI-H1-ROUTE-WRITEVERB-FP · «도구 쓰지 말고 답해: … 첫 줄을 그대로 옮기고» 오탐 수정', () => {
  test('copy/no-tool directive routes away from 코딩·구현', () => {
    const verdict = classifyTuiChatIntent('도구 쓰지 말고 답해: … 첫 줄을 그대로 옮기고');
    expect(verdict.route).not.toBe('코딩·구현');
    expect(verdict.route).toBe('읽기·분석');
    expect(verdict.goalLoop).toBe(false);
  });

  test('a seat stays 읽기·분석 and is not promoted to the goal loop (CHAT-GOAL-LOOP-DEFAULT-OFF)', () => {
    expect(classifyTuiChatIntent('도구 쓰지 말고 답해: … 첫 줄을 그대로 옮기고', { seat: true }).route).toBe('읽기·분석');
    expect(classifyTuiChatIntent('도구 쓰지 말고 답해: … 첫 줄을 그대로 옮기고', { seat: true }).goalLoop).toBe(false);
  });

  test('real write verbs still route to 코딩·구현', () => {
    expect(classifyTuiChatIntent('파일을 그대로 옮겨줘').route).toBe('코딩·구현');
    expect(classifyTuiChatIntent('파일을 다른 폴더로 옮기고').route).toBe('코딩·구현');
    expect(classifyTuiChatIntent('지워줘').route).toBe('코딩·구현');
    expect(classifyTuiChatIntent('도구 쓰지 말고 파일을 지워줘').route).toBe('코딩·구현');
    expect(classifyTuiChatIntent('도구 쓰지 말고 답해: 첫 줄을 그대로 옮기고 파일을 지워줘').route).toBe('코딩·구현');
    expect(classifyTuiChatIntent('첫 줄을 그대로 옮기고 다음 명령을 실행해').route).toBe('코딩·구현');
    expect(classifyTuiChatIntent('첫 줄 요약하고 파일을 그대로 옮겨').route).toBe('코딩·구현');
    expect(classifyTuiChatIntent('문서의 첫 줄을 그대로 옮기고').route).toBe('코딩·구현');
    expect(classifyTuiChatIntent('도구 쓰지 말고 첫 줄을 그대로 옮기고').route).toBe('코딩·구현');
    expect(classifyTuiChatIntent('도구 쓰지 말고 답해: 파일의 첫 줄을 그대로 옮기고').route).toBe('읽기·분석');
  });
});

describe('TUI-FINAL-ANSWER-COMPLETION · 숫자 상태 조회는 자리에서도 한 턴 답변', () => {
  test.each([
    '현재 상태 값은 3이야?',
    'S5 상태 값이 3 맞아?',
    '상태 값 3인지 확인해줘',
  ])('seat lookup «%s» does not open a goal loop or request UpdateGoal', (question) => {
    const verdict = classifyTuiChatIntent(question, { seat: true });
    expect(verdict).toMatchObject({ route: '조회', goalLoop: false });
  });
});
