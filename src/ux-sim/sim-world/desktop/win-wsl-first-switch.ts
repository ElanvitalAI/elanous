// The first switch to WSL of a person who never opened Ubuntu. The service of each side has made its own app signing key at its
// first start (12-29, a clean Windows 11): that alone must not end the switch. An Ubuntu somebody used is left as it is, and the
// reason comes out as a word the app can say.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import windowsPolicy from '../../../../graphs/policies/desktop-win-native-fallback.yaml';
import { getElanousConfigDir } from '../../../elanous-config-dir.js';
import { seatsFile } from '../../../kit/compute-grant/client.js';
import { APP_AUTH_SIGNING_KEY_ID as KEY } from '../../../nexus/apps/app-auth-signing-key.js';
import { createFileBackend, readSecretsFileRaw } from '../../../nexus/config/secrets/file-backend.js';
import { secretsPath, userConfigPath } from '../../../nexus/config/paths.js';
import { readUserConfig, writeUserConfig } from '../../../nexus/config/user-config.js';
import { authStorePath } from '../../../oauth/store.js';
import { ProjectStore } from '../../../project/project-store.js';
import type { SimWorldScenario } from '../types.js';
import { runUpgrade } from './win-wsl-upgrade-path.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-WSL-FIRST-SWITCH',
  title: 'Two self-made signing keys do not stop the first switch; a used Ubuntu does, with its reason',
  async run(ctx) {
    const made = { windows: randomUUID(), ubuntu: randomUUID(), typed: randomUUID() };
    let checks = 0;
    const outcome = await runUpgrade(ctx, undefined, async ({ execute, selectSide, lines, mode, stateDir }) => {
      const ubuntu = async (id: string, value: string | null) => {
        selectSide('wsl');
        if (value === null) await createFileBackend().delete(id); else await createFileBackend().set(id, value);
        selectSide('windows');
      };
      await ubuntu(KEY, made.ubuntu);
      selectSide('wsl');
      writeUserConfig({ version: 1, global: {}, tabs: {} }); // the kit writes one: no sign of a person
      selectSide('windows');
      const vaultFile = secretsPath(), untouched = readFileSync(vaultFile);
      await createFileBackend().set(KEY, made.windows);
      const windowsBefore = readSecretsFileRaw().secrets;

      // Somebody signed in there: nothing is touched.
      selectSide('wsl');
      const signIn = authStorePath();
      writeFileSync(signIn, JSON.stringify({ version: 1, providers: { someone: { type: 'oauth' } } }));
      selectSide('windows');
      assert.equal(await execute('--wsl'), 1);
      assert.match(lines.at(-1)!, /Ubuntu was already used/);
      assert.equal(mode(), 'native');
      selectSide('wsl');
      assert.ok(readSecretsFileRaw().secrets[KEY] === made.ubuntu);
      writeFileSync(signIn, JSON.stringify({ version: 1, providers: {} }));
      selectSide('windows');
      checks++;

      // A key the person typed there, with another value: refused by its name.
      await ubuntu('EXA_API_KEY', made.typed);
      assert.equal(await execute('--wsl'), 1);
      assert.match(lines.at(-1)!, /other values for these keys: EXA_API_KEY\./);
      assert.equal(mode(), 'native');
      await ubuntu('EXA_API_KEY', null);
      checks++;

      // A key only Ubuntu has: a person put it in.
      await ubuntu('ONLY_THERE', made.typed);
      assert.equal(await execute('--wsl'), 1);
      assert.match(lines.at(-1)!, /Ubuntu was already used/);
      await ubuntu('ONLY_THERE', null);
      checks++;

      // Nobody used it: Windows' key goes over and the other one is kept beside it.
      assert.equal(await execute('--wsl'), 0);
      assert.equal(mode(), 'wsl');
      selectSide('wsl');
      const after = readSecretsFileRaw().secrets;
      assert.ok(after[KEY] === made.windows);
      const kept = Object.keys(after).filter(id => id.startsWith(`${KEY}.wsl-prev-`));
      assert.ok(kept.length === 1 && after[kept[0]!] === made.ubuntu);
      selectSide('windows');
      assert.deepEqual(readSecretsFileRaw().secrets, windowsBefore);
      for (const value of Object.values(made)) assert.ok(lines.every(line => !line.includes(value)), 'a value was printed');
      assert.equal(await execute('--native'), 0);
      writeFileSync(vaultFile, untouched); // the world compares Windows' files with its start
      checks++;

      // A really new PC (12-30): Windows never wrote a settings file and has no seat and no project, only its own key.
      const state = () => [userConfigPath(), seatsFile(getElanousConfigDir()), join(getElanousConfigDir(), 'grant-seats.json'), new ProjectStore().dir, secretsPath()];
      selectSide('wsl');
      for (const path of state()) rmSync(path, { recursive: true, force: true });
      await createFileBackend().set(KEY, made.ubuntu);
      writeFileSync(userConfigPath(), JSON.stringify({ llm: { fromKit: true } }));
      selectSide('windows');
      const aside = state().filter(existsSync);
      for (const path of aside) renameSync(path, `${path}.aside`);
      rmSync(join(stateDir, windowsPolicy.windows.upgrade.saved_marker), { force: true }); // never switched before
      await createFileBackend().set(KEY, made.windows);
      assert.ok(!existsSync(userConfigPath()));
      assert.equal(await execute('--wsl'), 0, lines.at(-1));
      assert.equal(mode(), 'wsl');
      assert.ok(!existsSync(userConfigPath()));
      selectSide('wsl');
      assert.ok(readSecretsFileRaw().secrets[KEY] === made.windows);
      assert.deepEqual((readUserConfig({ strict: true }) as { llm?: unknown }).llm, { fromKit: true });
      selectSide('windows');
      checks++;
      // Back, and over again: the second copy looks at the same empty side.
      assert.equal(await execute('--native'), 0);
      assert.equal(await execute('--wsl', true), 0, lines.at(-1));
      assert.equal(await execute('--native'), 0);
      for (const path of aside) { rmSync(path, { recursive: true, force: true }); renameSync(`${path}.aside`, path); }
      checks++;
    });
    ctx.recorder.event('windows.first-switch', { checks });
    return outcome;
  },
}];
