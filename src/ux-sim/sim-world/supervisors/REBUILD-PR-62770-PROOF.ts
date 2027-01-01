import assert from 'node:assert/strict';
import { join } from 'node:path';
import { getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { addHueBridge, hueBridgeAddress } from '../../../home/hue.js';
import { currentBackendId, getSecretAsync, useBackend } from '../../../nexus/config/secrets.js';
import { simWorldScenarios as original } from './hue-bridge-joins-by-its-button.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-62770-PROOF',
  title: 'Hue button pairing and discovery boundaries',
  async run(ctx) {
    const result = await original[0]!.run(ctx);
    if (!result.ok) return result;
    const source = getElanousConfigDirOverrideSource();
    const previous = source ? getElanousConfigDir() : undefined;
    const backend = currentBackendId();
    try {
      setElanousConfigDir(join(ctx.universeRoot, 'hue-boundaries'));
      useBackend('file');
      const reply = 'hue-bridgeid: ABC\r\nLOCATION: http://192.168.1.3/description.xml\r\n';
      assert.equal(hueBridgeAddress(reply, '192.168.1.2'), undefined, 'discovery must not trust a different host');
      let calls = 0;
      const fetcher = async () => { calls++; throw new Error('unexpected request'); };
      await assert.rejects(addHueBridge({ discover: async () => [], fetch: fetcher }), /No Hue bridge found/);
      await assert.rejects(addHueBridge({ discover: async () => ['192.168.1.2', '192.168.1.3'], fetch: fetcher }), /More than one Hue bridge/);
      assert.equal(calls, 0, 'ambiguous discovery must not contact a bridge');
      await assert.rejects(addHueBridge({ discover: async () => ['192.168.1.2'], print: () => {}, fetch: async (url) => url.endsWith('/api/config')
        ? Response.json({ bridgeid: '001788FFFE123456' }) : Response.json([{ success: { username: '../unsafe' } }]) }), /refused pairing/);
      assert.equal(await getSecretAsync('home.hue.bridge'), undefined, 'invalid key must not be saved');
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.message : String(error));
    } finally {
      useBackend(backend);
      if (previous && source) setElanousConfigDir(previous, source); else resetElanousConfigDir();
    }
  },
}];
