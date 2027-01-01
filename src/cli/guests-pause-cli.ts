/** `eln guests pause|go` — one calm line for every connected house screen. */
import type { Command } from 'commander';
import { localNexusBaseUrl, readLocalNexusToken } from '../nexus/local-endpoint.js';

type Answer = { readonly status: number; readonly body: Record<string, unknown> };
export interface GuestsPauseCliDeps { readonly call?: (method: string, path: string, body?: unknown) => Promise<Answer>; readonly out?: (line: string) => void; readonly fail?: (line: string) => void }

async function callLocal(method: string, path: string, body?: unknown): Promise<Answer> {
  const base = localNexusBaseUrl(), token = readLocalNexusToken();
  if (!base || !token) throw new Error('Elanous is not running on this computer');
  const r = await fetch(`${base}/v1/house-devices${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: r.status, body: await r.json().catch(() => ({})) as Record<string, unknown> };
}

export function registerGuestPauseCommands(program: Command, deps: GuestsPauseCliDeps = {}): void {
  const call = deps.call ?? callLocal, out = deps.out ?? ((line: string) => console.log(line)), fail = deps.fail ?? ((line: string) => { console.error(line); process.exitCode = 1; });
  const run = (step: () => Promise<void>) => step().catch((error: unknown) => fail(error instanceof Error ? error.message : String(error)));
  const guests = program.commands.find((command) => command.name() === 'guests') ?? program.command('guests').description('Quiet or resume every connected guest screen');
  guests.command('pause [line]').description('Show one calm line on every connected guest screen').action((line?: string) => run(async () => {
    const result = await call('POST', '/pause', line === undefined ? {} : { line });
    if (result.status >= 200 && result.status < 300 && result.body.paused === true) out(`Paused: ${String(result.body.line)}`); else fail(String(result.body.error ?? 'Could not pause guest screens'));
  }));
  guests.command('go').description('Restore the current work on every guest screen').action(() => run(async () => {
    const result = await call('POST', '/go', {});
    if (result.status >= 200 && result.status < 300 && result.body.paused === false) out('Guest screens resumed'); else fail(String(result.body.error ?? 'Could not resume guest screens'));
  }));
}
