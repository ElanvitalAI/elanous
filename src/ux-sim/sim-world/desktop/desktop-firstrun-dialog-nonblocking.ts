import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { startBrowserBridge } from '../../../../apps/desktop/src/browser-bridge.js';
import { showStartupDoctorWarning } from '../../../../apps/desktop/src/startup-diagnostics.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-FIRSTRUN-DIALOG-NONBLOCKING',
  title: 'First-run sheet keeps quit and agent bridge responsive',
  async run({ universeRoot, recorder }) {
    // Check the Electron composition as well as exercising the real warning and bridge below:
    // the fake dialog alone cannot establish that production uses a parented asynchronous sheet.
    const main = readFileSync(join(import.meta.dir, '../../../../apps/desktop/src/main.ts'), 'utf8');
    const browser = readFileSync(join(import.meta.dir, '../../../../apps/desktop/src/features/browser/index.ts'), 'utf8');
    for (const literal of [
      'const parent = state.hostWindow;',
      'dialog.showMessageBox(parent, { ...options, signal: check.signal })',
      'void showStartupDiagnostics();',
      "app.on('before-quit', () => { diagnosticCheck?.abort(); for (const hook of shellRuntime.registry.beforeQuit) hook();",
    ]) if (!main.includes(literal)) return { ok: false, diff: `Missing desktop wiring: ${literal}` };
    if (!browser.includes('hooks.onBeforeQuit(() => { state.browserPane?.stopBridge(); });')) {
      return { ok: false, diff: 'Quit does not stop the browser bridge' };
    }

    const bridge = await startBrowserBridge({
      home: universeRoot, file: 'browser-bridge.json', maxBodyBytes: 64,
      handler: async (action) => ({ action }),
    });
    const quit = new AbortController();
    let shown!: (value: { title: string; buttons: string[] }) => void;
    const sheet = new Promise<{ title: string; buttons: string[] }>((resolve) => { shown = resolve; });
    let marked = false;
    try {
      const check = showStartupDoctorWarning(
        true, '', async (args) => {
          if (JSON.stringify(args) !== '["doctor","--json"]') throw new Error('unexpected doctor arguments');
          return { code: 1, stdout: '{"ok":false}' };
        },
        () => { marked = true; },
        async (options) => {
          shown(options);
          await once(quit.signal, 'abort');
          return { response: 2 };
        },
        () => quit.signal.aborted,
      );
      const options = await Promise.race([sheet, Bun.sleep(1000).then(() => { throw new Error('sheet not shown'); })]);
      if (!marked || options.title !== 'Elanous diagnostics' || JSON.stringify(options.buttons) !== '["Repair all","Retry checks","Continue"]') {
        return { ok: false, diff: 'First-run warning was not presented as expected' };
      }
      // Drive the real HTTP server handler with in-memory socket devices: the OS sandbox
      // intentionally has no loopback interface, so an actual TCP connection is unavailable.
      const req = Object.assign(Readable.from([]), {
        headers: { authorization: `Bearer ${bridge.discovery.token}` }, method: 'POST', url: '/v1/browser/state',
      });
      let status = 0;
      let body = '';
      const res = Object.assign(new Writable({ write(chunk, _encoding, callback) { body += chunk.toString(); callback(); } }), {
        writeHead(code: number) { status = code; return this; },
      });
      const finished = once(res, 'finish', { signal: AbortSignal.timeout(1000) });
      bridge.server.emit('request', req as IncomingMessage, res as unknown as ServerResponse);
      await finished;
      const reply = JSON.parse(body) as { action?: string };
      if (status !== 200 || reply.action !== 'state') return { ok: false, diff: 'Agent bridge did not answer while sheet was open' };
      const closed = once(bridge.server, 'close', { signal: AbortSignal.timeout(1000) });
      quit.abort();
      bridge.stop();
      await Promise.all([check, closed]);
      if (existsSync(join(universeRoot, '.elanous', 'desktop', 'browser-bridge.json'))) {
        return { ok: false, diff: 'Quit left bridge discovery behind' };
      }
      recorder.event('desktop.first-run-dialog', { sheet: options.title, bridgeStatus: status, bridgeAction: reply.action, quit: true });
      return { ok: true };
    } finally {
      quit.abort();
      bridge.stop();
    }
  },
}];
