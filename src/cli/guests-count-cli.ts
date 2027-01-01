import type { Command } from 'commander';
import { localNexusBaseUrl, readLocalNexusToken } from '../nexus/local-endpoint.js';

/** Local owner commands use the same authenticated door as device management. */
export function registerGuestsCountCommands(program: Command): void {
  const guests = program.commands.find((c) => c.name() === 'guests') ?? program.command('guests');
  for (const direction of ['in', 'out'] as const) guests.command(direction).description(`Count one guest ${direction}`).action(async () => {
    try {
      const base = localNexusBaseUrl(), token = readLocalNexusToken();
      if (!base || !token) throw new Error('Elanous is not running on this computer');
      const response = await fetch(`${base}/v1/house-devices/guest-count`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ direction }) });
      const body: unknown = await response.json();
      if (!response.ok || !body || typeof body !== 'object' || (body as { ok?: unknown }).ok !== true) throw new Error('The door could not count the guest');
      console.log(`Guest counted ${direction}.`);
    } catch (e) { console.error(e instanceof Error ? e.message : String(e)); process.exitCode = 1; }
  });
}
