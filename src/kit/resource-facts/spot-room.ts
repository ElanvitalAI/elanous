// SPOT-ROOM-LINE: a spot does not know that it is one, only HQ's list does. HQ says it with each job that may delete, and says the line it is measured
// against (host-room.yaml classes.spot.act_gb). Not told = not a spot: the ordinary limits hold.
import { statfsSync } from 'node:fs';
import { isSpotFact } from './spot-fact.js';

const SPOT_ROOM_ENV = 'ELANOUS_SPOT_ROOM_GB';
/** The words HQ puts before a command for this server · none for every other kind of server. */
export const spotRoomTold = (host: Parameters<typeof isSpotFact>[0] | undefined, lineGb: number): string[] => host && isSpotFact(host) ? [`${SPOT_ROOM_ENV}=${lineGb}`] : [];

/** Is this machine a spot with less free disk than its line? An unreadable disk is no. */
export function spotShortOfRoom(dir: string, env: Readonly<Record<string, string | undefined>> = process.env, freeGb = (at: string): number => { const s = statfsSync(at); return s.bavail * s.bsize / 1024 ** 3; }): boolean {
  const line = Number(env[SPOT_ROOM_ENV]);
  if (!(line > 0)) return false;
  try { return freeGb(dir) < line; } catch { return false; }
}
