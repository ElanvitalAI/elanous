// A SERVICE USES ITS OWN WINDOWS — an Elanous window names the service it shows, in the file it publishes for its bridge.
// S: a service looked for windows in the home folder and took whatever was there. C: a trial service in a test folder asked another window
// of this computer to open a terminal (01-01, HQ). Q: whose window is it? A: a service, and everything that runs in a test folder, takes only
// a window that names its own service. A window of an earlier version names none and is taken as before; so is any window for a command that the
// person gives in the operating home.
import { effectiveInstanceRoot, isOperatingHouse } from '../instance/resolve.js';
import { localNexusBaseUrl } from '../nexus/local-endpoint.js';
import { readNexusRuntime } from '../nexus/runtime.js';

/** The addresses of the service that asks; null = it is no service and runs in the operating home, so every window may be asked. */
export type OwnService = readonly string[] | null;

export function ownService(): OwnService {
  const runtime = readNexusRuntime();
  if (runtime?.pid !== process.pid && isOperatingHouse(effectiveInstanceRoot())) return null;
  return [localNexusBaseUrl({}, runtime), runtime?.tailnetUrl].filter((url): url is string => !!url);
}

const LOOPBACK = /^(?:localhost|127(?:\.\d+){3}|\[::1\])$/u;
/** One program may be reached as localhost and as 127.0.0.1. */
const addressOf = (raw: string): string | null => {
  try { const url = new URL(raw); return LOOPBACK.test(url.hostname) ? `this computer:${url.port || (url.protocol === 'https:' ? '443' : '80')}` : url.origin; } catch { return null; }
};

/** May this service use a window that names `service`? Pure. */
export function isOwnWindow(service: unknown, own: OwnService): boolean {
  if (own === null || service === undefined) return true;
  const named = typeof service === 'string' ? addressOf(service) : null;
  return named !== null && own.some((url) => addressOf(url) === named);
}
