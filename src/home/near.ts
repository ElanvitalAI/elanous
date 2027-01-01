import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readHueCredential } from './hue-key.js';
import { readHomeButton } from './button.js';
import { createHueButtonHandler, readHueButtonsConfig, readScreensPaused, validBridgeAddress } from './hue.js';
import { readHueEvents } from './hue-events.js';
import type { Device } from '../device-door/device-list.js';
import type { DoorSources } from '../device-door/door.js';

const MINUTE = 60_000; // not-policy: one greeting in a minute
const RETRY = 1_000; // not-policy: retry a broken bridge stream without a busy loop
const WATCHDOG = 5_000; // not-policy: stop listening after the door stops ticking
export const GREETING = '어서 오세요. 한마디면 됩니다\n가게 문구 하나 지어 줘';

type Open = (signal: AbortSignal) => Promise<ReadableStream<Uint8Array>>;
type Config = { sensors: Record<string, string>; buttons?: Record<string, string>; open: Open; now?: () => number };
type World = { root?: string; sources: DoorSources };
type State = { lastTick: number; open: boolean; stopped: boolean; abort?: AbortController; watchdog?: ReturnType<typeof setTimeout>; last: Map<string, number>; devices: readonly Device[]; tell: (id: string, text: string) => boolean; now: () => number; look?: () => void; configNow?: () => number };
const states = new WeakMap<object, State>();
const trials = new Map<string, Config>();
/** Supply a made-up bridge in a private simulation universe. */
export function nearTrial(root: string, config?: Config): void { if (config) trials.set(root, config); else trials.delete(root); }

async function configFor(root?: string): Promise<Config | undefined> {
  if (!root) return undefined;
  const trial = trials.get(root); if (trial) return trial;
  let sensors: Record<string, string> = {};
  let buttons: Record<string, string> = {};
  try {
    const raw = JSON.parse(readFileSync(join(root, 'device-door', 'hue-motion.json'), 'utf8')) as { sensors?: unknown };
    if (raw.sensors && typeof raw.sensors === 'object' && !Array.isArray(raw.sensors)) {
      sensors = Object.fromEntries(Object.entries(raw.sensors).filter(([id, name]) => id && typeof name === 'string' && name.trim()));
    }
  } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return undefined; }
  try { buttons = readHueButtonsConfig(root); } catch { return undefined; }
  if (Object.keys(sensors).length === 0 && Object.keys(buttons).length === 0) return undefined;
  const credential = await readHueCredential();
  if (!credential || !validBridgeAddress(credential.address) || !/^(?:10\.|127\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.)/u.test(credential.address)) return undefined;
  return { sensors, buttons, open: async (signal) => {
    // The bridge certificate is private to the bridge: require its Hue bridge identity before sending a key.
    const response = await fetch(`https://${credential.address}/eventstream/clip/v2`, { headers: { 'hue-application-key': credential.key, accept: 'text/event-stream' }, signal, redirect: 'error' });
    if (!response.ok || !response.body) throw new Error('bridge unavailable');
    return response.body;
  } };
}

/** One door tick, with only local screen lines and no event persistence. */
export function nearTick(world: World, now: () => number, devices: readonly Device[], tell: (id: string, text: string) => boolean, look?: () => void): void {
  let state = states.get(world);
  if (!state) { state = { lastTick: Date.now(), open: false, stopped: false, last: new Map(), devices, tell, now, look }; states.set(world, state); }
  const s = state; s.lastTick = Date.now(); s.devices = devices; s.tell = tell; s.now = now; s.look = look;
  if (s.watchdog) clearTimeout(s.watchdog);
  s.watchdog = setTimeout(() => { s.stopped = true; s.abort?.abort(); states.delete(world); }, WATCHDOG); // wait-reason: end the stream when the door has stopped ticking
  s.watchdog.unref();
  if (s.open) return;
  s.open = true; s.stopped = false;
  const buttonHandler = createHueButtonHandler({
    ...(world.root ? { root: world.root } : {}),
    now: () => (s.configNow ?? s.now)(),
    startDrink: async (place) => { const sentence = (world.root ? readHomeButton(place, world.root) : undefined)?.press ?? '커피 한 잔 주세요'; await world.sources.start(`${place} ${sentence}`, 'hue-button', place); s.look?.(); },
    onPauseChange: () => { s.look?.(); },
  });
  void (async () => {
    while (!s.stopped) {
      try {
        const config = await configFor(world.root);
        if (s.stopped) break;
        if (!config) break;
        s.configNow = config.now;
        const abort = new AbortController(); s.abort = abort;
        const body = await config.open(abort.signal);
        await readHueEvents(body, {
          motion: (sensor) => {
            if (world.root && readScreensPaused(world.root)) return;
            const name = config.sensors[sensor]; if (!name) return;
            const matches = s.devices.filter((d) => d.name === name && ['lg', 'samsung', 'appletv'].includes(d.kind) && d.may.includes('see'));
            if (matches.length !== 1) return;
            const device = matches[0]!, at = (config.now ?? s.now)();
            if (at - (s.last.get(device.id) ?? -Infinity) < MINUTE) return;
            // Reserve immediately so concurrent events cannot race the work read.
            s.last.set(device.id, at);
            void Promise.all([world.sources.work(), world.sources.asks()]).then(([work, asks]) => {
              if (s.stopped || work.some((w) => w.status === 'planning' || w.status === 'running') || asks.length) return;
              s.tell(device.id, GREETING);
            }).catch(() => {});
          },
          button: (btn) => { buttonHandler.handle(btn, config.buttons); },
        });
      } catch { /* The room sees neither a failure nor bridge details. */ }
      if (!s.stopped) await new Promise<void>((resolve) => setTimeout(resolve, RETRY)); // wait-reason: give a disconnected bridge time to return
    }
    s.open = false;
  })();
}
