import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appCardFromToolOutput } from '../../maturity/desktop-apps.js';
import { createAppCatalogStore } from './app-catalog.js';
import { appCardTool, dispatchAppCard } from './app-card-tool.js';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const manifest = { id: 'photo-booth', name: 'Photo Booth', icon: '📸', publisher: 'Instructor', description: 'Take a photo.', permissions: ['camera'], entry: 'https://photo-booth--kd.elanous.app/' };

test('«Open Photo Booth» → the tool answers one card the chat can read back · an unknown name says so', () => {
  const r = mkdtempSync(join(tmpdir(), 'app-card-tool-'));
  roots.push(r);
  const store = createAppCatalogStore(r);
  store.addShared({ via: { code: 'ELN-KDCL-ASS2', name: 'KD class' }, relay: 'https://relay.test', manifest });
  store.listInMarket({ manifest: { ...manifest, id: 'photo-filters', name: 'Photo Filters', permissions: [] } });
  expect(appCardTool.name).toBe('app_card');
  const found = dispatchAppCard({ name: 'photo booth' }, r);
  const card = appCardFromToolOutput(found);
  expect([card?.id, card?.publisher, card?.needsConsent, found.output]).toEqual(['photo-booth', 'Instructor · KD class', true, 'Here is Photo Booth. Click Run to open it.']);
  // The same answer as MCP text content (how some paths carry it) reads back too.
  expect(appCardFromToolOutput({ content: [{ type: 'text', text: JSON.stringify(found) }] })?.id).toBe('photo-booth');
  expect(dispatchAppCard({ name: 'spreadsheet' }, r)).toEqual({ output: 'No app called «spreadsheet» was found in your apps, apps shared with you, or the marketplace.' });
  expect(dispatchAppCard({}, r)).toEqual({ output: 'Say which app to open.' });
  // A publisher or a description word never picks an app: «Instructor» and «photo.» are not app names here.
  expect(dispatchAppCard({ name: 'Instructor' }, r).appCard).toBeUndefined();
  expect(dispatchAppCard({ name: 'take a photo' }, r).appCard).toBeUndefined();
  expect(appCardFromToolOutput(dispatchAppCard({ name: 'booth' }, r))?.id).toBe('photo-booth');
});

test('a card that does not read (bad entry, bad source) is not a card', () => {
  const card = { id: 'x', name: 'X', icon: '•', publisher: 'P', description: 'D', consent: '', entry: 'https://x.elanous.app/', consentKey: 'k', source: 'market', permissions: [] };
  expect(appCardFromToolOutput({ appCard: card })?.id).toBe('x');
  expect(appCardFromToolOutput({ appCard: { ...card, entry: 'javascript:alert(1)' } })).toBeUndefined();
  expect(appCardFromToolOutput({ appCard: { ...card, source: 'elsewhere' } })).toBeUndefined();
  expect(appCardFromToolOutput('not json')).toBeUndefined();
});
