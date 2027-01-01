// PWA mirror PR 2 — QuickSetupCard contract test.
//
// React Testing isn't wired in the PWA bun test environment (per the
// existing NexusClientProvider.test.tsx convention), so this file
// only asserts the export contract. The deeper behaviour is exercised
// transitively by:
//   - apps/pwa/src/nexus/client.test.ts (the GET endpoint wire)
//   - test/nexus-chat-backend-detection-api.test.ts (the body shape)

import { describe, expect, test } from 'bun:test';

import { screenWords } from '@/lib/screen-words';
import { buildQuickSetupSnapshot } from '../../../../../src/nexus/chat/quick-setup';
import { QuickSetupCard, pathHint } from './QuickSetupCard';
import { inScreenLanguage } from './SettingsPanel';

describe('QuickSetupCard — PR 2 mount surface', () => {
  test('exports a QuickSetupCard component', () => {
    expect(typeof QuickSetupCard).toBe('function');
  });
});

test('the ways the service names have no Korean on an English screen, and Korean on a Korean one', () => {
  const paths = buildQuickSetupSnapshot({ envSource: {}, tokenLookup: () => null }).entries.flatMap(entry => entry.paths);
  expect(paths).toHaveLength(3);
  for (const path of paths) {
    expect(pathHint(path, (text, values) => screenWords(text, false, values))).not.toMatch(/[가-힣{}]/u);
    expect(pathHint(path, (text, values) => screenWords(text, true, values))).toMatch(/[가-힣]/u);
  }
});

test('a tool described in Korean shows its name alone on an English screen', () => {
  expect(inScreenLanguage('예약을 관리한다', false)).toBeUndefined();
  expect(inScreenLanguage('예약을 관리한다', true)).toBe('예약을 관리한다');
  expect(inScreenLanguage('Reads a file', false)).toBe('Reads a file');
});
