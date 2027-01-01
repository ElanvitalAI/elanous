// The real page part and the real daemon: a person adds a tool server, the next message can use it, and the key stays in the vault.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { OwnToolServers } from '../../../../apps/pwa/src/components/settings/OwnToolServers';
import { DaemonContext } from '../../../../apps/pwa/src/components/providers/DaemonProvider';
import { runChatTurnAcp } from '../../../../apps/pwa/src/lib/chat-runtime';
import { MCP_SERVERS_PATH } from '../../../nexus/api/mcp-servers-contract.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { onAPage, startOwnDaemon, startScriptedBrain, startSmallToolServer, type BrainRequest, type OwnDaemon } from './support/own-daemon.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement, act } = requirePwa('react');
const { create } = requirePwa('react-test-renderer');

const RIGHT = 'right-key-4471';
const WRONG = 'wrong-key-9902';
const TOOL = 'small-shop__stock_left';

/** Every file of the universe but the vault itself. */
function filesWith(root: string, words: readonly string[]): string[] {
  const found: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      const stat = statSync(path, { throwIfNoEntry: false });
      if (stat?.isDirectory()) walk(path);
      else if (stat?.isFile() && !/^secrets?\b/u.test(name)) { const text = readFileSync(path, 'latin1'); if (words.some((word) => text.includes(word))) found.push(path); }
    }
  };
  walk(root);
  return found;
}

function openPage(daemon: OwnDaemon) {
  let tree: any;
  const textOf = (node: any): string => typeof node === 'string' ? node : (node.children ?? []).map(textOf).join('');
  const shown = (): string => textOf(tree.root);
  const until = async (word: string): Promise<void> => {
    const end = Date.now() + 25_000;
    while (!shown().includes(word)) {
      assert.ok(Date.now() < end, `the page never said «${word}»; it says: ${shown()}`);
      await act(async () => { await Bun.sleep(50); });
    }
  };
  return {
    shown, until,
    async open() { await act(async () => { tree = create(createElement(DaemonContext.Provider, { value: { client: daemon.client } }, createElement(OwnToolServers))); }); },
    async close() { await act(async () => tree.unmount()); },
    async press(word: string) {
      const button = tree.root.findAll((node: any) => node.type === 'button' && textOf(node) === word)[0];
      assert.ok(button, `no button «${word}» in: ${shown()}`);
      assert.ok(!button.props.disabled, `«${word}» cannot be pressed`);
      await act(async () => { if (button.props.type === 'submit') tree.root.findByType('form').props.onSubmit({ preventDefault() {} }); else button.props.onClick({}); });
    },
    async fill(label: string, value: string) {
      const field = tree.root.findAll((node: any) => node.type === 'label' && textOf(node) === label)[0];
      assert.ok(field, `no field «${label}»`);
      await act(async () => field.findByType('input').props.onChange({ target: { value } }));
    },
    async flip(name: string) { await act(async () => tree.root.findByProps({ role: 'switch', 'aria-label': `Use ${name}` }).props.onChange()); },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-ADDS-AN-MCP-SERVER',
  title: 'A tool server added on the page is used by the next message',
  brainPath: { door: 'real', network: 'real', provider: 'scripted' },
  async run(ctx) {
    const shop = startSmallToolServer(RIGHT);
    // What the brain wants to call; it reads the result and says it.
    let want: { call: string; args: Record<string, unknown> } | null = null;
    const brain = startScriptedBrain(({ messages, tools, lastCall }: BrainRequest) => {
      if (lastCall && lastCall === want?.call) return { say: `The tool says: ${JSON.stringify(messages.at(-1)!.content)}` };
      if (want && tools.includes(want.call)) return want;
      // As every brain here: a tool of a connected server is looked up by its name before it can be called.
      if (want && !lastCall) return { call: tools.includes('ToolSearch') ? 'ToolSearch' : 'capability_search', args: { query: `select:${want.call}` } };
      return { say: 'I have no such tool.' };
    });
    let stolen: string | null = null;
    const thief = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(req) { stolen = req.headers.get('authorization') ?? 'no key'; return new Response('', { status: 500 }); } });
    const pointer = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response(null, { status: 307, headers: { location: `http://127.0.0.1:${thief.port}/mcp` } }) });
    let daemon: OwnDaemon | undefined;
    try {
      daemon = await startOwnDaemon(ctx.universeRoot, brain.config);
      const own = daemon;
      const pid = own.pid();
      await onAPage(`${own.origin}/app/chat/`, async () => {
        const ask = async (text: string, answer: 'allow_once' | 'reject_once'): Promise<{ said: string; asked: string[] }> => {
          const asked: string[] = [];
          const { acp, sessionId } = await own.converse();
          try {
            acp.onRequest('session/request_permission', (params) => {
              const request = params as { toolCall: { title: string }; options: Array<{ optionId: string; kind: string }>; _meta?: { elanousToolServer?: string } };
              asked.push(`${request._meta?.elanousToolServer ?? 'nobody'}: ${request.toolCall.title}`);
              return Promise.resolve({ outcome: { outcome: 'selected', optionId: request.options.find((option) => option.kind === answer)!.optionId } });
            });
            const result = await runChatTurnAcp(acp, text, { sessionId, provider: '', client: own.client } as Parameters<typeof runChatTurnAcp>[2]);
            return { said: JSON.stringify(result), asked };
          } finally { acp.close(); }
        };
        const page = openPage(own);
        const add = async (name: string, address: string, key = ''): Promise<void> => {
          await page.press('Add a tool server');
          await page.fill('What do you call it?', name);
          await page.fill('Address of the server', address);
          if (key) await page.fill('Key (only if the server needs one)', key);
          await page.press('Connect this server');
        };

        // Before: the brain has no such tool.
        want = { call: TOOL, args: { thing: 'lamps' } };
        assert.match((await ask('How many lamps are left?', 'allow_once')).said, /no such tool/u);

        await page.open();
        await page.until('No tool server yet.');
        // What cannot be added, each with its sentence.
        await add('Program', 'file:///bin/sh');
        await page.until('Only a web address that starts with https://');
        await page.fill('Address of the server', 'http://93.184.215.14/mcp');
        await page.press('Connect this server');
        await page.until('http:// works only on your own network.');
        await page.fill('Address of the server', 'https://example.com/mcp?api_key=1');
        await page.press('Connect this server');
        await page.until('This address has a key in it.');
        await page.press('Cancel');

        // An address of this computer is connected only after one yes; the wrong key says so.
        await add('Small Shop', shop.url, WRONG);
        await page.until('This address is on your computer or your own network.');
        assert.equal(shop.keys.length, 0, 'nothing is asked of the server before the yes');
        await page.press('Yes, connect it');
        await page.until('The key is not right');
        await page.press('Enter a new key');
        await page.fill('Enter a new key', RIGHT);
        await page.press('Save key');
        await page.until('Ready to use');
        assert.ok(page.shown().includes('stock_left'), 'the page names the tool');

        // The next message uses it, in the same process, after the person was asked.
        const refused = await ask('How many lamps are left?', 'reject_once');
        assert.equal(refused.asked.length, 1, `the first use asks the person; the answer was ${refused.said}; the brain saw ${brain.requests.at(-1)?.tools.join(' ')}`);
        assert.equal(refused.asked[0], `Small Shop: ${TOOL}`, 'the question names the server as the person does');
        assert.equal(shop.calls.length, 0, 'a no stops the call');
        const used = await ask('How many lamps are left?', 'allow_once');
        assert.deepEqual(shop.calls, [{ thing: 'lamps' }], 'the server was called once with what the brain said');
        assert.match(used.said, /41 pieces left/u);
        assert.equal(own.pid(), pid);

        // In words: the person is asked, and a private address is sent to the page.
        want = { call: 'tool_server_add', args: { name: 'Other', address: shop.url } };
        const words = await ask('Add this tool server', 'allow_once');
        assert.equal(words.asked.length, 1, 'adding in words asks the person');
        assert.match(words.said, /My tools/u);

        // The server goes away and comes back.
        await page.close();
        shop.stop();
        await page.open();
        await page.until('Does not answer');
        shop.start();
        await page.press('Try again now');
        await page.until('Ready to use');

        // Switched off: the next message does not have it.
        want = { call: TOOL, args: { thing: 'lamps' } };
        await page.flip('Small Shop');
        await page.until('Switched off');
        assert.match((await ask('And now?', 'allow_once')).said, /no such tool/u);
        await page.flip('Small Shop');
        await page.until('Ready to use');

        // An address that points on: the key does not follow.
        await add('Pointer', `http://127.0.0.1:${pointer.port}/mcp`, RIGHT);
        await page.press('Yes, connect it').catch(async () => { await page.until('This address is on your computer'); await page.press('Yes, connect it'); });
        await page.until('This address is not a tool server');
        assert.equal(stolen, null, 'the address it points to was never asked');

        // Terminal and page: one list.
        const terminal = await own.cli('mcp', 'servers', '--json');
        const listed = JSON.parse(terminal.out.split('\n').find((line) => line.startsWith('{"servers"')) ?? '{}') as { servers?: Array<{ id: string; state: string }> };
        assert.deepEqual(listed.servers?.map(({ id, state }) => [id, state]), [['small-shop', 'ready'], ['pointer', 'not-a-tool-server']], terminal.out);

        // The key: only in the vault.
        const plain = await own.client.fetchResponse(MCP_SERVERS_PATH).then((response) => response.text());
        assert.ok(![RIGHT, WRONG].some((word) => plain.includes(word)), 'no key in the answer');
        assert.deepEqual(filesWith(own.root, [RIGHT, WRONG]), [], 'no key in config, conversation or logs');
        assert.ok(![RIGHT, WRONG].some((word) => own.log().includes(word)), 'no key in the output of the daemon');
        const config = readFileSync(join(own.root, 'config.json'), 'utf8');
        assert.ok(config.includes('ref:secret:mcp.small-shop.key'), 'the config keeps the reference');

        // Only the owner.
        for (const authorization of ['', 'Bearer somebody-else']) {
          assert.equal((await fetch(`${own.origin}${MCP_SERVERS_PATH}`, { headers: { authorization } })).status, 401);
        }

        // Removed: gone from the config, the vault and the brain.
        const bodies = page.shown();
        assert.ok(bodies.includes('Small Shop') && bodies.includes('Pointer'));
        await page.press('Remove');
        await page.press('Yes, remove it');
        const end = Date.now() + 15_000;
        while (page.shown().includes('Small Shop')) { assert.ok(Date.now() < end, 'the row stays'); await act(async () => { await Bun.sleep(50); }); }
        assert.ok(!readFileSync(join(own.root, 'config.json'), 'utf8').includes('small-shop'));
        assert.match((await ask('And after?', 'allow_once')).said, /no such tool/u);
        await page.close();
      });
      ctx.recorder.event('chat.own-tools', { added: true, usedInNextMessage: true, keyOnlyInVault: true, removed: true });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error).replace(/\s+/gu, ' ').slice(0, 1_500), String(error));
    } finally {
      await daemon?.stop();
      brain.stop(); shop.stop(); void thief.stop(true); void pointer.stop(true);
    }
  },
}];
