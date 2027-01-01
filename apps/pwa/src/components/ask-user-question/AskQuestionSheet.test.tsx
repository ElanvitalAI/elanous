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

test('recommended answers are sent once on a double press', async () => {
  const sent: unknown[] = [];
  const request = { questions: [{ id: 'tone', header: 'Tone', question: 'Which?', recommendedIndex: 1, options: [{ label: 'Formal', description: 'A' }, { label: 'Casual', description: 'B' }] }] };
  await act(async () => { tree = create(<Dialog open={false}><AskQuestionSheetBody request={request} onSubmit={answer => sent.push(answer)} onCancel={() => {}} onChatAboutThis={() => {}} /></Dialog>); });
  const button = tree!.root.findAll(n => n.type === 'button' && n.children.includes('Use recommended answers'))[0]!;
  await act(async () => { button.props.onClick(); button.props.onClick(); });
  expect(sent).toEqual([{ answers: { tone: 'Casual' }, answeredBy: 'agent' }]);
});

test('each question is visible and its selected answer is sent with the others', async () => {
  const sent: unknown[] = [];
  const request = { questions: [
    { id: 'color', header: 'Color', question: 'Which color?', options: [{ label: 'Blue', description: '' }, { label: 'Red', description: '' }], includeOther: false },
    { id: 'size', header: 'Size', question: 'Which size?', options: [{ label: 'Small', description: '' }, { label: 'Large', description: '' }], includeOther: false },
  ] };
  Object.defineProperty(navigator, 'language', { configurable: true, value: 'en-US' });
  await act(async () => { tree = create(<Dialog open={false}><AskQuestionSheetBody request={request} onSubmit={(answer) => sent.push(answer)} onCancel={() => {}} onChatAboutThis={() => {}} /></Dialog>); });
  expect(JSON.stringify(tree!.toJSON())).toContain('Which color?');
  expect(JSON.stringify(tree!.toJSON())).toContain('Which size?');
  const options = tree!.root.findAll((n) => n.type === 'button' && n.props.role === 'radio');
  await act(async () => { options[1]!.props.onClick(); options[2]!.props.onClick(); });
  await act(async () => { tree!.root.findAll((n) => n.type === 'button' && n.children.includes('Submit'))[0]!.props.onClick(); });
  expect(sent).toEqual([{ answers: { color: 'Red', size: 'Small' } }]);
});

test('the answer sent back is the chosen label, not a translated word', async () => {
  const sent: unknown[] = [];
  await show('ko-KR', (answer) => { sent.push(answer); });
  await act(async () => { tree!.root.findAll((n) => n.type === 'button' && n.props.role === 'checkbox')[0]!.props.onClick(); });
  await act(async () => { tree!.root.findAll((n) => n.type === 'button' && n.children.includes('보내기'))[0]!.props.onClick(); });
  expect(JSON.stringify(sent)).toContain('"1"');
});

test('conditional question appears on the same sheet only while its parent answer matches', async () => {
  const sent: unknown[] = [];
  const request = { questions: [
    { id: 'audience', header: 'Audience', question: 'Who?', recommendedIndex: 0, includeOther: false, options: [{ label: 'Link', description: '' }, { label: 'Everyone', description: '' }] },
    { id: 'concurrency', header: 'Scale', question: 'How many?', visibleWhen: { audience: 'Everyone' }, recommendedIndex: 0, includeOther: false, options: [{ label: 'Dozens', description: '' }, { label: 'Surge', description: '' }] },
  ] };
  Object.defineProperty(navigator, 'language', { configurable: true, value: 'en-US' });
  await act(async () => { tree = create(<Dialog open={false}><AskQuestionSheetBody request={request} onSubmit={(answer) => sent.push(answer)} onCancel={() => {}} onChatAboutThis={() => {}} /></Dialog>); });
  expect(JSON.stringify(tree!.toJSON())).not.toContain('How many?');
  expect(JSON.stringify(tree!.toJSON())).toContain('Recommended');
  const click = async (label: string) => await act(async () => { tree!.root.findAll(n => n.type === 'button' && n.props.role === 'radio').find(n => n.findAll(child => child.type === 'span' && child.children.includes(label)).length > 0)!.props.onClick(); });
  await click('Everyone');
  expect(JSON.stringify(tree!.toJSON())).toContain('How many?');
  await click('Surge');
  await click('Link');
  expect(JSON.stringify(tree!.toJSON())).not.toContain('How many?');
  await act(async () => { tree!.root.findAll(n => n.type === 'button' && n.children.includes('Submit'))[0]!.props.onClick(); });
  expect(sent).toEqual([{ answers: { audience: 'Link' } }]);
  await click('Everyone');
  expect(JSON.stringify(tree!.toJSON())).toContain('How many?');
  await act(async () => { tree!.root.findAll(n => n.type === 'button' && n.children.includes('Submit'))[0]!.props.onClick(); });
  expect(sent[1]).toEqual({ answers: { audience: 'Everyone', concurrency: 'Surge' } });
});

test('a question of several lines keeps its lines: the first stays above, the table scrolls with the choices', async () => {
  const request = { questions: [{ id: 'film', header: '영상', question: '47초 → 32초\n\n✓ 1. 음\n□ 2. 이제', includeOther: true, options: [{ label: '네', description: 'a' }, { label: '아니요', description: 'b' }] }] };
  await act(async () => { tree = create(<Dialog open={false}><AskQuestionSheetBody request={request as never} onSubmit={() => {}} onCancel={() => {}} onChatAboutThis={() => {}} /></Dialog>); });
  const lines = (text: string) => tree!.root.findAll(n => n.type === 'p' && n.children.includes(text));
  expect(lines('47초 → 32초')).toHaveLength(1);
  expect(lines('✓ 1. 음\n□ 2. 이제')[0]!.props.className).toContain('whitespace-pre-line');
  expect(tree!.root.findAll(n => n.type === 'div' && String(n.props.className).includes('overflow-y-auto'))[0]!.findAll(n => n.children.includes('✓ 1. 음\n□ 2. 이제')).length).toBeGreaterThan(0);
});

const filmCard = { questions: [{ id: 'film', header: '영상 다듬기', question: '표를 글로\n\n✓ 1. 음\n□ 2. 이제', includeOther: true, options: [{ label: '네, 표대로', description: 'a' }, { label: '아니요', description: 'b' }],
  rows: { lead: '47초. 줄을 누르세요.', tally: '✓ {count}곳, {length}초', after: '자막도 넣습니다.', items: [
    { id: '1', text: '1. 음', ticked: true, span: [1, 2] }, { id: '2', text: '2. 이제', ticked: false, span: [1.5, 3] }, { id: '3', text: '3. 어', ticked: true, span: [5, 5.5] }] } }] };
const press = async (word: string) => act(async () => { tree!.root.findAll((n) => n.type === 'button' && n.findAll((c) => c.type === 'span' && c.children.includes(word)).length > 0)[0]!.props.onClick(); });

test('a table to press: each press changes the tick and the sum, and the answer carries the rows as they were left', async () => {
  const sent: unknown[] = [];
  Object.defineProperty(navigator, 'language', { configurable: true, value: 'ko-KR' });
  await act(async () => { tree = create(<Dialog open={false}><AskQuestionSheetBody request={filmCard as never} onSubmit={(answer) => sent.push(answer)} onCancel={() => {}} onChatAboutThis={() => {}} /></Dialog>); });
  const drawn = () => JSON.stringify(tree!.toJSON());
  expect(drawn()).toContain('✓ 2곳, 1.5초');
  expect(drawn()).not.toContain('표를 글로'); // the table is not there a second time as text
  await press('2. 이제');
  expect(drawn()).toContain('✓ 3곳, 2.5초'); // rows that overlap are counted once
  await press('1. 음');
  expect(drawn()).toContain('✓ 2곳, 2.0초');
  await press('네, 표대로');
  await act(async () => { tree!.root.findAll((n) => n.type === 'button' && n.children.includes('보내기'))[0]!.props.onClick(); });
  expect(sent).toEqual([{ answers: { film: '네, 표대로' }, ticked: { film: ['2', '3'] } }]);
});

test('a Korean question on an English screen has Korean buttons too', async () => {
  Object.defineProperty(navigator, 'language', { configurable: true, value: 'en-US' });
  await act(async () => { tree = create(<Dialog open={false}><AskQuestionSheetBody request={{ questions: [{ ...filmCard.questions[0]!, recommendedIndex: 0 }] } as never} onSubmit={() => {}} onCancel={() => {}} onChatAboutThis={() => {}} /></Dialog>); });
  for (const word of ['채팅으로 답하기', '취소', '보내기', '직접 적기', '추천대로 답하기', '추천']) expect(JSON.stringify(tree!.toJSON())).toContain(word);
  expect(JSON.stringify(tree!.toJSON())).not.toMatch(/Submit|Cancel|Chat about|Other|Type your|recommended/);
});
