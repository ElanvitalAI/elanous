import type { Command } from 'commander';
import { addHueBridge, discoverHueBridges, reportHueStatus, type HuePairingDeps } from '../home/hue.js';
import { listRoomThings, pressRoomThing } from '../home/room-things.js';
import { registerHomeTvCommands } from './home-tv-cli.js';
import type { TvDependencies } from '../home/tv.js';
import { registerHomeShortcutCommands } from './home-shortcut-cli.js';
import { registerHomeButtonCommands } from './home-button-cli.js';

/** The home Hue entry uses local discovery and button pairing. */
export function registerHomeCommands(program: Command, discover = discoverHueBridges, pairing: HuePairingDeps = {}, platform = process.platform, tv?: TvDependencies): void {
  const home = program.command('home').description('Local home devices');
  registerHomeTvCommands(home, tv, pairing.print ?? console.log);
  registerHomeShortcutCommands(home, platform);
  registerHomeButtonCommands(home);
  const hue = home.command('hue').description('Local Hue bridges');
  hue.action(async () => {
    await reportHueStatus({ ...pairing, discover });
  });
  hue.command('add').description('Pair a Hue bridge').action(async () => { await addHueBridge({ ...pairing, discover }); });
  hue.command('forget').description('Forget a Hue bridge').action(() => { throw new Error('Hue pairing is not available yet.'); });
  home.command('rooms').description('List each room with its things and their current states').action(async () => {
    await listRoomThings({ fetch: pairing.fetch, print: pairing.print ?? console.log });
  });
  home.command('press <room> <thing>').description('Set a thing or activate a scene in a room and read back the updated list').action(async (room: string, thing: string) => {
    await pressRoomThing(room, thing, { fetch: pairing.fetch, print: pairing.print ?? console.log });
  });
}
