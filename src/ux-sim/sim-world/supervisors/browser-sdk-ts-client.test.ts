import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateBrowserSdk } from '../../../../scripts/generate-browser-sdk.js';
import { createBrowser } from '../../../../packages/elanous-browser/index.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './browser-sdk-ts-client.js';

test('SDK generated types match every catalog schema', () => {
  expect(readFileSync(new URL('../../../../packages/elanous-browser/generated.ts', import.meta.url), 'utf8')).toBe(generateBrowserSdk());
});

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const root = mkdtempSync(join(tmpdir(), 'browser-sdk-'));
  try {
    const result = await scene.run({ universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// Compile-time consumer contract, checked by the changed-file typecheck.
function typedConsumer() {
  const browser = createBrowser(async () => ({ ok: true }));
  browser.state();
  browser.click({ selector: 'button' });
  // @ts-expect-error click requires a selector
  browser.click({});
  // @ts-expect-error state does not accept arbitrary arguments
  browser.state({ unknown: true });
  // @ts-expect-error enums retain the catalog choices
  browser.press_key({ key: 'Unlisted' });
}
void typedConsumer;
