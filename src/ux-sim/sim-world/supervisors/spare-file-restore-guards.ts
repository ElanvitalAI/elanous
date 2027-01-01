import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createDeviceList, doorKeys, rightsFor } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { makeSpareBackup, openSpareBackup, useSpareBackup } from '../../../device-door/spare.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPARE-FILE-RESTORE-GUARDS',
  title: 'Spare files are protected and unsafe restores are refused',
  async run(ctx) {
    const first = join(ctx.universeRoot, 'first');
    const second = join(ctx.universeRoot, 'second');
    mkdirSync(first, { recursive: true }); mkdirSync(second, { recursive: true });
    const keys = await doorKeys(first);
    const devices = createDeviceList(first, () => 1000);
    const device = devices.add('Screen', 'ipad', rightsFor('ipad'))!;
    const door = createDeviceDoor({ keys, devices, root: first, sources: {
      work: async () => [], asks: async () => [], start: async () => 'work', answer: async () => 'gone',
    } });
    try {
      const port = door.listen('127.0.0.1', 0);
      if ((await fetch(`http://127.0.0.1:${port}/device`)).status !== 404) return simWorldFailure('first computer did not answer');
      const path = join(ctx.universeRoot, 'backup.enc');
      await makeSpareBackup(first, first, path, 'long-test-passphrase', 1000);
      const sealed = readFileSync(path, 'utf8');
      if (sealed.includes(device.key)) return simWorldFailure('backup exposed a device key');
      try { await openSpareBackup(sealed, 'wrong-test-passphrase', 1000); return simWorldFailure('wrong word was accepted'); }
      catch (error) { if (!(error instanceof Error) || error.message !== 'Incorrect passphrase or damaged backup file.') return simWorldFailure('wrong-word refusal was unclear'); }
      try { await openSpareBackup(sealed, 'long-test-passphrase', 1000 + 7 * 86_400_000 + 1); return simWorldFailure('old backup was accepted'); }
      catch (error) { if (!(error instanceof Error) || error.message !== 'The backup is older than seven days or has an invalid date.') return simWorldFailure('old-backup refusal was unclear'); }
      try { await useSpareBackup(second, second, sealed, 'long-test-passphrase', 1000); }
      catch (error) {
        if (error instanceof Error && error.message === 'The first computer still answers.' && !existsSync(join(second, 'device-door-key.json')) && !existsSync(join(second, 'devices.json'))) return { ok: true };
        return simWorldFailure('first-computer refusal was unclear or wrote the key');
      }
      return simWorldFailure('first-computer guard not implemented', 'first-computer guard not implemented');
    } finally { door.close(); }
  },
}];
