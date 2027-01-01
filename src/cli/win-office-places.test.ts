import { expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { requestPlace } from '../land-graph/clone-places.js';
import { officePolicy, officePlacesWorld, type OfficeDeps } from '../land-graph/win-office.js';
import { registerWinOfficeCommands } from './win-office-cli.js';

test('win places prints recorded owner, size, time and queue', async () => {
  const root = mkdtempSync(join(tmpdir(), 'win-places-'));
  const path = join(root, 'places.json');
  const deps: OfficeDeps = {
    root, base: 'base', baseSnapshot: 'snapshot', policy: officePolicy(),
    run: () => ({ status: 0, stdout: 'pc running' }), freeGb: () => 4,
    lock: () => ({ unlock() {} }), prepare: async () => {}, register: () => {},
    places: { path, ownerAlive: () => true },
  };
  const world = officePlacesWorld(deps);
  const log = spyOn(console, 'log').mockImplementation(() => {});
  try {
    await requestPlace(path, { id: 'one', vm: 'pc', mb: 4096, owner: 42, since: 123, until: 456 }, 0, world);
    await requestPlace(path, { id: 'two', vm: 'other', mb: 4096, owner: 43, since: 124, until: 456 }, 0, world);
    const cli = new Command(); registerWinOfficeCommands(cli, async () => deps, undefined, undefined, path);
    await cli.parseAsync(['node', 'eln', 'win', 'places']);
    expect(log).toHaveBeenCalledTimes(1);
    const result = JSON.parse(String(log.mock.calls[0]![0]));
    expect(result.claims[0]).toMatchObject({ vm: 'pc', mb: 4096, owner: 42, since: 123 });
    expect(result.waiting[0]).toMatchObject({ vm: 'other', mb: 4096, owner: 43, since: 124 });
  } finally { log.mockRestore(); rmSync(root, { recursive: true, force: true }); }
});
