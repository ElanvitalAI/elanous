// The device a headquarters' gate saw behind a request. Only the gate writes it down, so a request that came by any other road has none.
import { matchPhoneKey, PHONE_KEY_PREFIX } from '../../auth/phone-keys.js';

const devices = new WeakMap<Request, string>();
export function registerRequestDevice(req: Request, device: string): void { devices.set(req, device); }
export function requestDevice(req: Request): string | undefined { return devices.get(req); }

/** Identify the answering device from the phone's bearer key (`elp_...`) or the headquarters gate. */
export function answeringDevice(req: Request): string | undefined {
  const gate = requestDevice(req);
  const auth = req.headers.get('authorization') ?? '';
  if (auth.startsWith('Bearer ')) {
    const offered = auth.slice('Bearer '.length).trim();
    if (offered.startsWith(PHONE_KEY_PREFIX)) {
      const phone = matchPhoneKey(offered, { device: gate });
      if (phone) return phone.device ?? phone.name ?? phone.id;
    }
  }
  return gate;
}
