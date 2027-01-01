import { listRoomThings, type HueRoomDeps } from '../../home/room-things.js';

/** A device observation supplied by a screen provider, with its room identity. */
export interface RoomDeviceObservation {
  readonly id: string;
  readonly roomId: string;
  readonly name: string;
  readonly kind: string;
  readonly state: string;
}

export interface ReadRoomThingsOptions {
  readonly hue?: HueRoomDeps;
  /** Read the current device observations; a failed read must reject. */
  readonly readScreens: () => Promise<readonly RoomDeviceObservation[]>;
}

/** Read supported room devices, preserving the provider's observed state. */
export async function readRoomThings(options: ReadRoomThingsOptions) {
  const [rooms, observations] = await Promise.all([
    listRoomThings(options.hue),
    options.readScreens(),
  ]);
  if (!Array.isArray(observations)) throw new Error('Could not read the screen devices.');
  const byRoom = new Map(rooms.map(room => [room.id, {
    id: room.id, name: room.name,
    things: room.things.filter(thing => thing.kind === 'lamp').map(thing => ({
      id: thing.id, kind: 'lamp' as const, name: thing.name, state: thing.state,
    })) as { id: string; kind: 'lamp' | 'screen'; name: string; state: string }[],
  }]));
  for (const device of observations) {
    if (!device || device.kind !== 'screen') continue;
    if (typeof device.id !== 'string' || !device.id.trim() || typeof device.roomId !== 'string' || !device.roomId.trim()
      || typeof device.name !== 'string' || !device.name.trim() || typeof device.state !== 'string' || !device.state.trim()) {
      throw new Error('The screen device observation is invalid.');
    }
    const room = byRoom.get(device.roomId);
    if (!room) throw new Error(`Screen "${device.name}" belongs to an unknown room.`);
    room.things.push({ id: device.id, kind: 'screen', name: device.name, state: device.state });
  }
  return [...byRoom.values()];
}
