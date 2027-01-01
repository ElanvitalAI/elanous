import type { Command } from 'commander';
import { spawn } from 'node:child_process';
import { browserLaunchCommand } from '../../oauth/codex-browser-login.js';
import { localNexusBaseUrl, readLocalNexusToken } from '../../nexus/local-endpoint.js';

export function registerOpen(app: Command): void {
  app.command('open <id>').description('Open your app in a browser').option('--json', 'Print JSON').action(async (id: string, opts: { json?: boolean }) => {
    try {
      const base = localNexusBaseUrl();
      const token = readLocalNexusToken();
      if (!base || !token) throw new Error('Elanous is not running on this computer');
      let response: Response;
      try {
        response = await fetch(`${base}/v1/my-apps/${encodeURIComponent(id)}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5000) });
      } catch { throw new Error('Elanous is not running or could not be reached'); }
      if (!response.ok) throw new Error(`Could not open app (server returned ${response.status})`);
      const body: unknown = await response.json();
      const card = body && typeof body === 'object' ? (body as { app?: unknown }).app : undefined;
      if (!card || typeof card !== 'object' || typeof (card as { address?: unknown }).address !== 'string' || (card as { id?: unknown }).id !== id) throw new Error('Could not open app (invalid server answer or no address)');
      const address = (card as { address: string }).address;
      let url: URL;
      try { url = new URL(address); } catch { throw new Error('Could not open app (invalid address)'); }
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Could not open app (invalid address)');
      const launch = browserLaunchCommand(url.href);
      await new Promise<void>((resolve, reject) => {
        const child = spawn(launch.command, launch.args, { stdio: 'ignore' });
        child.once('error', () => reject(new Error('Could not open a browser')));
        child.once('close', code => code === 0 ? resolve() : reject(new Error('Could not open a browser')));
      });
      console.log(opts.json ? JSON.stringify({ ok: true, app: card }) : `Opened ${url.href}`);
    } catch (error) {
      console.error(error instanceof SyntaxError ? 'Could not open app (invalid server answer)' : error instanceof Error ? error.message : 'Could not open app');
      process.exitCode = 1;
    }
  });
}
