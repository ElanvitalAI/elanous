import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BrowserPane } from '../../../../apps/desktop/src/browser-pane.js';
import { readManifest } from '../../../../apps/desktop/src/browser-extensions.js';
import { simWorldScenarios } from './GOAL-BROWSER-SCENE-E-EXT-INSTALL-PROOF.js';

async function run(index = 0) {
  const universeRoot = mkdtempSync(join(tmpdir(), 'scene-e-'));
  try {
    return await simWorldScenarios[index]!.run({ universeRoot, recorder: { event() {} } } as never);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}

test('Scene E is green through the real store menu and has a pinned expect row', async () => {
  const root = join(import.meta.dir, '../../worlds');
  const slug = 'goal-browser-scene-e-ext-install-proof';
  const id = 'GOAL-BROWSER-SCENE-E-EXT-INSTALL-PROOF';
  expect(readFileSync(join(root, 'packs/supervisors', `${slug}.yaml`), 'utf8')).toContain(`id: ${id}`);
  const expectations = JSON.parse(readFileSync(join(root, 'expect/supervisors', `${slug}.json`), 'utf8'));
  expect(expectations.entries[`supervisors/${id}`].expect).toBe('green');
  for (const [index, scene] of simWorldScenarios.entries()) {
    expect(expectations.entries[`supervisors/${scene.id}`].expect).toBe('green');
    expect(await run(index)).toEqual({ ok: true });
  }
});

test('mutation: disabling the real popup opener makes the same Scene E red', async () => {
  const proto = BrowserPane.prototype as unknown as { openExtensionPage: (...args: unknown[]) => void };
  const original = proto.openExtensionPage;
  try {
    proto.openExtensionPage = () => {};
    for (const index of simWorldScenarios.keys()) {
      const result = await run(index);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toContain('one action opens the installed popup');
    }
  } finally { proto.openExtensionPage = original; }
});

test('manifest popup supports MV3 action and MV2 browser_action; absent or empty means no action', () => {
  for (const [manifest_version, key] of [[3, 'action'], [2, 'browser_action']] as const) {
    for (const value of ['popup.html', '', ' ', null, 7]) {
      const manifest = readManifest(JSON.stringify({ manifest_version, name: 'Helper', version: '1', [key]: { default_popup: value } }));
      expect('refused' in manifest).toBe(false);
      if (!('refused' in manifest)) expect(manifest.actionPopup).toBe(value === 'popup.html' ? value : null);
    }
  }
});
