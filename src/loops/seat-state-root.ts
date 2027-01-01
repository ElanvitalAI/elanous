// The folder of the seats' state. By itself, so that a short program that only wants this path does not load the whole trigger command (STEP-STARTS-LIGHT).
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_SEAT_STATE_SEGMENTS } from '../kit/resource-facts/defaults.js';

export function seatStateRoot(): string {
  return process.env.ELANOUS_SEAT_STATE ?? join(homedir(), ...DEFAULT_SEAT_STATE_SEGMENTS);
}
