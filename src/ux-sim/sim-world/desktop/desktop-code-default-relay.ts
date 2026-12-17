import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { parse } from 'yaml';
import { firstRunCodeRedeem, registerCodeIpc } from '../../../../apps/desktop/src/credit-redeem/code-default-relay.js';
import { registerAiConnectCommand } from '../../../cli/ai-connect-cli.js';
import { registerGrantCommands } from '../../../kit/compute-grant/cli.js';
import { COMPUTE_GRANT_POLICY_PATH, loadGrantPolicy, missingManagementKeyMessage } from '../../../kit/compute-grant/policy.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const code = 'ELN-ABCD-EFGH';
const hosted = 'https://grant.elanous.ai';
const linked = 'https://shared.test';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-CODE-DEFAULT-RELAY',
  title: 'Bare codes use the policy relay across Desktop and CLI',
  async run(ctx) {
    const hits: string[] = [];
    const badge = { from: 'Sim Class', jobs: ['text-to-3d'], left: '$1.00', until: '2099-01-01T00:00:00Z' };
    const relay = async (url: string, init?: RequestInit) => {
      hits.push(`${init?.method} ${url}`);
      if (JSON.parse(String(init?.body)).code !== code) {
        return Response.json({ error: { code: 'unknown-code', message: 'This code is not valid.' } }, { status: 404 });
      }
      if (url.endsWith('/preview')) return Response.json({ offer: { ...badge, perSeat: '$1.00' } });
      return Response.json({ seat: 's1', grant: 'g1', token: 'fake', badge, benefit: { kind: 'credits', name: badge.from, until: badge.until } });
    };
    function check(device: string, base: string) {
      const requests = hits.splice(0);
      ctx.recorder.event('grant.requests', { device, requests });
      assert.deepEqual(requests, [`POST ${base}/v1/grant/preview`, `POST ${base}/v1/grant/redeem`], device);
    }
    const options = (device: string) => (address: string | null) => ({
      userDataDir: join(ctx.universeRoot, device), install: 'install-0000', relay: address, locale: 'en' as const, fetch: relay,
      ctx: { codex: { home: join(ctx.universeRoot, device), platform: 'win32' as const, env: {}, protect: () => undefined } },
    });
    const original = { fetch: globalThis.fetch, exit: process.exit, state: process.env.ELANOUS_STATE_DIR };
    try {
      assert.equal(parse(readFileSync(COMPUTE_GRANT_POLICY_PATH, 'utf8')).redeem.default_relay, hosted);
      const policy = loadGrantPolicy();
      for (const provider of ['openrouter', 'openrouter-relay']) {
        const secret = policy.llmKeys[provider]!.managementSecret;
        assert.equal(secret, 'OPENROUTER_PROVISIONING_KEY');
        const message = missingManagementKeyMessage(secret, provider);
        assert.deepEqual(message.match(/eln [^—]+/g)?.map(s => s.trim()), ['eln secret set OPENROUTER_PROVISIONING_KEY']);
      }
      assert.ok((await firstRunCodeRedeem(options('first'))(code)).ok);
      check('first-run', hosted);
      const missing = await firstRunCodeRedeem(options('missing'), null)(code);
      assert.equal(!missing.ok && missing.message, 'Open the shared link, or add the relay address.');
      assert.deepEqual(hits, []);
      const unknown = await firstRunCodeRedeem(options('unknown'))('ELN-ZZZZ-ZZZZ');
      assert.equal(!unknown.ok && unknown.message, 'This code is not valid.');
      assert.deepEqual(hits.splice(0), [`POST ${hosted}/v1/grant/preview`]);

      for (const [device, input, address, expected] of [
        ['settings', code, null, hosted], ['pasted', `${linked}/g/${code}`, null, linked], ['deep', code, linked, linked],
      ] as const) {
        const handlers = new Map<string, (...args: unknown[]) => unknown>();
        registerCodeIpc({ optionsFor: options(device), owns: id => id === 7, fetch: relay,
          ipcMain: { handle: (name, fn) => handlers.set(name, (...args) => fn({ sender: { id: 7 } }, ...args)) } });
        for (const name of ['elanous:grant:preview', 'elanous:grant:accept']) {
          const result = await handlers.get(name)!(input, address) as { ok: boolean };
          assert.ok(result.ok, name);
        }
        check(device, expected);
      }

      // The registered commands use global fetch and device state. Give each a fresh seat file.
      globalThis.fetch = relay as typeof fetch;
      process.env.ELANOUS_STATE_DIR = join(ctx.universeRoot, 'ai');
      const program = new Command().exitOverride();
      registerAiConnectCommand(program, { out: () => {}, setExitCode: status => assert.equal(status, 0),
        detect: () => ({ home: ctx.universeRoot, platform: 'linux', env: {}, exists: () => false,
          loginState: async () => 'not-installed', vaultIds: async () => [], totalMemoryGb: () => 16, codeSeats: () => [] }) });
      await program.parseAsync(['node', 'eln', 'ai', 'code', code]);
      check('ai code', hosted);

      process.env.ELANOUS_STATE_DIR = join(ctx.universeRoot, 'grant');
      registerGrantCommands(program);
      const exited = new Error('grant exit');
      process.exit = (status): never => { assert.equal(status, 0); throw exited; };
      await assert.rejects(program.parseAsync(['node', 'eln', 'grant', 'redeem', code, '--yes']), e => e === exited);
      check('grant redeem', hosted);
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error));
    } finally {
      globalThis.fetch = original.fetch;
      process.exit = original.exit;
      if (original.state === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = original.state;
    }
  },
}];
