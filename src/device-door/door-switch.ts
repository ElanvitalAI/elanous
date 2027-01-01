// «집 안 기기 연결»: off until the person turns it on, and only for the network it was turned on in.
import { lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { debug } from '../debug/log.js';

/** The network this computer is on now: `id` names it (its router), `address` is where the devices find this computer. */
export interface Network { readonly id: string; readonly address: string }
export interface DoorSwitchOptions {
  readonly dir: string;
  readonly door: { listen(hostname: string): number | Promise<number>; close(): void; isOpen(): boolean };
  readonly network: () => Network | null | Promise<Network | null>;
  /** A headquarters or a company's server: the switch is not offered there and the door stays shut, whatever the file says. */
  readonly offered: () => boolean;
}
export type DoorState = { readonly state: 'not-offered' | 'off' | 'no-network' } | { readonly state: 'on'; readonly address: string } | { readonly state: 'other-network' };

export function createDoorSwitch(o: DoorSwitchOptions) {
  const file = join(o.dir, 'device-door.json');
  let open: Network | null = null;
  const chosen = (): string | null => {
    try { const st = lstatSync(file); const kept = st.isFile() ? JSON.parse(readFileSync(file, 'utf8')) as { network?: unknown } : null; return typeof kept?.network === 'string' && kept.network ? kept.network : null; }
    catch { return null; } // no file, or one that says nothing: off
  };
  const keep = (network: string | null): void => { mkdirSync(o.dir, { recursive: true, mode: 0o700 }); const half = `${file}.${process.pid}.tmp`; writeFileSync(half, JSON.stringify({ network }), { mode: 0o600 }); renameSync(half, file); };
  const shut = (): void => { open = null; if (o.door.isOpen()) o.door.close(); };
  /** Call it at the start, after every change and now and then: it follows the network. */
  async function follow(): Promise<DoorState> {
    if (!o.offered()) { shut(); return { state: 'not-offered' }; }
    const want = chosen(), here = want ? await o.network() : null;
    if (!want) { shut(); return { state: 'off' }; }
    if (!here) { shut(); return { state: 'no-network' }; }
    if (here.id !== want) { if (open) debug.log('device-door', 'other-network'); shut(); return { state: 'other-network' }; }
    if (open?.address !== here.address) { shut(); await o.door.listen(here.address); open = here; }
    return { state: 'on', address: here.address };
  }
  return {
    follow,
    /** The person's own press, for the network of this moment. */
    async on(): Promise<DoorState> { if (!o.offered()) return follow(); const here = await o.network(); if (!here) return { state: 'no-network' }; keep(here.id); return follow(); },
    off(): Promise<DoorState> { keep(null); return follow(); },
  };
}
