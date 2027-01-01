// What Settings → 기기 and the door say to each other. Types and one path only: a page loads this file.
import type { DeviceKind, Right } from './wire.js';
import type { ScreenPlace } from './screen-place.js';
import type { DeviceCondition } from './condition.js';

export const HOUSE_DEVICES_PATH = '/v1/house-devices';
export type HouseState = 'on' | 'off' | 'not-offered' | 'no-network' | 'other-network' | 'cannot-open';
export interface WaitingDevice { readonly ref: string; readonly kind: DeviceKind; readonly name: string; readonly until: number }
export interface HouseDevice { readonly id: string; readonly name: string; readonly kind: DeviceKind; readonly may: readonly Right[]; readonly shared: boolean; readonly titles: boolean; readonly answers: boolean; readonly outside?: true; readonly lastSeen: string; readonly place?: ScreenPlace; readonly condition?: DeviceCondition }
/** The road through the relay. `not-here`: this Elanous has no relay line, or that relay takes no devices. `waiting`: allowed, and the line is away. */
export type OutsideState = 'not-offered' | 'not-here' | 'off' | 'waiting' | 'on';
export interface HouseDevicesAnswer { readonly guestDay?: boolean; /** The file that says whether guests are here cannot be relied on, so the day counts as one with guests. */ readonly guestsUnknown?: true; readonly outside: OutsideState; readonly state: HouseState; readonly address?: string; readonly port: number; readonly waiting: readonly WaitingDevice[]; readonly devices: readonly HouseDevice[]; /** How many devices this Elanous takes. */ readonly most?: number }
export interface DeviceWish { readonly name?: string; readonly may: readonly Right[]; readonly titles: boolean; readonly answers: boolean; readonly place?: ScreenPlace }
