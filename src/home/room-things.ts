import { readHueCredential, type HueCredential } from './hue-key.js';
import { hueRequest, validBridgeAddress, validKey, type HueFetch } from './hue.js';

export type RoomThingKind = 'lamp' | 'button' | 'sensor' | 'scene';

export interface RoomThing {
  readonly id: string;
  readonly kind: RoomThingKind;
  readonly name: string;
  readonly state: string;
  readonly on?: boolean;
  readonly reachable?: boolean;
}

export interface RoomThings {
  readonly id: string;
  readonly name: string;
  readonly things: readonly RoomThing[];
}

export interface HueRoomDeps {
  fetch?: HueFetch;
  print?: (line: string) => void;
  timeoutMs?: number;
  credential?: HueCredential;
}

const DEFAULT_TIMEOUT_MS = 10_000; // not-policy: bounded local LAN request timeout.
const bridgeLocks = new Map<string, Promise<void>>();

async function withBridgeLock<T>(bridgeId: string, fn: () => Promise<T>): Promise<T> {
  const previous = bridgeLocks.get(bridgeId) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const tail = previous.then(() => gate);
  bridgeLocks.set(bridgeId, tail);
  await previous;
  try { return await fn(); }
  finally {
    release();
    if (bridgeLocks.get(bridgeId) === tail) bridgeLocks.delete(bridgeId);
  }
}

function assertSafeName(name: unknown, key: string, label: string): string {
  if (typeof name !== 'string' || !name.trim()) throw new Error(`The local Hue bridge returned an invalid ${label} name.`);
  // Names are untrusted device data: never echo a key or terminal control bytes.
  if (name.includes(key) || /[\x00-\x1f\x7f]/u.test(name)) throw new Error(`The local Hue bridge returned an unsafe ${label} name.`);
  return name;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function assertHueWriteOk(result: unknown, actionLabel: string): void {
  if (!Array.isArray(result) || result.length === 0) throw new Error(`Could not ${actionLabel}.`);
  for (const entry of result) {
    if (!isPlainRecord(entry) || 'error' in entry || !('success' in entry)) throw new Error(`Could not ${actionLabel}.`);
  }
}

function printRooms(rooms: readonly RoomThings[], print: (line: string) => void): void {
  for (const room of rooms) {
    print(`Room: ${room.name}`);
    for (const thing of room.things) {
      const label = thing.kind === 'lamp' ? 'Lamp' : thing.kind === 'button' ? 'Button' : thing.kind === 'sensor' ? 'Sensor' : 'Scene';
      print(`  ${label}: ${thing.name} [${thing.state}]`);
    }
  }
}

async function resolveCredential(deps: HueRoomDeps): Promise<HueCredential> {
  const credential = deps.credential ?? await readHueCredential();
  if (!credential) throw new Error('No Hue bridge is paired.');
  if (!validBridgeAddress(credential.address) || !validKey(credential.key)) throw new Error('The saved Hue bridge credential is invalid.');
  return credential;
}

async function readRoomsSnapshot(credential: HueCredential, fetcher: HueFetch, timeoutMs: number, print?: (line: string) => void): Promise<RoomThings[]> {
  const data = await hueRequest(fetcher, `http://${credential.address}/api/${credential.key}`, {}, timeoutMs);
  if (!isPlainRecord(data) || !isPlainRecord(data.groups) || !isPlainRecord(data.lights)) {
    throw new Error('The local Hue bridge returned an invalid room list.');
  }
  if (data.config !== undefined) {
    if (!isPlainRecord(data.config)) throw new Error('The local Hue bridge returned an invalid config.');
    if (typeof data.config.bridgeid === 'string' && data.config.bridgeid.toLowerCase() !== credential.bridgeId.toLowerCase()) {
      throw new Error('The local Hue bridge does not match the paired bridge.');
    }
  }
  if (data.sensors !== undefined && !isPlainRecord(data.sensors)) throw new Error('The local Hue bridge returned an invalid sensor list.');
  if (data.scenes !== undefined && !isPlainRecord(data.scenes)) throw new Error('The local Hue bridge returned an invalid scene list.');
  const lights = data.lights;
  const sensors = isPlainRecord(data.sensors) ? data.sensors : {};
  const scenes = isPlainRecord(data.scenes) ? data.scenes : {};

  const rooms: RoomThings[] = [];
  for (const [groupId, rawGroup] of Object.entries(data.groups)) {
    if (!isPlainRecord(rawGroup) || rawGroup.type !== 'Room') continue;
    const roomName = assertSafeName(rawGroup.name, credential.key, 'room');
    const things: RoomThing[] = [];
    const lightIds = Array.isArray(rawGroup.lights) ? rawGroup.lights.filter((id): id is string => typeof id === 'string') : [];
    for (const lightId of lightIds) {
      const rawLight = lights[lightId];
      if (!isPlainRecord(rawLight)) {
        things.push({ id: lightId, kind: 'lamp', name: lightId, state: 'unreachable', reachable: false });
        continue;
      }
      const lightName = assertSafeName(rawLight.name, credential.key, 'device');
      const rawState = isPlainRecord(rawLight.state) ? rawLight.state : undefined;
      const reachable = rawState ? rawState.reachable !== false : false;
      const on = rawState && typeof rawState.on === 'boolean' ? rawState.on : undefined;
      const state = !reachable ? 'unreachable' : on === true ? 'on' : on === false ? 'off' : 'unknown';
      things.push({ id: lightId, kind: 'lamp', name: lightName, state, on, reachable });
    }
    const sensorIds = Array.isArray(rawGroup.sensors) ? rawGroup.sensors.filter((id): id is string => typeof id === 'string') : [];
    for (const sensorId of sensorIds) {
      const rawSensor = sensors[sensorId];
      if (!isPlainRecord(rawSensor)) {
        things.push({ id: sensorId, kind: 'sensor', name: sensorId, state: 'unreachable', reachable: false });
        continue;
      }
      const sensorName = assertSafeName(rawSensor.name, credential.key, 'device');
      const kind: RoomThingKind = typeof rawSensor.type === 'string' && /switch|button/iu.test(rawSensor.type) ? 'button' : 'sensor';
      const rawConfig = isPlainRecord(rawSensor.config) ? rawSensor.config : undefined;
      const reachable = rawConfig ? rawConfig.reachable !== false : true;
      things.push({ id: sensorId, kind, name: sensorName, state: reachable ? 'ready' : 'unreachable', reachable });
    }
    const activeScene = isPlainRecord(rawGroup.action) && typeof rawGroup.action.scene === 'string' ? rawGroup.action.scene : undefined;
    for (const [sceneId, rawScene] of Object.entries(scenes)) {
      if (!isPlainRecord(rawScene) || rawScene.group !== groupId) continue;
      const sceneName = assertSafeName(rawScene.name, credential.key, 'scene');
      things.push({ id: sceneId, kind: 'scene', name: sceneName, state: activeScene === sceneId ? 'active' : 'ready' });
    }
    rooms.push({ id: groupId, name: roomName, things });
  }
  if (print) printRooms(rooms, print);
  return rooms;
}

/** List every room with a single list of its things and their current states. */
export async function listRoomThings(deps: HueRoomDeps = {}): Promise<RoomThings[]> {
  const credential = await resolveCredential(deps);
  const fetcher = deps.fetch ?? fetch;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return await readRoomsSnapshot(credential, fetcher, timeoutMs, deps.print);
}

/** Press one thing (toggle a lamp) or activate one scene in a room, then read back the resulting states. */
export async function pressRoomThing(roomQuery: string, targetQuery: string, deps: HueRoomDeps = {}): Promise<RoomThings[]> {
  const credential = await resolveCredential(deps);
  const fetcher = deps.fetch ?? fetch;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return await withBridgeLock(credential.bridgeId, async () => {
    const rooms = await readRoomsSnapshot(credential, fetcher, timeoutMs);
    const roomMatches = rooms.filter((room) => room.id === roomQuery || room.name === roomQuery);
    if (roomMatches.length !== 1) throw new Error(roomMatches.length === 0 ? `Room "${roomQuery}" was not found.` : `Room "${roomQuery}" is ambiguous.`);
    const room = roomMatches[0]!;
    const targetMatches = room.things.filter((thing) => thing.id === targetQuery || thing.name === targetQuery);
    if (targetMatches.length !== 1) throw new Error(targetMatches.length === 0 ? `"${targetQuery}" was not found in "${room.name}".` : `"${targetQuery}" is ambiguous in "${room.name}".`);
    const target = targetMatches[0]!;
    if (target.kind === 'lamp') {
      if (target.reachable === false || target.on === undefined) throw new Error(`"${target.name}" is unreachable.`);
      const response = await hueRequest(
        fetcher,
        `http://${credential.address}/api/${credential.key}/lights/${encodeURIComponent(target.id)}/state`,
        { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ on: !target.on }) },
        timeoutMs,
      );
      assertHueWriteOk(response, `update "${target.name}"`);
    } else if (target.kind === 'scene') {
      const response = await hueRequest(
        fetcher,
        `http://${credential.address}/api/${credential.key}/groups/${encodeURIComponent(room.id)}/action`,
        { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ scene: target.id }) },
        timeoutMs,
      );
      assertHueWriteOk(response, `activate "${target.name}"`);
    } else {
      throw new Error(`"${target.name}" cannot be pressed from the list.`);
    }
    return await readRoomsSnapshot(credential, fetcher, timeoutMs, deps.print);
  });
}
