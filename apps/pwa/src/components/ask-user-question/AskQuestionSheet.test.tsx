// QUESTION-CARD-IN-SCREEN-LANGUAGE — the card that asks the person speaks the language of the screen, and its answer keeps the asked words.
import { afterEach, expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { Dialog } from '@/components/ui/dialog';
import { AskQuestionSheetBody } from './AskQuestionSheet';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let tree: ReactTestRenderer | undefined;
const own = Object.getOwnPropertyDescriptor(navigator, 'language');
afterEach(async () => {
  await act(async () => tree?.unmount()); tree = undefined;
  if (own) Object.defineProperty(navigator, 'language', own); else Reflect.deleteProperty(navigator, 'language');
});
const show = async (language: string, onSubmit: (answer: unknown) => void = () => {}, count = 1) => {
  Object.defineProperty(navigator, 'language', { configurable: true, value: language });
  const request = { questions: Array.from({ length: count }, (_, i) => ({ id: `tone-${i}`, header: '7', question: '7?', multiSelect: true, options: [{ label: '1', description: '1' }] })) };
  await act(async () => { tree = create(<Dialog open={false}><AskQuestionSheetBody request={request as never} onSubmit={onSubmit} onCancel={() => {}} onChatAboutThis={() => {}} /></Dialog>); });
  return JSON.stringify(tree!.toJSON());
};

test('the buttons and the own-answer row follow the screen language', async () => {
  const korean = await show('ko-KR');
  for (const word of ['채팅으로 답하기', '취소', '보내기', '직접 적기', '여러 개 고를 수 있어요']) expect(korean).toContain(word);
  expect(korean).not.toMatch(/Submit|Cancel|Chat about|Other|Type your|Choose/);
  await act(async () => tree!.unmount()); tree = undefined;
  const english = await show('en-US');
  for (const word of ['Chat about this', 'Cancel', 'Submit', 'Other']) expect(english).toContain(word);
  expect(english).not.toMatch(/[가-힣]/);
});

test('several questions: the title and the count too', async () => {
  const korean = await show('ko-KR', () => {}, 2);
  expect(korean).toContain('골라 주세요');
  expect(korean).toContain('질문 2개');
  expect(korean).not.toMatch(/Pick options|questions/);
  await act(async () => tree!.unmount()); tree = undefined;
  expect(await show('en-US', () => {}, 2)).toContain('2 questions');
});

test('the answer sent back is the chosen label, not a translated word', async () => {
  const sent: unknown[] = [];
  await show('ko-KR', (answer) => { sent.push(answer); });
  await act(async () => { tree!.root.findAll((n) => n.type === 'button' && n.props.role === 'checkbox')[0]!.props.onClick(); });
  await act(async () => { tree!.root.findAll((n) => n.type === 'button' && n.children.includes('보내기'))[0]!.props.onClick(); });
  expect(JSON.stringify(sent)).toContain('"1"');
});
