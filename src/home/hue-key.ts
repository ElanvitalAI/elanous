import { getSecretAsync, setSecretAsync } from '../nexus/config/secrets.js';

const HUE_SECRET = 'home.hue.bridge';
export interface HueCredential { bridgeId: string; address: string; key: string }

export async function readHueCredential(): Promise<HueCredential | undefined> {
  const raw = await getSecretAsync(HUE_SECRET);
  if (raw === undefined) return undefined;
  try {
    const row = JSON.parse(raw) as Partial<HueCredential>;
    if (typeof row.bridgeId === 'string' && /^[0-9a-f]{16}$/iu.test(row.bridgeId)
      && typeof row.address === 'string' && typeof row.key === 'string' && /^[a-zA-Z0-9-]+$/u.test(row.key)) return row as HueCredential;
  } catch { /* A damaged credential is not an absent credential. */ }
  throw new Error('The saved Hue bridge credential is invalid.');
}

export async function saveHueCredential(credential: HueCredential): Promise<void> {
  await setSecretAsync(HUE_SECRET, JSON.stringify(credential));
}
