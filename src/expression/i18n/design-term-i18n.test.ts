import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { messagesKo } from './messages.ko';
import { messagesEn } from './messages.en';
import { lintWeaveTerms as lint } from './design-term-lint';

const banned = '캔버스';

test('Weave labels and message keys reject the retired term', () => {
  expect(lint(messagesKo)).toEqual([]);
  expect(lint(messagesEn)).toEqual([]);
  expect(lint({ synthetic: `새 ${banned}` })).toEqual(['synthetic']);
  expect(readFileSync('apps/pwa/src/components/workflows/WorkflowsPanel.tsx', 'utf8')).not.toContain(banned);
});

test('Design tabs have the pinned labels', () => {
  const source = readFileSync('apps/pwa/src/components/design/DesignTabs.tsx', 'utf8');
  expect([...source.matchAll(/label: '([^']+)'/g)].map((m) => m[1])).toEqual(['Canvas', 'Board', 'Check']);
});
