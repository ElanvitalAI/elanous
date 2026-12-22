// BROWSER-SPACE-SNAPSHOT-RESTORE — the gate covers desktop-browser.yaml only when a changed test imports it.
import { expect, test } from 'bun:test';
import shipped from './desktop-browser.yaml';
import { desktopBrowserPolicy } from '../../apps/desktop/src/browser-pane-policy';

test('the shipped desktop browser pack names the space snapshot file and byte ceiling', () => {
  const spaces = (shipped as { spaces?: { snapshot_file?: string; snapshot_max_bytes?: number } }).spaces;
  expect(spaces?.snapshot_file).toBe('.elanous/desktop/browser-space-snapshot.json');
  expect(spaces?.snapshot_max_bytes).toBe(65536);
  const policy = desktopBrowserPolicy();
  expect(policy.spaces.snapshotFile).toBe('.elanous/desktop/browser-space-snapshot.json');
  expect(policy.spaces.snapshotMaxBytes).toBe(65536);
});
