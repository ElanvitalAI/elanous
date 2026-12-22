import { expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import browserPolicy from '../../../../graphs/policies/desktop-browser.yaml';
import { JSDOM } from 'jsdom';
import { FakeWc } from '../../../../apps/desktop/src/browser-pane-test-fixture';
import { parseBindings, protectedTabs, transferHandle } from '../../../../apps/desktop/src/browser-vault-handles';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir';
import { currentBackendId, getSecretAsync, setSecretAsync, useBackend } from '../../../nexus/config/secrets';
import { secretsPath } from '../../../nexus/config/paths';
import { setSecretFileSyncHooksForTest } from '../../../nexus/config/secrets/file-backend';
import { DPAPI_FORMAT } from '../../../nexus/config/secrets/dpapi-envelope';
import type { WritableDpapi } from '../../../platform/dpapi-node';
import type { Cdp } from '../../../browser-shared/browser-agent-actions';

const native = process.platform === 'win32';
test(`BROWSER-WIN-VAULT-HANDLES · ${native ? 'Windows CurrentUser' : 'synthetic DPAPI'} · Bun → desktop fill → capture → Bun`, async () => {
  const home = mkdtempSync(join(tmpdir(), 'win-handles-'));
  const previous = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource(), backend = currentBackendId();
  const host = randomUUID() + '.invalid', url = `https://${host}/login`;
  const password = randomUUID(), token = randomUUID();
  const login = { name: `site:${host}:password`, selector: '#login', operation: 'fill', url };
  const capture = { name: `site:${host}:token`, selector: '#token', operation: 'capture', url };
  const bindings = parseBindings([login, capture]);
  const wc = Object.assign(new FakeWc(), { session: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, on() {} } });
  wc.url = url;
  protectedTabs.set(wc, new URL(url).origin);
  const page = new JSDOM('<input id="login" type="password"><code id="token"></code>', { url, runScripts: 'outside-only' }).window;
  const field = page.document.querySelector('input')!;
  field.oninput = () => { page.document.querySelector('code')!.textContent = token; };
  const cdp: Cdp = async (method, params) => {
    expect(method).toBe('Runtime.callFunctionOn');
    const fn = page.eval('(' + params!.functionDeclaration + ')');
    if (typeof fn !== 'function') throw new Error('Expected a CDP function');
    const args = params!.arguments as { value: unknown }[];
    return { result: { value: fn(...args.map(a => a.value)) } };
  };
  const reverse = (bytes: Uint8Array) => Buffer.from(bytes).reverse();
  const fixture = { available: () => true, protect: reverse, unprotect: reverse };
  const adapter: WritableDpapi = { available: fixture.available, async protect(b) { return reverse(b); }, async unprotect(b) { return reverse(b); } };
  const run = (grant: typeof login, windows = native ? undefined : adapter) => transferHandle(
    cdp, 1, wc, bindings, grant === login ? 'fill' : 'capture',
    { secretRef: grant.name, selector: grant.selector }, 'sim', home, windows,
  );
  try {
    setElanousConfigDir(home);
    useBackend('file');
    if (!native) setSecretFileSyncHooksForTest({ platform: 'win32', dpapi: fixture });
    await setSecretAsync(login.name, password);
    const path = secretsPath(), before = readFileSync(path, 'utf8');
    expect(JSON.parse(before).protection).toBe(DPAPI_FORMAT);
    const result = [await run(login)];
    expect(field.value === password).toBe(true);
    result.push(await run(capture));
    expect(await getSecretAsync(capture.name) === token).toBe(true);
    expect(await getSecretAsync(login.name) === password).toBe(true);
    const after = readFileSync(path, 'utf8'), backup = readFileSync(path + '.bak', 'utf8');
    expect(JSON.parse(backup).secrets).toEqual(JSON.parse(before).secrets);
    const audit = readFileSync(join(home, '.elanous', 'desktop', 'browser-vault.jsonl'), 'utf8');
    for (const value of [password, token]) expect((after + backup + audit + JSON.stringify(result)).includes(value)).toBe(false);
    const empty = JSON.stringify({ ...JSON.parse(before), secrets: {} });
    writeFileSync(path, empty);
    page.document.querySelector('code')!.textContent = randomUUID();
    const broken = { ...adapter, async protect() { throw new Error(token); } };
    await expect(run(capture, broken)).rejects.toThrow('Protected browser operation unavailable');
    expect(readFileSync(path, 'utf8')).toBe(empty);
    const racing = { ...adapter, async protect(bytes: Uint8Array) {
      writeFileSync(path, after);
      return reverse(bytes);
    } };
    await expect(run(capture, racing)).rejects.toThrow('Protected browser operation unavailable');
    expect(readFileSync(path, 'utf8') === after).toBe(true);
    expect(readFileSync(path + '.bak', 'utf8') === backup).toBe(true);
    writeFileSync(path, JSON.stringify({ version: JSON.parse(before).version, secrets: {} }));
    await expect(run(capture)).rejects.toThrow('Protected browser operation unavailable');
    expect(JSON.parse(readFileSync(path, 'utf8')).secrets).toEqual({});
  } finally {
    if (!native) setSecretFileSyncHooksForTest(null);
    page.close();
    useBackend(backend);
    if (previous) setElanousConfigDir(previous, source);
    else resetElanousConfigDir();
    rmSync(home, { recursive: true, force: true });
  }
}, browserPolicy.agent.request_timeout_ms);
