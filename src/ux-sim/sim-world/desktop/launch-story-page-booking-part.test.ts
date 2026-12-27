import { expect, test } from 'bun:test';
import { runSimKit } from '../../simkit/run.js';
import { pageOfChat } from '../../../works/chat-part.js';

// Changes: tests only — this PR exercises an existing booking flow without changing product behavior.
test('page selection refuses missing and incomplete chat pages', () => {
  expect(pageOfChat([])).toBeNull();
  expect(pageOfChat([{ role: 'assistant', content: '```html-page\n<html>incomplete\n```' }])).toBeNull();
  expect(pageOfChat([{ role: 'user', content: '```html-page\n<!doctype html><html><head><title>Oak</title></head><body>Oak</body></html>\n```' }])).toBeNull();
});

test('the chat page is handed to a booking work in both engines', async () => {
  const result = await runSimKit({ ref: 'desktop/LAUNCH-STORY-PAGE-BOOKING-PART', seeds: [1, 2, 3], engine: 'both', isolate: 'inline' });
  expect(result.receipt.verdict).toBe('green');
  expect(result.receipt.totals.runs).toBe(3);
  expect(result.receipt.totals.pass).toBe(3);
}, 120_000);
