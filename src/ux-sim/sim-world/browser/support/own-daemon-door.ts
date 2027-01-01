// Read first by own-daemon-main.ts: a scene may start its program with the door of the front page reading open or closed, whichever way it ships.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import policy from '../../../../../graphs/policies/desktop-browser-policy.js';

export const DOOR_FILE = 'scene-front-page-open';
const at = process.argv[2] ? join(process.argv[2], DOOR_FILE) : '';
if (at && existsSync(at)) (policy as unknown as { front_page: { open: boolean } }).front_page.open = readFileSync(at, 'utf8') === 'true';
