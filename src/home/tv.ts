import { getSecretAsync, setSecretAsync } from '../nexus/config/secrets.js';

export type TvBrand = 'lg' | 'samsung';
export interface Television { readonly name: string; readonly address: string; readonly mac: string; readonly brand: TvBrand }
export interface TvSecrets { get(id: string): Promise<string | undefined>; set(id: string, value: string): Promise<void> }
export interface TvOutside {
  pair(address: string): Promise<{ readonly approved: boolean; readonly mac: string; readonly brand: TvBrand; readonly key: string }>;
  wake(mac: string, signal: AbortSignal): Promise<void>;
  find(mac: string, signal: AbortSignal): Promise<string | undefined>;
  open(tv: Television, key: string, signal: AbortSignal): Promise<void>;
  atDoor(tv: Television, signal: AbortSignal): Promise<void>;
}
export interface TvDependencies { readonly outside: TvOutside; readonly secrets?: TvSecrets; readonly deadlineMs?: number; readonly retryMs?: number }
export type TvResult = { readonly name: string; readonly status: 'on' | 'unavailable' };

const LIST = 'home.tv.list';
const DEADLINE = 60_000; // not-policy: the requested one-minute wake deadline
const RETRY = 1_000; // not-policy: retry interval for transient local network errors
async function pause(ms: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const finish = () => { signal.removeEventListener('abort', aborted); resolve(); };
    const timer = setTimeout(finish, ms); // wait-reason: avoid a busy loop while a television starts
    const aborted = () => { clearTimeout(timer); signal.removeEventListener('abort', aborted); reject(signal.reason); };
    signal.addEventListener('abort', aborted, { once: true });
    if (signal.aborted) aborted();
  });
}
const secretsDefault: TvSecrets = { get: getSecretAsync, set: setSecretAsync };
const keyId = (mac: string) => `home.tv.key.${mac.replaceAll(':', '')}`;
const normalizeMac = (mac: string): string => {
  if (!/^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/iu.test(mac)) throw new Error('Invalid television network number.');
  return mac.toLowerCase();
};
const safeAddress = (address: string): boolean => {
  const parts = address.split('.');
  return parts.length === 4 && parts.every((x) => /^(0|[1-9]\d{0,2})$/u.test(x) && Number(x) <= 255);
};
async function readList(secrets: TvSecrets): Promise<Television[]> {
  const raw = await secrets.get(LIST);
  if (raw === undefined) return [];
  try {
    const rows: unknown = JSON.parse(raw);
    if (Array.isArray(rows) && rows.every((row: Television) => row && typeof row.name === 'string' && !!row.name.trim() && typeof row.address === 'string' && safeAddress(row.address) && typeof row.mac === 'string' && normalizeMac(row.mac) === row.mac && (row.brand === 'lg' || row.brand === 'samsung'))) return rows;
  } catch { /* malformed data is not an empty list */ }
  throw new Error('The saved television list is invalid.');
}

/** Save a television only after the television itself has approved the pairing. */
export async function addTelevision(name: string, address: string, deps: TvDependencies): Promise<Television> {
  if (!name.trim() || /[\x00-\x1f\x7f]/u.test(name) || !safeAddress(address)) throw new Error('Invalid television name or address.');
  let pair: Awaited<ReturnType<TvOutside['pair']>>;
  try { pair = await deps.outside.pair(address); }
  catch { throw new Error('Television pairing failed.'); }
  if (!pair.approved) throw new Error('Television pairing was not approved.');
  const mac = normalizeMac(pair.mac);
  if ((pair.brand !== 'lg' && pair.brand !== 'samsung') || typeof pair.key !== 'string' || !pair.key || name.includes(pair.key)) throw new Error('Invalid television pairing response.');
  const secrets = deps.secrets ?? secretsDefault;
  const list = await readList(secrets);
  if (list.some((tv) => tv.mac === mac || tv.name === name)) throw new Error('Television is already registered.');
  const tv: Television = { name, address, mac, brand: pair.brand };
  await secrets.set(keyId(mac), pair.key);
  await secrets.set(LIST, JSON.stringify([...list, tv]));
  return tv;
}

/** Wake all televisions together; an individual failure never cancels another. */
export async function turnOnTelevisions(deps: TvDependencies): Promise<TvResult[]> {
  const secrets = deps.secrets ?? secretsDefault;
  const list = await readList(secrets);
  return Promise.all(list.map(async (tv): Promise<TvResult> => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(new Error('deadline')); }, deps.deadlineMs ?? DEADLINE); // wait-reason: name an unresponsive television after its wake deadline
    });
    try {
      await Promise.race([(async () => {
        const key = await secrets.get(keyId(tv.mac));
        controller.signal.throwIfAborted();
        if (!key) throw new Error('Missing television key.');
        for (;;) {
          try {
            await deps.outside.wake(tv.mac, controller.signal);
            controller.signal.throwIfAborted();
            const address = await deps.outside.find(tv.mac, controller.signal) ?? tv.address;
            controller.signal.throwIfAborted();
            if (!safeAddress(address)) throw new Error('Invalid discovered television address.');
            const target = { ...tv, address };
            await deps.outside.open(target, key, controller.signal);
            controller.signal.throwIfAborted();
            await deps.outside.atDoor(target, controller.signal);
            controller.signal.throwIfAborted();
            return;
          } catch (error) {
            if (controller.signal.aborted) throw error;
            await pause(deps.retryMs ?? RETRY, controller.signal);
          }
        }
      })(), timeout]);
      return { name: tv.name, status: 'on' };
    } catch { return { name: tv.name, status: 'unavailable' }; }
    finally { if (timer) clearTimeout(timer); controller.abort(); }
  }));
}
