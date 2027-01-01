import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerHomeCommands } from '../../../cli/home-cli.js';
import { getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { hueBridgeAddress } from '../../../home/hue.js';
import { currentBackendId, getSecretAsync, useBackend } from '../../../nexus/config/secrets.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HUE-BRIDGE-JOINS-BY-ITS-BUTTON',
  title: 'A local Hue bridge pairs after its button is pressed',
  async run(ctx) {
    const output: string[] = [], print = console.log;
    const previousSource = getElanousConfigDirOverrideSource(), previousConfig = previousSource ? getElanousConfigDir() : undefined;
    const previousBackend = currentBackendId(), root = join(ctx.universeRoot, 'hue-pairing');
    const key = 'simulated-hue-key-84937';
    let now = 0, attempts = 0;
    const requests: string[] = [];
    try {
      setElanousConfigDir(root); useBackend('file');
      const reply = 'HTTP/1.1 200 OK\r\nhue-bridgeid: ABC\r\nLOCATION: http://192.168.1.2/description.xml\r\n';
      const discover = async () => { const address = hueBridgeAddress(reply, '192.168.1.2'); return address ? [address] : []; };
      const fakeFetch = async (url: string, init?: RequestInit): Promise<Response> => {
        const parsed = new URL(url), method = init?.method ?? 'GET';
        assert.equal(parsed.hostname, '192.168.1.2', 'only the local bridge is contacted');
        requests.push(`${method} ${parsed.pathname.replace(key, '<key>')}`);
        if (parsed.pathname === '/api/config') return Response.json({ bridgeid: '001788FFFE123456' });
        if (parsed.pathname === '/api' && method === 'POST') {
          attempts++;
          return Response.json(attempts < 3 ? [{ error: { type: 101 } }] : [{ success: { username: key } }]);
        }
        if (parsed.pathname === `/api/${key}` && method === 'GET') return Response.json({
          lights: { 1: { name: 'Desk' }, 2: { name: 'Window' }, 3: { name: 'Hall' } },
          sensors: { 1: { name: 'Motion', type: 'ZLLPresence' }, 2: { name: 'Wall', type: 'ZLLSwitch' } },
        });
        throw new Error('Unexpected local bridge request');
      };
      const program = new Command();
      registerHomeCommands(program, discover, { fetch: fakeFetch, now: () => now, sleep: async (ms) => { now += ms; } });
      console.log = (...args: unknown[]) => { output.push(args.join(' ')); };
      await program.parseAsync(['node', 'eln', 'home', 'hue']);
      assert.deepEqual(output, ['Hue bridge found at 192.168.1.2.'], `expected local bridge, observed ${JSON.stringify(output)}`);
      output.length = 0;
      await program.parseAsync(['node', 'eln', 'home', 'hue', 'add']);
      assert.deepEqual(output, ['Please press the button on the Hue bridge.', 'Lamp: Desk', 'Lamp: Window', 'Lamp: Hall', 'Sensor: Motion', 'Button: Wall'], 'expected prompt and named devices');
      assert.equal(attempts, 3, 'expected two refusals followed by the press');
      assert.equal(now, 2000, 'expected two retry waits');
      const stored = await getSecretAsync('home.hue.bridge');
      assert.ok(stored && JSON.parse(stored).key === key, 'expected pairing key in secret store');
      assert.ok(!output.join('\n').includes(key), 'expected no key in output');
      for (const filename of existsSync(root) ? readdirSync(root) : []) {
        if (filename === 'secrets.json') continue;
        const path = join(root, filename);
        try { assert.ok(!readFileSync(path, 'utf8').includes(key), `expected no key in ${filename}`); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EISDIR') throw error; }
      }
      assert.deepEqual(requests, ['GET /api/config', 'POST /api', 'POST /api', 'POST /api', 'GET /api/<key>'], 'expected only local reads and pairing requests');
      setElanousConfigDir(join(ctx.universeRoot, 'hue-timeout'));
      now = 0; output.length = 0; let timeoutCalls = 0;
      const timeoutProgram = new Command();
      registerHomeCommands(timeoutProgram, discover, { now: () => now, sleep: async (ms) => { now += ms; }, fetch: async (url) => {
        if (url.endsWith('/api/config')) return Response.json({ bridgeid: '001788FFFE123456' });
        timeoutCalls++; return Response.json([{ error: { type: 101 } }]);
      } });
      await assert.rejects(timeoutProgram.parseAsync(['node', 'eln', 'home', 'hue', 'add']), /timed out after one minute; no key was saved/);
      assert.equal(now, 60000, 'expected exactly one minute before timeout');
      assert.equal(timeoutCalls, 60, 'expected retries until expiry');
      assert.equal(await getSecretAsync('home.hue.bridge'), undefined, 'expected no key after timeout');
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.message : String(error)); }
    finally {
      console.log = print; useBackend(previousBackend);
      if (previousConfig && previousSource) setElanousConfigDir(previousConfig, previousSource); else resetElanousConfigDir();
    }
  },
}];
