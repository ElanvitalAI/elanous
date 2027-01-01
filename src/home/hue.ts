import { createSocket } from 'node:dgram';
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { join } from 'node:path';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { withFileLockSync } from '../storage/file-lock.js';
import type { HueButtonEvent } from './hue-events.js';

/** A local SSDP response can advertise only the host that sent it. */
export function hueBridgeAddress(packet: string, source: string): string | undefined {
  if (isIP(source) !== 4 || !/\bhue-bridgeid\s*:/iu.test(packet)) return undefined;
  const location = /^location\s*:\s*(\S+)\s*$/imu.exec(packet)?.[1];
  if (!location) return undefined;
  const url = URL.parse(location);
  if (!url || url.protocol !== 'http:' || url.hostname !== source || url.username || url.password) return undefined;
  return source;
}

/** Discover bridges over SSDP multicast; never consult a cloud service. */
export async function discoverHueBridges(): Promise<string[]> {
  return await new Promise((resolve, reject) => {
    const socket = createSocket('udp4');
    const addresses = new Set<string>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    socket.on('message', (message, remote) => {
      const address = hueBridgeAddress(message.toString('utf8'), remote.address);
      if (address) addresses.add(address);
    });
    socket.once('error', () => {
      if (timer) clearTimeout(timer);
      socket.close();
      reject(new Error('Hue local discovery failed'));
    });
    socket.bind(0, () => {
      socket.send('M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 2\r\nST: upnp:rootdevice\r\n\r\n', 1900, '239.255.255.250'); // not-policy: SSDP multicast port and MX are protocol values.
      timer = setTimeout(() => { socket.close(); resolve([...addresses]); }, 3000); // wait-reason: allow SSDP responses after the advertised MX interval.
    });
  });
}

import { readHueCredential, saveHueCredential, type HueCredential } from './hue-key.js';

const PAIRING_WINDOW_MS = 60_000; // not-policy: one minute is the stated pairing deadline.
const RETRY_MS = 1_000; // not-policy: polling cadence for a physical button. // wait-reason: avoid busy polling while waiting for the button.

export type HueFetch = (input: string, init?: RequestInit) => Promise<Response>;
export interface HuePairingDeps {
  discover?: () => Promise<string[]>;
  fetch?: HueFetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  print?: (line: string) => void;
}

export async function hueRequest(fetcher: HueFetch, url: string, init: RequestInit = {}, timeout = PAIRING_WINDOW_MS): Promise<unknown> {
  try {
    const response = await fetcher(url, { ...init, signal: AbortSignal.timeout(Math.max(1, timeout)), redirect: 'error' });
    if (!response.ok) throw new Error('bad response');
    return await response.json();
  } catch { throw new Error('Could not read the local Hue bridge.'); }
}

export function validBridgeAddress(address: string): boolean { return isIP(address) === 4; }
export function validKey(key: unknown): key is string { return typeof key === 'string' && /^[A-Za-z0-9-]+$/u.test(key); }

/** Pair via the local bridge API, retaining its credential only in the secret store. */
export async function addHueBridge(deps: HuePairingDeps = {}): Promise<void> {
  const discover = deps.discover ?? discoverHueBridges;
  const fetcher = deps.fetch ?? fetch;
  const now = deps.now ?? Date.now;
  // Yield between bridge pairing attempts instead of busy polling.
  const sleep = deps.sleep ?? ((ms: number) => Bun.sleep(ms));
  const print = deps.print ?? ((line: string) => console.log(line));
  let credential = await readHueCredential();
  if (!credential) {
    const addresses = [...new Set(await discover())];
    if (addresses.length !== 1 || !validBridgeAddress(addresses[0]!)) throw new Error(addresses.length > 1 ? 'More than one Hue bridge found; pairing requires one bridge.' : 'No Hue bridge found on the local network.');
    const address = addresses[0]!;
    const config = await hueRequest(fetcher, `http://${address}/api/config`);
    const bridgeId = (config as { bridgeid?: unknown } | null)?.bridgeid;
    if (typeof bridgeId !== 'string' || !/^[0-9a-f]{16}$/iu.test(bridgeId)) throw new Error('The local Hue bridge returned an invalid identity.');
    print('Please press the button on the Hue bridge.');
    const deadline = now() + PAIRING_WINDOW_MS;
    while (!credential && now() < deadline) {
      let response: unknown;
      try {
        response = await hueRequest(fetcher, `http://${address}/api`, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ devicetype: 'elanous#home' }),
        }, deadline - now());
      } catch (error) {
        if (now() >= deadline) break;
        throw error;
      }
      if (now() >= deadline) break;
      if (!Array.isArray(response) || response.length !== 1) throw new Error('The local Hue bridge returned an invalid pairing response.');
      const entry = response[0] as { success?: { username?: unknown }; error?: { type?: unknown } } | null;
      if (validKey(entry?.success?.username) && !entry?.error) {
        credential = { address, bridgeId, key: entry.success.username };
        await saveHueCredential(credential);
      } else if (entry?.error?.type === 101 && !entry?.success) {
        const remaining = deadline - now();
        // Give the person time to press the button, without sleeping past the deadline.
        if (remaining > 0) await sleep(Math.min(RETRY_MS, remaining));
      } else throw new Error('The local Hue bridge refused pairing.');
    }
    if (!credential) throw new Error('Hue pairing timed out after one minute; no key was saved.');
  }
  await listHueDevices(credential, fetcher, print);
}

async function listHueDevices(credential: HueCredential, fetcher: HueFetch, print: (line: string) => void): Promise<void> {
  if (!validBridgeAddress(credential.address) || !validKey(credential.key)) throw new Error('The saved Hue bridge credential is invalid.');
  const data = await hueRequest(fetcher, `http://${credential.address}/api/${credential.key}`);
  const root = data as { lights?: unknown; sensors?: unknown } | null;
  if (!root || typeof root !== 'object' || !root.lights || typeof root.lights !== 'object' || Array.isArray(root.lights)
    || !root.sensors || typeof root.sensors !== 'object' || Array.isArray(root.sensors)) throw new Error('The local Hue bridge returned an invalid device list.');
  for (const [kind, values] of [['Lamp', root.lights], ['Sensor', root.sensors]] as const) {
    for (const device of Object.values(values)) {
      if (!device || typeof device !== 'object' || typeof (device as { name?: unknown }).name !== 'string') throw new Error('The local Hue bridge returned an invalid device name.');
      const row = device as { name: string; type?: unknown };
      // Names are untrusted device data: never echo a key or terminal control bytes.
      if (row.name.includes(credential.key) || /[\x00-\x1f\x7f]/u.test(row.name)) throw new Error('The local Hue bridge returned an unsafe device name.');
      print(`${kind === 'Sensor' && typeof row.type === 'string' && /switch|button/iu.test(row.type) ? 'Button' : kind}: ${row.name}`);
    }
  }
}

export const HUE_BUTTON_COOLDOWN_MS = 5_000; // not-policy: fast repeated presses coalesce into one coffee
const UNKNOWN_BUTTONS_MOST = 100; // not-policy: bound recorded unknown button entries
const HUE_STATE_SCHEMA = 1; // not-policy: version tag for local Hue state files

export interface HueUnknownButton {
  readonly id: string;
  readonly at: number;
  readonly name?: string;
}

function isSafeText(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '' && !/[\x00-\x1f\x7f]/u.test(value);
}

function readOptionalJson(path: string, label: string): unknown {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new Error(`Could not read ${label}.`);
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error(`Could not read ${label}.`);
  }
}

function writeAtomicJson(path: string, value: unknown): void {
  const dir = join(path, '..');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify(value, null, 2), { mode: 0o600 });
    renameSync(temp, path);
  } finally {
    try { unlinkSync(temp); } catch { /* already renamed or never created */ }
  }
}

const buttonsConfigFile = (root: string): string => join(root, 'device-door', 'hue-buttons.json');
const unknownButtonsFile = (root: string): string => join(root, 'device-door', 'hue-unknown-buttons.json');
const pausedStateFile = (root: string): string => join(root, 'device-door', 'hue-paused.json');

/** Read configured Hue button-to-place mappings from device-door/hue-buttons.json. */
export function readHueButtonsConfig(root: string): Record<string, string> {
  const parsed = readOptionalJson(buttonsConfigFile(root), 'Hue button configuration');
  if (parsed === undefined) return {};
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Could not read Hue button configuration.');
  const buttons = (parsed as { buttons?: unknown }).buttons;
  if (!buttons || typeof buttons !== 'object' || Array.isArray(buttons)) throw new Error('Could not read Hue button configuration.');
  const out: Record<string, string> = {};
  for (const [id, place] of Object.entries(buttons)) {
    if (!isSafeText(id) || !isSafeText(place)) throw new Error('Could not read Hue button configuration.');
    out[id] = place.trim();
  }
  return out;
}

/** Read unknown Hue buttons seen on the bridge event stream. */
export function readHueUnknownButtons(root: string): HueUnknownButton[] {
  const parsed = readOptionalJson(unknownButtonsFile(root), 'unknown Hue buttons');
  if (parsed === undefined) return [];
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Could not read unknown Hue buttons.');
  const doc = parsed as { schema?: unknown; buttons?: unknown };
  if (doc.schema !== HUE_STATE_SCHEMA || !Array.isArray(doc.buttons)) throw new Error('Could not read unknown Hue buttons.');
  const out: HueUnknownButton[] = [];
  for (const entry of doc.buttons) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('Could not read unknown Hue buttons.');
    const row = entry as { id?: unknown; at?: unknown; name?: unknown };
    if (!isSafeText(row.id) || typeof row.at !== 'number' || !Number.isFinite(row.at)) throw new Error('Could not read unknown Hue buttons.');
    if (row.name !== undefined && !isSafeText(row.name)) throw new Error('Could not read unknown Hue buttons.');
    out.push({ id: row.id, at: row.at, ...(row.name ? { name: row.name } : {}) });
  }
  return out;
}

/** Record an unknown Hue button press so `eln home hue` can name it without taking action. */
export function recordHueUnknownButton(root: string, id: string, at: number, name?: string): void {
  if (!isSafeText(id)) throw new Error('The Hue button identifier is invalid.');
  const safeName = name !== undefined && isSafeText(name) ? name.trim() : undefined;
  const path = unknownButtonsFile(root);
  mkdirSync(join(root, 'device-door'), { recursive: true, mode: 0o700 });
  withFileLockSync(`${path}.lock`, () => {
    const existing = readHueUnknownButtons(root).filter((entry) => entry.id !== id);
    const next = [...existing, { id, at, ...(safeName ? { name: safeName } : {}) }].slice(-UNKNOWN_BUTTONS_MOST);
    writeAtomicJson(path, { schema: HUE_STATE_SCHEMA, buttons: next });
  }, { breakDeadHolder: true });
}

/** Read whether all screens are currently paused by a Hue button long press. */
export function readScreensPaused(root: string): boolean {
  const parsed = readOptionalJson(pausedStateFile(root), 'screen pause state');
  if (parsed === undefined) return false;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Could not read screen pause state.');
  const doc = parsed as { schema?: unknown; paused?: unknown };
  if (doc.schema !== HUE_STATE_SCHEMA || typeof doc.paused !== 'boolean') throw new Error('Could not read screen pause state.');
  return doc.paused;
}

/** Toggle the screen pause state atomically and return the new paused value. */
export function toggleScreensPaused(root: string, at: number): boolean {
  const path = pausedStateFile(root);
  mkdirSync(join(root, 'device-door'), { recursive: true, mode: 0o700 });
  return withFileLockSync(`${path}.lock`, () => {
    const next = !readScreensPaused(root);
    writeAtomicJson(path, { schema: HUE_STATE_SCHEMA, paused: next, at });
    return next;
  }, { breakDeadHolder: true });
}

/** Report local Hue bridges and any unknown buttons seen on the network. */
export async function reportHueStatus(deps: HuePairingDeps & { root?: string } = {}): Promise<void> {
  const discover = deps.discover ?? discoverHueBridges;
  const print = deps.print ?? ((line: string) => console.log(line));
  const root = deps.root ?? getElanousConfigDir();
  const addresses = await discover();
  if (addresses.length === 0) print('No Hue bridge found on the local network.');
  else for (const address of addresses) print(`Hue bridge found at ${address}.`);
  const configured = readHueButtonsConfig(root);
  const unknown = readHueUnknownButtons(root).filter((entry) => !(entry.id in configured));
  for (const entry of unknown) {
    print(`Unknown button: ${entry.id}${entry.name ? ` (${entry.name})` : ''}`);
  }
}

export interface HueButtonHandlerDeps {
  readonly root?: string;
  readonly buttons?: Record<string, string>;
  readonly now: () => number;
  readonly startDrink: (place: string) => Promise<void> | void;
  readonly onPauseChange?: (paused: boolean) => void;
  readonly cooldownMs?: number;
}

export type HueButtonOutcome =
  | { readonly action: 'drink'; readonly place: string }
  | { readonly action: 'pause' | 'resume'; readonly place: string }
  | { readonly action: 'unknown' | 'ignored' };

/** Handle Hue v2 button events: short press starts a drink, 5 fast presses coalesce to 1, long press toggles pause, unknown does nothing. */
export function createHueButtonHandler(deps: HueButtonHandlerDeps) {
  const cooldownMs = deps.cooldownMs ?? HUE_BUTTON_COOLDOWN_MS;
  const lastDrinkAt = new Map<string, number>();
  const sawLongPress = new Set<string>();
  let inMemoryPaused = false;

  const togglePause = (): boolean => {
    const next = deps.root ? toggleScreensPaused(deps.root, deps.now()) : (inMemoryPaused = !inMemoryPaused);
    deps.onPauseChange?.(next);
    return next;
  };

  return {
    handle(event: HueButtonEvent, buttonsOverride?: Record<string, string>): HueButtonOutcome {
      const buttons = buttonsOverride ?? deps.buttons ?? (deps.root ? readHueButtonsConfig(deps.root) : {});
      const place = buttons[event.id];
      if (!place) {
        if (deps.root) recordHueUnknownButton(deps.root, event.id, deps.now());
        return { action: 'unknown' };
      }
      if (event.event === 'initial_press') {
        sawLongPress.delete(event.id);
        return { action: 'ignored' };
      }
      if (event.event === 'long_press') {
        sawLongPress.add(event.id);
        return { action: togglePause() ? 'pause' : 'resume', place };
      }
      if (event.event === 'long_release') {
        if (sawLongPress.delete(event.id)) return { action: 'ignored' };
        return { action: togglePause() ? 'pause' : 'resume', place };
      }
      if (event.event === 'short_release') {
        sawLongPress.delete(event.id);
        const at = deps.now();
        const prev = lastDrinkAt.get(event.id);
        if (prev !== undefined && at - prev < cooldownMs) return { action: 'ignored' };
        // Reserve immediately so rapid or concurrent presses produce at most one coffee.
        lastDrinkAt.set(event.id, at);
        void Promise.resolve(deps.startDrink(place)).catch(() => { /* keep handling subsequent events if one start fails */ });
        return { action: 'drink', place };
      }
      return { action: 'ignored' };
    },
  };
}
