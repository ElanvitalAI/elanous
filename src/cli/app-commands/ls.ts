import type { Command } from 'commander';
import { localNexusBaseUrl, readLocalNexusToken } from '../../nexus/local-endpoint.js';

/** List cards through the owner-only Nexus door, without guessing missing fields. */
export function registerList(app: Command): void {
  app.command('ls').description('List your apps and where they run').option('--json', 'Print JSON').action(async (opts: { json?: boolean }) => {
    try {
      const base = localNexusBaseUrl();
      const token = readLocalNexusToken();
      if (!base || !token) throw new Error('Elanous is not running on this computer');
      let response: Response;
      try {
        response = await fetch(`${base}/v1/my-apps`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5000) });
      } catch { throw new Error('Elanous is not running or could not be reached'); }
      if (!response.ok) throw new Error(`Could not list apps (server returned ${response.status})`);
      const body: unknown = await response.json();
      if (!body || typeof body !== 'object' || !Array.isArray((body as { apps?: unknown }).apps)) throw new Error('Could not list apps (invalid server answer)');
      const apps = (body as { apps: unknown[] }).apps;
      if (!apps.every(a => a && typeof a === 'object' && ['title', 'kind', 'state'].every(k => typeof (a as Record<string, unknown>)[k] === 'string') && ['liveVersion', 'address', 'runtimeLocation'].every(k => (a as Record<string, unknown>)[k] === null || typeof (a as Record<string, unknown>)[k] === 'string'))) throw new Error('Could not list apps (invalid server answer)');
      if (opts.json) console.log(JSON.stringify(body));
      else {
        console.log('NAME\tKIND\tSTATE\tSINCE\tVERSION\tADDRESS\tWHERE');
        for (const item of apps) {
          const a = item as Record<string, unknown>;
          const labels: Record<string, string> = { live: 'Live', failing: 'Problem detected', checking: 'Checking', restarting: 'Restarting', asleep: 'Asleep', stopped: 'Stopped' };
          let state = labels[a.state as string] ?? String(a.state);
          if (a.state === 'live' && typeof a.restartsToday === 'number' && Number.isSafeInteger(a.restartsToday) && a.restartsToday > 0) {
            state += ` · restarted ${a.restartsToday} ${a.restartsToday === 1 ? 'time' : 'times'}`;
          }
          const since = typeof a.changedAt === 'string' ? a.changedAt : '-';
          console.log([a.title, a.kind, state, since, a.liveVersion, a.address, a.runtimeLocation].map(v => v === null ? '-' : v).join('\t'));
        }
      }
    } catch (error) {
      console.error(error instanceof SyntaxError ? 'Could not list apps (invalid server answer)' : error instanceof Error ? error.message : 'Could not list apps');
      process.exitCode = 1;
    }
  });
}
