import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, createElement } from 'react';
import { parseHTML } from 'linkedom';
import type { BoundedInterviewCard, BoundedInterviewReply } from '../../../../../../src/graph-runner/app-build/bounded-interview';
import { AppQuestionCard } from './AppQuestionCard';

const card: BoundedInterviewCard = {
  schemaVersion: 1, mode: 'bounded', round: 1, assumptionsTitle: 'Assumptions', noFollowUpAllowed: true,
  assumptions: [{ id: 'a1', statement: 'assumed: Korean UI', source: 'assumed' }],
  actions: { acceptRecommendedLabel: 'accept', editAssumptionLabel: 'edit' },
  questions: ['audience', 'purpose', 'payments', 'runtime'].map(id => ({ id, prompt: id, options: [{ id: 'yes', label: `${id} yes` }, { id: 'no', label: `${id} no` }], recommendedOptionId: 'yes' })),
};
const originals = { window: globalThis.window, document: globalThis.document, HTMLElement: globalThis.HTMLElement, Node: globalThis.Node, Event: globalThis.Event, act: (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT };
let root: import('react-dom/client').Root;
let host: HTMLElement;
beforeEach(async () => {
  const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
  Object.assign(globalThis, { window, document: window.document, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.getElementById('root')!;
  root = (await import('react-dom/client')).createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); Object.assign(globalThis, originals); (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = originals.act; });

function button(text: string): HTMLButtonElement { const found = [...host.querySelectorAll('button')].find(item => item.textContent?.includes(text)); if (!found) throw new Error(`Expected button ${text}; observed ${host.textContent}`); return found as HTMLButtonElement; }

test('four presses and send retain the selected ids as a read-only card', async () => {
  const replies: BoundedInterviewReply[] = [];
  await act(async () => root.render(createElement(AppQuestionCard, { card, onSubmit: reply => { replies.push(reply); return true; } })));
  for (const id of ['audience', 'purpose', 'payments', 'runtime']) await act(async () => button(`${id} no`).click());
  await act(async () => button('Build with these choices').click());
  expect(replies).toEqual([{ kind: 'answered', selectedOptions: { audience: 'no', purpose: 'no', payments: 'no', runtime: 'no' } }]);
  expect(host.querySelectorAll('button[aria-pressed="true"]').length).toBe(4);
  expect([...host.querySelectorAll('fieldset')].every(field => field.hasAttribute('disabled'))).toBe(true);
});

test('active conditional recommendations remain marked after accepting', async () => {
  const withConditional: BoundedInterviewCard = { ...card, conditionalQuestions: [{ when: { audience: 'yes' }, question: { id: 'capacity', prompt: 'capacity', options: [{ id: 'small', label: 'small' }, { id: 'large', label: 'large' }], recommendedOptionId: 'small' } }] };
  await act(async () => root.render(createElement(AppQuestionCard, { card: withConditional, reply: { kind: 'accept-recommended' }, onSubmit: () => false })));
  expect(button('small').getAttribute('aria-pressed')).toBe('true');
});

test('recommendation is submitted only once and remains marked', async () => {
  const replies: BoundedInterviewReply[] = [];
  await act(async () => root.render(createElement(AppQuestionCard, { card, onSubmit: reply => { replies.push(reply); return true; } })));
  const accept = button('Decide for me');
  await act(async () => { accept.click(); accept.click(); });
  expect(replies).toEqual([{ kind: 'accept-recommended' }]);
  expect(host.querySelectorAll('button[aria-pressed="true"]').length).toBe(4);
});
