import { mkdirSync, readFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { DESKTOP_SECRET_HEADER, issueDesktopSecret, shouldAttachDesktopSecret, tryIssueDesktopSecret, verifyDesktopSecretHeader } from '../../../boot/desktop-secret.js';
import { DEFAULT_NEXUS_HTTP_PORT } from '../../../nexus/default-port.js';
import { desktopBrowserDiscoveryDir } from '../../../tool-runtime/desktop-browser-runtimes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SECURITY-FU-51347-PROOF', title: 'Desktop secret refuses an existing path',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'desktop-home');
    const dir = desktopBrowserDiscoveryDir(home);
    mkdirSync(dir, { recursive: true });
    const target = join(ctx.universeRoot, 'untouched');
    await Bun.write(target, 'synthetic existing data');
    const path = join(dir, `desktop-secret-${process.pid}.json`);
    symlinkSync(target, path);
    const issued = tryIssueDesktopSecret(home, () => {});
    if (issued !== null || readFileSync(target, 'utf8') !== 'synthetic existing data') return simWorldFailure('existing path was overwritten', 'security');
    const cleanHome = join(ctx.universeRoot, 'clean-home');
    const handle = issueDesktopSecret(cleanHome);
    try {
      const req = new Request('http://127.0.0.1/v1/acp', { headers: { [DESKTOP_SECRET_HEADER]: handle.token } });
      if (!verifyDesktopSecretHeader(req, cleanHome)) return simWorldFailure('valid desktop rejected', 'security');
      if (shouldAttachDesktopSecret(`ws://127.0.0.1:${DEFAULT_NEXUS_HTTP_PORT}/v1/voice/ws`, `http://127.0.0.1:${DEFAULT_NEXUS_HTTP_PORT}`) !== false) return simWorldFailure('unrelated route changed', 'edge');
    } finally { handle.remove(); }
    ctx.recorder.event('desktop.secret.review', { existing: 'refused', valid: 'accepted', unrelated: 'unchanged' });
    return { ok: true };
  },
}];
