import { expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { FakeWc, rig } from '../../../../apps/desktop/src/browser-pane-test-fixture.js';
import { desktopBrowserPolicy } from '../../../../apps/desktop/src/browser-pane-policy.js';
import { fileProfileStore, parseProfilesPolicy } from '../../../browser-contract/profiles.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { currentBackendId, setSecretAsync, useBackend } from '../../../nexus/config/secrets/index.js';

test('BROWSER-ORIGIN-REBIND-BEFORE-FILL · protected desktop login across navigation and account changes', async () => {
  const home = mkdtempSync(join(tmpdir(), 'rebind-'));
  const config = join(home, '.elanous');
  const previous = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource(), backend = currentBackendId();
  const policy = desktopBrowserPolicy();
  const { idPrefix, passwordSuffix } = policy.credentials;
  const host = randomUUID(), account = randomUUID(), canary = randomUUID();
  const url = `https://${host}/login`, selector = '#password';
  const fill = { secretRef: idPrefix + host + passwordSuffix, selector };
  const dom = new JSDOM('<input type="password" id="password">', { url, runScripts: 'outside-only' });
  const parent = new JSDOM('', { url });
  const field = dom.window.document.querySelector('input')!;
  try {
    setElanousConfigDir(config);
    useBackend('file');
    await setSecretAsync(fill.secretRef, canary);
    const vault = join(config, 'vault');
    mkdirSync(vault, { recursive: true });
    writeFileSync(join(vault, 'renewal-recipes.json'), JSON.stringify([
      { url, name: idPrefix + host + ':token', selector: '#token', fill: { selector, account } },
    ]));
    const { pane, views, logs } = rig({ home });
    const store = fileProfileStore(config, parseProfilesPolicy());
    const bind = (identity: string) => store.write({ profiles: { [host]: {
      name: host, owner: host, partition: pane['partitionForSpace']('agent'), aside: { profile: host, account: identity },
      createdAt: new Date().toISOString(), sites: {},
    } } });
    const opened = pane.bridgeStep('open', { url });
    const wc = views[1]!;
    wc.wall.passwordFields = 1;
    const session = pane['electron'].session.fromPartition(pane['partitionForSpace']('agent'));
    Object.assign(wc, { session });
    pane['electron'].session.fromPartition = () => session;
    const outputs: unknown[] = [await opened];
    let deliveries = 0;
    let afterProbe = () => {};
    FakeWc.hook = (method, params) => {
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: host } } };
      if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
      if (method !== 'Runtime.callFunctionOn') return;
      const args = (params!.arguments as { value: unknown }[]).map(a => a.value);
      if (args.includes(canary)) deliveries++;
      const fn = dom.window.eval('(' + params!.functionDeclaration + ')');
      if (typeof fn !== 'function') throw new Error('Invalid CDP function');
      const value = fn(...args);
      if (!args.includes(canary)) afterProbe();
      return { result: { value } };
    };
    const denied = async () => {
      await expect(pane.bridgeStep('fill', fill)).rejects.toThrow('Protected');
      expect(field.value === '').toBe(true);
    };
    bind(randomUUID());
    await denied();
    bind(account);
    // The renderer has navigated while the desktop's cached tab URL still matches.
    for (const next of [`https://${randomUUID()}/login`, url + '/other', url.replace('https:', 'http:')]) {
      dom.reconfigure({ url: next });
      await denied();
    }
    dom.reconfigure({ url, windowTop: parent.window });
    await denied();
    dom.reconfigure({ windowTop: dom.window });
    afterProbe = () => bind(randomUUID());
    await denied();
    expect(deliveries).toBe(0);
    bind(account);
    // A redirect between the probe and write must still leave the field empty.
    afterProbe = () => dom.reconfigure({ url: `https://${randomUUID()}/` });
    await denied();
    dom.reconfigure({ url });
    afterProbe = () => {};
    outputs.push(await pane.bridgeStep('fill', fill));
    expect(field.value === canary).toBe(true);
    for (const action of ['snapshot', 'screenshot', 'handoff'] as const) {
      await expect(pane.bridgeStep(action, { demoId: host })).rejects.toThrow('Protected');
    }
    outputs.push(await pane.bridgeStep('state', {}), await pane['worldPageContext'](true));
    const audit = readFileSync(join(config, 'desktop', 'browser-vault.jsonl'), 'utf8');
    expect(JSON.stringify({ logs, outputs, audit }).includes(canary)).toBe(false);
  } finally {
    FakeWc.hook = null;
    dom.window.close();
    parent.window.close();
    useBackend(backend);
    if (previous) setElanousConfigDir(previous, source); else resetElanousConfigDir();
    rmSync(home, { recursive: true, force: true });
  }
});
