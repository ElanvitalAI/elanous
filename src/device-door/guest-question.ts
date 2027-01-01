// Guest-day questions with no device request are private to non-shared devices.
import type { Device } from './device-list.js';
import type { RawAsk } from './what-it-sees.js';

export function guestQuestionVisible(ask: RawAsk, device: Pick<Device, 'shared'>): boolean {
  return !(ask.ownerOnGuestDay && device.shared);
}
