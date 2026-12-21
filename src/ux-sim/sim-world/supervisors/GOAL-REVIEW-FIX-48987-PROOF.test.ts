import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BrowserPane } from '../../../../apps/desktop/src/browser-pane';
import { browserWindowRig, FakeWc } from '../../../../apps/desktop/src/browser-pane-test-fixture';
import { defaultOtpDeps } from '../../../../apps/desktop/src/browser-otp';

test('a failed authenticator dialog hands the tab back without reading a seed or accepting a parallel action', async () => {
  const home = mkdtempSync(join(tmpdir(), 'otp-dialog-'));
  const previous = FakeWc.hook;
  try {
    const url = 'https://login.example/verify';
    const deps = defaultOtpDeps('linux', home, async () => '');
    let reads = 0;
    deps.totpVault = { async has() { return true; }, async read() { reads++; return undefined; } };
    let refusal = '';
    const { win, electron } = browserWindowRig({ dialogResponse: async () => {
      try { await pane.agentAction('snapshot', {}); }
      catch (error) { refusal = String(error); }
      throw new Error('dialog closed');
    } });
    const pane: BrowserPane = new BrowserPane(win, electron, () => {}, home, undefined, undefined, undefined, undefined, deps);
    FakeWc.hook = (method, params) => {
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
      if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
      if (method === 'Runtime.evaluate' && String(params?.expression).includes('return { kind: found.kind')) {
        return { result: { value: { host: new URL(url).hostname, kind: 'single', count: 1 } } };
      }
    };
    await pane.agentAction('open', { url });
    await expect(pane.agentAction('otp', {})).rejects.toThrow('person will enter');
    expect(refusal).toContain('consent dialog');
    expect(reads).toBe(0);
    expect(await pane.agentAction('state', {})).toMatchObject({ handoff: { mode: 'handed-off', reason: '2fa' } });
  } finally {
    FakeWc.hook = previous;
    rmSync(home, { recursive: true, force: true });
  }
});
