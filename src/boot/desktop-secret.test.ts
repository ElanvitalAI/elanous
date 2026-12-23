import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DESKTOP_SECRET_HEADER, issueDesktopSecret, tryIssueDesktopSecret, shouldAttachDesktopSecret, verifyDesktopSecretHeader } from './desktop-secret.js';
import { createWsBridge } from './ws-bridge.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tempHome = () => { const d = mkdtempSync(join(tmpdir(), 'desk-secret-')); dirs.push(d); return d; };

test('issueDesktopSecret creates a verifiable 0600 secret and removes it on cleanup', () => {
  const home = tempHome();
  const handle = issueDesktopSecret(home);
  const goodReq = new Request('http://127.0.0.1:31415/v1/acp', { headers: { [DESKTOP_SECRET_HEADER]: handle.token } });
  const badReq = new Request('http://127.0.0.1:31415/v1/acp', { headers: { [DESKTOP_SECRET_HEADER]: 'wrong' } });
  expect(verifyDesktopSecretHeader(goodReq, home)).toBe(true);
  expect(verifyDesktopSecretHeader(badReq, home)).toBe(false);
  handle.remove();
  expect(verifyDesktopSecretHeader(goodReq, home)).toBe(false);
});

test('shouldAttachDesktopSecret only attaches on loopback /v1/acp for the active daemon origin', () => {
  expect(shouldAttachDesktopSecret('ws://127.0.0.1:31415/v1/acp', 'http://127.0.0.1:31415')).toBe(true);
  expect(shouldAttachDesktopSecret('ws://127.0.0.1:31415/v1/voice/ws', 'http://127.0.0.1:31415')).toBe(false);
  expect(shouldAttachDesktopSecret('https://evil.example/v1/acp', 'http://127.0.0.1:31415')).toBe(false);
});

test('a secret that cannot be written leaves the app running and the door closed', () => {
  const home = join(tempHome(), 'taken');
  writeFileSync(home, 'a file where the folder should be');
  const lines: string[] = [];
  expect(tryIssueDesktopSecret(home, line => lines.push(line))).toBeNull();
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain('screen control stays closed');
  expect(verifyDesktopSecretHeader(new Request('http://127.0.0.1', { headers: { [DESKTOP_SECRET_HEADER]: 'x'.repeat(48) } }), home)).toBe(false);
});

test('ws-bridge refuses localDesktop when only Electron User-Agent is sent, and accepts verified secret', () => {
  const home = tempHome();
  const handle = issueDesktopSecret(home);
  let upgradedState: { localDesktop?: boolean } | undefined;
  const bridge = createWsBridge({
    hostname: '127.0.0.1',
    port: 31415,
    acpOnConnection: async () => {},
    acpAudienceForUpgrade: () => 'operator',
    verifyLocalDesktop: (req) => verifyDesktopSecretHeader(req, home),
  });
  const server = {
    upgrade: (_req: Request, opts?: { data?: unknown }) => { upgradedState = (opts?.data as { state?: { localDesktop?: boolean } })?.state; return true; },
    requestIP: () => ({ address: '127.0.0.1' }),
  };

  // Electron UA without secret -> refused
  bridge.tryUpgrade(new Request('http://127.0.0.1:31415/v1/acp', {
    headers: { upgrade: 'websocket', 'user-agent': 'Mozilla/5.0 Electron/31.0.0' },
  }), server);
  expect(upgradedState?.localDesktop).toBe(false);

  // Valid secret + loopback + no proxy -> accepted
  bridge.tryUpgrade(new Request('http://127.0.0.1:31415/v1/acp', {
    headers: { upgrade: 'websocket', [DESKTOP_SECRET_HEADER]: handle.token },
  }), server);
  expect(upgradedState?.localDesktop).toBe(true);

  // Valid secret + proxy header -> refused
  bridge.tryUpgrade(new Request('http://127.0.0.1:31415/v1/acp', {
    headers: { upgrade: 'websocket', [DESKTOP_SECRET_HEADER]: handle.token, 'x-forwarded-for': '1.2.3.4' },
  }), server);
  expect(upgradedState?.localDesktop).toBe(false);

  handle.remove();
});
