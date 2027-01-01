// SETTINGS-REPAIRED-AT-THE-START — after a hard switch-off the start of the service puts the settings right; the stop of the bots answers again, as it was set.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readBotsStopped, writeBotsStopped } from '../../../bots/stop-config.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { userConfigPath } from '../../../nexus/config/paths.js';
import { handleSettingsHealth, repairSettingsAtStart, type SettingsHealth } from '../../../nexus/config/settings-repair.js';
import { keptPathOf } from '../../../storage/kept-file.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'SETTINGS-REPAIRED-AT-THE-START';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'The service repairs unreadable settings at its start: broken copy beside, bots as they were set, and with nothing to repair from it touches nothing',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'start'), before = getElanousConfigDirOverride();
    const health = async (): Promise<SettingsHealth> => await handleSettingsHealth().json() as SettingsHealth;
    const beside = (): string[] => readdirSync(dir).filter((file) => file.includes('.unreadable-'));
    try {
      setElanousConfigDir(dir);
      const path = userConfigPath();
      assert.equal(repairSettingsAtStart(), null); assert.ok(!existsSync(dir), 'a first start makes nothing');
      mkdirSync(dir, { recursive: true });

      for (const stopped of [true, false]) {
        writeBotsStopped(stopped);
        const good = readFileSync(path, 'utf8'); assert.equal(repairSettingsAtStart(), null); assert.equal(readFileSync(path, 'utf8'), good, 'whole settings are left alone');
        const zeros = Buffer.alloc(statSync(path).size); writeFileSync(path, zeros);
        assert.throws(() => readBotsStopped(), 'the file itself cannot answer');
        assert.equal(repairSettingsAtStart(), 'repaired');
        assert.equal(readBotsStopped(), stopped, 'the kept text says it'); assert.equal(readFileSync(path, 'utf8'), good);
        assert.ok(beside().some((file) => readFileSync(join(dir, file)).equals(zeros)), 'the broken file stays beside');
        const said = await health(); assert.equal(said.unreadable, false); assert.ok(said.brokenAt, 'the settings page can say it');
        assert.equal(repairSettingsAtStart(), null, 'once');
      }

      // Two weeks later the copy and the note are gone with a start, without any save.
      const long = new Date(Date.now() - 15 * 24 * 60 * 60_000); for (const file of beside()) utimesSync(join(dir, file), long, long);
      assert.equal(repairSettingsAtStart(), null); assert.deepEqual(beside(), []); assert.deepEqual(await health(), { unreadable: false, brokenAt: null });

      // An empty file has nothing to copy, and is said all the same.
      writeFileSync(path, ''); assert.equal(repairSettingsAtStart(), 'repaired'); assert.equal(readBotsStopped(), false); assert.ok((await health()).brokenAt);

      // Neither can be read: nothing is written, the bots stay shut, the page says it.
      writeFileSync(path, '{ "by hand" '); writeFileSync(keptPathOf(path), 'broken too');
      assert.equal(repairSettingsAtStart(), 'nothing-to-repair-from');
      assert.equal(readFileSync(path, 'utf8'), '{ "by hand" '); assert.throws(() => readBotsStopped()); assert.equal((await health()).unreadable, true);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error), id); } finally { if (before) setElanousConfigDir(before); else resetElanousConfigDir(); }
  },
}];
