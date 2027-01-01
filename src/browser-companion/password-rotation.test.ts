import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { rotatePassword } from './password-rotation.js';
import { liveSiteVault } from './site-vault.js';
import { currentBackendId, getSecretAsync, setSecretAsync, useBackend } from '../nexus/config/secrets/index.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import type { Cdp } from '../browser-shared/browser-agent-actions.js';

// source: graphs/policies/browser-new-password.yaml
const siteLimit = 16;
test('constrained rotation respects a 16-character limit and preserves extension behavior', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rotation-limit-'));
  const prior = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource(), backend = currentBackendId();
  const host = 'shop.invalid', id = `site:${host}:password`, old = 'old-fixture-value';
  const dom = new JSDOM(`<form><input type="password" autocomplete="current-password"><input type="password" autocomplete="new-password" maxlength="${siteLimit}"></form>`, { url: `https://${host}`, runScripts: 'outside-only' });
  const field = dom.window.document.querySelector<HTMLInputElement>('[autocomplete="new-password"]')!;
  const cdp: Cdp = async (method, params) => {
    if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'frame' } } };
    if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
    if (method === 'Runtime.evaluate') return { result: { objectId: 'field' } };
    if (method === 'Runtime.callFunctionOn') {
      const fn = dom.window.eval(`(${params!.functionDeclaration})`) as (...args: unknown[]) => unknown;
      return { result: { value: fn.apply(field, ((params!.arguments ?? []) as { value: unknown }[]).map(a => a.value)) } };
    }
    return {};
  };
  try {
    setElanousConfigDir(root); useBackend('file');
    await setSecretAsync(id, old);
    const vault = liveSiteVault({ idPrefix: 'site:', usernameSuffix: ':username', passwordSuffix: ':password', httpHosts: [] }, { provider: 'local' } as never);
    const result = await rotatePassword(cdp, host, vault, async () => true, false);
    expect(result.submitted).toBe(false);
    expect(await getSecretAsync(id)).toBe(old);
    expect(field.value.length).toBeLessThanOrEqual(16);
    const revision = JSON.parse((await getSecretAsync(result.revision))!) as { previous: string; next: string };
    expect(revision.previous).toBe(old);
    expect(revision.next).toBe(field.value);
  } finally {
    dom.window.close(); useBackend(backend);
    if (prior) setElanousConfigDir(prior, source); else resetElanousConfigDir();
    rmSync(root, { recursive: true, force: true });
  }
});
