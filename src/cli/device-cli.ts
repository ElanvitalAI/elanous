/** `eln device …` (DEVICE-CLIENT) — the small devices at home: the switch, the six digits, the list, the end. The same door as Settings → 기기. */
import { deviceListLine } from '../device-door/lost-screens.js';
import { registerDeviceSpareCommands } from './device-spare-cli.js';
import type { Command } from 'commander';
import { localNexusBaseUrl, readLocalNexusToken } from '../nexus/local-endpoint.js';

type Answer = { readonly status: number; readonly body: Record<string, unknown> };
export interface DeviceCliDeps { readonly call?: (method: string, path: string, body?: unknown) => Promise<Answer>; readonly out?: (line: string) => void; readonly fail?: (line: string) => void }

async function callLocal(method: string, path: string, body?: unknown): Promise<Answer> {
  const base = localNexusBaseUrl(), token = readLocalNexusToken();
  if (!base || !token) throw new Error('Elanous is not running on this computer');
  const r = await fetch(`${base}/v1/house-devices${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: r.status, body: await r.json().catch(() => ({})) as Record<string, unknown> };
}
const SAY: Readonly<Record<string, string>> = {
  off: 'Off. Turn it on with: eln device on', 'not-offered': 'Not here: this is a server or a computer of a headquarters. Use the person’s own Mac or Windows PC.',
  'no-network': 'No home network was found. Join the Wi-Fi of the house and try again.', 'other-network': 'Closed: this is another network than the one you said yes in. To allow it here too: eln device on', 'cannot-open': 'The port could not be opened. Is another Elanous running?',
};
const OUTSIDE: Readonly<Record<string, string>> = {
  on: 'On. A link for one pair of glasses: eln device invite', off: 'Off. Turn it on with: eln device outside on', waiting: 'Allowed. It opens as soon as this computer is connected to elanous.app again.',
  'not-here': 'Not possible now: this computer is not connected to elanous.app, or elanous.app takes no glasses yet.', 'not-offered': SAY['not-offered']!,
};
const lineOf = (b: Record<string, unknown>): string => b.state === 'on' ? `On. Type this address on the device: ${String(b.address)}${b.port === 31418 ? '' : `:${String(b.port)}`}` : SAY[String(b.state)] ?? `No answer (${String(b.error ?? 'unknown')})`;

export function registerDeviceCommands(program: Command, deps: DeviceCliDeps = {}): void {
  const call = deps.call ?? callLocal, out = deps.out ?? ((l: string) => console.log(l)), fail = deps.fail ?? ((l: string) => { console.error(l); process.exitCode = 1; });
  const run = (step: () => Promise<void>) => step().catch((error: unknown) => fail(error instanceof Error ? error.message : String(error)));
  const device = program.command('device').description('Small devices at home: screens, watch and glasses that see, ask or decide in your Elanous');
  registerDeviceSpareCommands(device, { call, out, fail });
  device.command('page <file>').description('Write a standalone spare screen for this network').action((file: string) => run(async () => {
    const a = await call('GET', '');
    if (a.status !== 200 || a.body.state !== 'on' || typeof a.body.address !== 'string' || !Number.isInteger(a.body.port) || Number(a.body.port) < 1 || Number(a.body.port) > 65535) { fail(lineOf(a.body)); return; }
    const { sparePage } = await import('../device-door/spare-page.js');
    const { writeFile } = await import('node:fs/promises');
    const address = `${a.body.address}:${String(a.body.port)}`;
    await writeFile(file, await sparePage(address), { encoding: 'utf8', mode: 0o600 });
    out(`Wrote spare screen: ${file}`);
  }));
  device.command('on').description('Let devices of this network join (for this network only)').action(() => run(async () => { const a = await call('POST', '/door', { on: true }); (a.body.state === 'on' ? out : fail)(lineOf(a.body)); }));
  device.command('off').description('Close the door and every open line; the devices keep their keys').action(() => run(async () => { out(lineOf((await call('POST', '/door', { on: false })).body)); }));
  device.command('list').description('The door, what waits to join, and the devices').action(() => run(async () => {
    const { body } = await call('GET', ''); out(lineOf(body));
    for (const w of (body.waiting ?? []) as { kind: string; name: string }[]) out(`waits: ${w.kind} ${w.name}  → eln device accept <the six digits it shows>`);
    for (const d of (body.devices ?? []) as { id: string; kind: string; name: string; may: string[]; titles: boolean; answers: boolean; lastSeen: string; connected?: boolean; awaySince?: string }[]) out(deviceListLine(d));
  }));
  device.command('accept [digits]').description('Let in the device that shows these six digits, or allow one new device during guest day').option('--now', 'allow one new device for two minutes during guest day').option('--name <name>').option('--may <rights>', 'see,say,decide; without this: see,say').option('--titles', 'show what the work is about').option('--results', 'show result texts; needed, with --may …,decide, to answer a question about a text')
    .action((digits: string | undefined, x: { now?: boolean; name?: string; may?: string; titles?: boolean; results?: boolean }) => run(async () => {
      if (x.now) {
        if (digits || x.name || x.may || x.titles || x.results) { fail('Use --now without digits or rights.'); return; }
        const { body } = await call('POST', '/accept', { now: true });
        if (body.ok === true && typeof body.until === 'number') out('One new device may connect within two minutes.'); else fail(String(body.text ?? body.error ?? 'Admission could not be opened.'));
        return;
      }
      if (!digits) { fail('Provide the six digits or use --now.'); return; }
      const { body } = await call('POST', '/accept', { digits, ...(x.name ? { name: x.name } : {}), ...(x.may ? { may: x.may.split(',').map((r) => r.trim()) } : {}), ...(x.titles || x.results ? { titles: true } : {}), ...(x.results ? { answers: true } : {}) });
      if (body.ok) out(`Joined: ${String(body.id)}`); else fail(String(body.text ?? body.error ?? 'Not joined'));
    }));
  device.command('outside <on|off>').description('Let glasses in through elanous.app too, sealed; a yes of its own').action((want: string) => run(async () => {
    if (want !== 'on' && want !== 'off') { fail('Say on or off'); return; }
    const { body } = await call('POST', '/outside', { on: want === 'on' }), say = OUTSIDE[String(body.outside)] ?? `No answer (${String(body.error ?? 'unknown')})`; (body.outside === want || body.outside === 'waiting' ? out : fail)(say);
  }));
  device.command('invite').description('The link for one pair of glasses, good for five minutes and once').action(() => run(async () => { const { body } = await call('POST', '/outside/invite', {}); if (typeof body.link === 'string') out(body.link); else fail(OUTSIDE[String(body.outside)] ?? 'No link'); }));
  device.command('end <id>').description('End one device: its line closes and its key is worth nothing').action((id: string) => run(async () => { const { body } = await call('DELETE', `/${encodeURIComponent(id)}`); if (body.ended) out('Ended'); else fail('No such device'); }));
}
