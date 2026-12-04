import { expect, test } from 'bun:test';
import { organFromPlugin, organPluginShadow } from './elan-organ-plugin-pack.js';

test('ELAN-ORGAN-FROM-PLUGIN: an empty universe installs the research-brief pack → the organ loads from the plugin → signed delivery → remove takes it away', async () => {
  const r = await organFromPlugin();
  expect([r.ok, r.reason ?? '']).toEqual([true, '']);
  expect(r.observed.organ).toEqual({ source: 'plugin:research-brief', errors: [], members: ['resident:dsp:true', 'resident:run-doctor:true', 'task:desk-researcher:true', 'task:report-writer:true'] });
  expect([r.observed.delivered, r.observed.package, r.observed.asked]).toEqual([true, 'package-ok', ['sign-off']]);
}, 30_000);

test('ELAN-ORGAN-PLUGIN-SHADOW: a pack naming a repo organ is listed as shadowed, the repo organ stays', async () => {
  const r = await organPluginShadow();
  expect([r.ok, r.reason ?? '']).toEqual([true, '']);
}, 30_000);
