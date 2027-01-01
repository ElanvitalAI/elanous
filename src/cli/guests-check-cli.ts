import type { Command } from 'commander';
import { localNexusBaseUrl, readLocalNexusToken } from '../nexus/local-endpoint.js';
import { checkReady, type ReadyDeps } from '../device-door/ready-check.js';
import { getElanousConfigDir } from '../elanous-config-dir.js';

/** Read the running door without following its switch or changing it. */
export async function observeGuestDoor(): ReturnType<ReadyDeps['door']> {
  const base = localNexusBaseUrl(), token = readLocalNexusToken();
  if (!base || !token) throw new Error('Elanous is not running');
  const response = await fetch(`${base}/v1/house-devices/ready`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(3_000) });
  if (!response.ok) throw new Error('Door observation unavailable');
  const body: unknown = await response.json();
  if (!body || typeof body !== 'object') throw new Error('Invalid door observation');
  const value = body as Record<string, unknown>;
  if (typeof value.open !== 'boolean' || !Array.isArray(value.devices) || !value.devices.every((d: unknown) => !!d && typeof d === 'object' && typeof (d as Record<string, unknown>).id === 'string' && typeof (d as Record<string, unknown>).name === 'string' && typeof (d as Record<string, unknown>).connected === 'boolean' && ((d as Record<string, unknown>).heardAgoMs === null || (typeof (d as Record<string, unknown>).heardAgoMs === 'number' && Number.isFinite((d as Record<string, unknown>).heardAgoMs) && ((d as Record<string, unknown>).heardAgoMs as number) >= 0)) && (((d as Record<string, unknown>).connected === true) === ((d as Record<string, unknown>).heardAgoMs !== null)))) throw new Error('Invalid door observation');
  return value as unknown as Awaited<ReturnType<ReadyDeps['door']>>;
}

/** The existing door status endpoint follows the switch and may open it; do not call it from a read-only check. */
export function registerGuestsCheckCommands(program: Command, deps?: ReadyDeps, output: (line: string) => void = console.log, setExit: (code: number) => void = (code) => { process.exitCode = code; }): void {
  const guests = program.commands.find((c) => c.name() === 'guests') ?? program.command('guests');
  guests.command('check').description('Check guest-day readiness without making changes').action(async () => {
    const root = getElanousConfigDir();
    const actual: ReadyDeps = deps ?? { root, door: observeGuestDoor };
    const result = await checkReady(actual);
    for (const line of result.lines) output(`${line.ok ? '🟢' : '고칠 것:'} ${line.text}`);
    setExit(result.exitCode);
  });
}
