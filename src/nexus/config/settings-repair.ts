// SETTINGS-REPAIRED-AT-THE-START — settings that a hard switch-off left unreadable are put right when the service starts, not at the next save.
//
// S: since #65246 unreadable settings are answered from the last saved text. C: a switch that stops something (the stop of the bots) is answered by the
// file itself only, so bots stayed shut until somebody saved a setting, and nobody was told why. A: the service repairs the file at its start, writes one
// line in the log, and the settings page says it as long as the copy of the broken file is there (two weeks).
import { debug } from '../../debug/log.js';
import { withFileLockSync } from '../../storage/file-lock.js';
import { dropOldAsides, jsonObject, lastSetAside, readKept, repairFromKept, type StartRepair } from '../../storage/kept-file.js';
import { jsonResponse } from '../api/json-response.js';
import { userConfigPath } from './paths.js';

/** Never stops the start: what cannot be repaired is read as before. */
export function repairSettingsAtStart(path: string = userConfigPath()): StartRepair {
  try {
    dropOldAsides(path);
    const read = readKept(path, jsonObject);
    if (read === 'missing' || (typeof read === 'object' && read.from === 'file')) return null; // a usual start takes no lock
    const what = withFileLockSync(`${path}.lock`, () => repairFromKept(path, jsonObject));
    if (what) debug.log('settings', what === 'repaired' ? 'repaired-at-start' : 'unreadable-at-start', { path }, { level: 'warn' });
    return what;
  } catch (error) {
    debug.log('settings', 'repair-failed', { path, error: String(error) }, { level: 'error' });
    return null;
  }
}

/** `unreadable`: now, with no earlier text to go back to. `brokenAt`: the last time a broken file was put aside. */
export interface SettingsHealth { readonly unreadable: boolean; readonly brokenAt: number | null }
export function settingsHealth(path: string = userConfigPath()): SettingsHealth {
  return { unreadable: readKept(path, jsonObject) === 'unreadable', brokenAt: lastSetAside(path) };
}

/** GET /v1/settings-health. Sign-in is checked by the dispatcher. */
export const handleSettingsHealth = (path?: string): Response => jsonResponse(settingsHealth(path));
