import { expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AskSheet } from './AskSheet';
import type { AppCard } from '@/lib/my-apps/client';

test('an unregistered browser sees registration guidance, not the publish approval', () => {
  const app = { title: 'Demo', previewVersion: { version: 4, base: 3, sha: 'preview' } } as AppCard;
  const html = renderToStaticMarkup(createElement(AskSheet, { app, action: 'publish', onApprove() {}, onClose() {}, t: (key: string, values?: Record<string, string | number>) => values ? Object.entries(values).reduce((s, [k, v]) => s.replace(`{${k}}`, String(v)), key) : key }));
  expect(html).toContain('Publish version 4 over version 3');
  expect(html).toContain('Register this phone in Settings');
  expect(html).not.toContain('>Publish</button>');
});
