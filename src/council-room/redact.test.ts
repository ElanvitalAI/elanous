import { expect, test } from 'bun:test';
import { redactCouncilText } from './redact.js';
import { buildRoomView } from './view.js';

test('a secret and a customer name are masked in the same way', () => {
  expect(redactCouncilText('set OPENROUTER_API_KEY=sk9fG3hJ2kL8mN1p now')).toBe('set OPENROUTER_API_KEY=*** now');
  expect(redactCouncilText('Acme Corp asked; acme corp again', ['Acme Corp'])).toBe('[customer] asked; [customer] again');
  expect(redactCouncilText('queue 7')).toBe('queue 7');
});

test('minutes and bubbles of a room never carry the secret or the customer name', () => {
  const view = buildRoomView([{ speaker: 'DSP', at: '2026-12-16T21:10:00Z', metrics: [{ name: 'queue', value: 7 }],
    prescription: 'rotate OPENROUTER_API_KEY=sk9fG3hJ2kL8mN1p for Acme Corp', owner: 'TC', stage: 'supply' }],
  { mode: 'replay', dimension: '2d', surface: 'desktop', customers: ['Acme Corp'] });
  const text = [...view.minutes, ...view.turns.map(t => t.bubble)].join('\n');
  expect(text).not.toContain('sk9fG3hJ2kL8mN1p');
  expect(text).not.toContain('Acme');
  expect(text).toContain('OPENROUTER_API_KEY=*** for [customer]');
});
