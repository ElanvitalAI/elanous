/** `eln hq-door …` (HQ-DOOR) — the outside door of a headquarters: its owner opens Elanous Design from anywhere, and nothing else. */
import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Command } from 'commander';
import { endAllSessions, endDevice, makeJoinCode, openDoor, readKept, setPart, shutDoor } from '../hq-door/kept.js';
import { OUTSIDE_PARTS, partIsClosed } from '../hq-door/outside.js';

interface Out { readonly out?: (line: string) => void; readonly fail?: (line: string) => void }
export function registerHqDoorCommands(program: Command, deps: Out = {}): void {
  const out = deps.out ?? ((l: string) => console.log(l)), fail = deps.fail ?? ((l: string) => { console.error(l); process.exitCode = 1; });
  const run = async (step: () => void | Promise<void>): Promise<void> => { try { await step(); } catch (error) { fail(error instanceof Error ? error.message : String(error)); } };
  const door = program.command('hq-door').description('The outside door of a headquarters: its owner opens Elanous Design from anywhere, and the parts opened here');
  const state = (): void => {
    const kept = readKept();
    out(kept.open ? `Open: https://${kept.host}/ → ${kept.folder}` : 'Shut.');
    if (kept.open) out(`Besides Design: ${kept.parts.join(', ') || 'nothing'}`);
    for (const d of kept.devices) out(`${d.short}  ${d.name}  ${d.joinedAt.slice(0, 10)}${d.shared ? '  (also on the other devices of the same Apple or Google account)' : ''}`);
  };
  door.action(() => run(state));
  door.command('on').description('Open the door for one project folder').requiredOption('--address <host>', 'the outside address, like hq.example.app')
    .requiredOption('--relay <url>', 'the relay it is reached through').requiredOption('--folder <folder>', 'the project whose Design opens')
    .action((x: { address: string; relay: string; folder: string }) => run(() => {
      const folder = resolve(x.folder);
      if (!statSync(folder, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`${folder}: there is no such folder`);
      openDoor(x.address, x.relay, folder); state();
    }));
  door.command('off').description('Shut the door and end every session; the devices keep their fingers').action(() => run(() => { shutDoor(); out('Shut.'); }));
  door.command('part <name> <on|off>').description(`Open or shut one more part of the headquarters behind the door: ${OUTSIDE_PARTS.join(', ')}`).action((name: string, to: string) => run(() => {
    if (!OUTSIDE_PARTS.includes(name) || (to !== 'on' && to !== 'off')) throw new Error(`Say one of ${OUTSIDE_PARTS.join(', ')} and then on or off`);
    if (to === 'on' && partIsClosed(name)) throw new Error(`${name} is not ready to be opened from outside yet (graphs/policies/hq-outside.yaml)`);
    setPart(name, to === 'on'); state();
  }));
  door.command('device').description('A one-time link that lets one new device in').action(() => run(() => {
    const { code, until } = makeJoinCode();
    out(`https://${readKept().host}/#join=${code}\nGood once, until ${new Date(until).toLocaleTimeString()}. Open it on the new device, sign in, then use the finger.`);
  }));
  door.command('end [device]').description('End one lost device, or every session with --all').option('--all', 'end every open session').action((device: string | undefined, x: { all?: boolean }) => run(() => {
    if (!device === !x.all) throw new Error('Name one device or say --all');
    if (x.all) { endAllSessions(); out('Every session has ended.'); } else if (endDevice(device!)) out(`Ended: ${device}`); else throw new Error(`No such device: ${device}`);
  }));
  door.command('key').description('The public half of the door\'s own key, for the relay').action(() => run(async () => {
    const [{ loadOrCreateRelayHostIdentity }, { doorIdentityFile }] = await Promise.all([import('../relay/host-connector.js'), import('../hq-door/live.js')]);
    const mine = await loadOrCreateRelayHostIdentity(doorIdentityFile());
    out(`${mine.serverId}=${mine.hostSigningPublicKey}`);
  }));
  door.command('run').description('Stand at the door until this program ends').requiredOption('--gate <file>', 'the gate list of this headquarters').requiredOption('--pages <folder>', 'the built pages of the app')
    .action((x: { gate: string; pages: string }) => run(async () => {
      const [{ liveDoorPorts, runHqDoor }, { debug }, { LOG_RETENTION_DEFAULTS, registerLogStoreSink }] = await Promise.all([import('../hq-door/live.js'), import('../debug/log.js'), import('../mss/logging/log-store.js')]);
      // What happens at the door is read with `eln logs --category hq-door`, beside the headquarters' own lines.
      let closeLog: (() => void) | null = null;
      try { closeLog = registerLogStoreSink((sink) => debug.registerSink(sink), 'hq-door', LOG_RETENTION_DEFAULTS); } catch { /* the door stands without it; the file trail remains */ }
      const standing = runHqDoor(liveDoorPorts(resolve(x.gate), resolve(x.pages)));
      out('Standing at the door. Ctrl+C ends it.');
      await new Promise<void>((done) => { for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => done()); });
      standing.stop(); debug.flush(); closeLog?.();
    }));
}
