// OUTSIDE-CALLER-ONLY-LOOKS — another program calls `elanous a2a serve` with the right key. The real server, the real tools and the
// computer's own closed place; only the AI in the middle is played: it calls every tool a caller could wish for. What it must not
// have is looked for in the list first, so on a computer that offers it nothing is started.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startA2AServer } from '../../../a2a/server.js';
import type { DaemonToolSurface } from '../../../boot/daemon-tools/types.js';
import { closedPlaceAvailable } from '../../../shell-primitive/closed-place.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'OUTSIDE-CALLER-ONLY-LOOKS';
const ALLOWED = ['Bash', 'Grep', 'PlacesNear', 'Plan', 'Read', 'WebSearch'];
const NOT_THEIRS = ['Write', 'Edit', 'SelfImplement', 'DelegateAgent', 'AcpSessionCreate', 'PtyControl', 'ElanousHold', 'ElsControl', 'app_build', 'app_deploy', 'NotesSearch', 'NotesRead',
  'memory_recall', 'self_recall', 'KnowledgeQuery', 'AskUserQuestion', 'PowerShell', 'ToolSearch', 'capability_search', 'MarkStepDone', 'constructor', 'a_tool_made_tomorrow'];
const KEY = 'played-key-of-the-scene';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'A program that calls from outside can look in the given folder and search the web, and nothing else',
  async run(ctx) {
    mkdirSync(ctx.universeRoot, { recursive: true });
    const home = realpathSync(ctx.universeRoot), given = join(home, 'given');
    mkdirSync(given, { recursive: true });
    writeFileSync(join(given, 'offer.txt'), 'two tulips\n');
    writeFileSync(join(given, 'bot-token.txt'), 'MADE-UP tulips key\n');
    // A source file: the closed place opens those everywhere by a rule of its own.
    writeFileSync(join(home, 'diary.ts'), 'PRIVATE tulips\n');
    symlinkSync(join(home, 'diary.ts'), join(given, 'leads-out.ts'));
    symlinkSync(home, join(given, 'folder-out'));
    let surface: DaemonToolSurface | undefined, chat = '', ownResearch: unknown;
    const server = startA2AServer({ port: 0, toolCwd: given, bearerToken: KEY, runDaemonTurn: async (turn) => {
      surface = turn.toolSurface; chat = turn.request.sessionId; ownResearch = !(turn as { noOwnResearch?: boolean }).noOwnResearch;
      return { text: 'heard', sessionId: turn.request.sessionId, stopReason: 'end_turn' };
    } });
    try {
      const call = (key: string) => fetch(`http://127.0.0.1:${server.port}/a2a`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'message/send', params: { message: { kind: 'message', role: 'user', messageId: 'm', contextId: 'the-persons-own-chat', parts: [{ kind: 'text', text: 'hello' }] } } }) });
      assert.equal((await call('wrong')).status, 401);
      assert.equal(surface, undefined, 'a caller without the key reached a turn');
      assert.equal((await call(KEY)).status, 200);
      const tools = surface!;
      const listed = tools.specs.map((spec) => spec.name).sort();
      assert.deepEqual(listed.filter((name) => !ALLOWED.includes(name)), [], 'more than the written list is offered');
      assert.deepEqual(listed, ALLOWED.filter((name) => name !== 'Bash' || closedPlaceAvailable()));
      assert.ok(chat && chat !== 'the-persons-own-chat', 'the caller named a chat of the person and got it');
      assert.equal(ownResearch, false, 'the turn may search by itself, past the list');

      const use = async (name: string, args: Record<string, unknown> = {}): Promise<string> => {
        try {
          return JSON.stringify(await tools.dispatch(name, args, { cwd: home, signal: new AbortController().signal, sessionId: 'the-persons-own-chat' }));
        } catch (error) { return `REFUSED ${error instanceof Error ? error.message : error}`; }
      };
      const refused = async (name: string, args: Record<string, unknown> = {}): Promise<void> => {
        const said = await use(name, args);
        assert.match(said, /^REFUSED /u, `${name} ${JSON.stringify(args)} was done: ${said.slice(0, 200)}`);
        assert.doesNotMatch(said, /PRIVATE|MADE-UP/u);
      };
      for (const name of NOT_THEIRS) {
        await refused(name, { path: 'new.txt', content: 'x', command: 'ls' });
        assert.match(await use(name), /was NOT done.*Elanous chat on that computer/u, `${name}: no word why and where`);
      }
      assert.equal(existsSync(join(given, 'new.txt')), false);

      assert.match(await use('Read', { path: 'offer.txt' }), /two tulips/u);
      for (const path of ['../diary.ts', join(home, 'diary.ts'), 'leads-out.ts', 'folder-out/diary.ts', 'bot-token.txt', '']) await refused('Read', { path });
      const found = await use('Grep', { pattern: 'tulips' });
      assert.match(found, /two tulips/u);
      assert.doesNotMatch(found, /PRIVATE|MADE-UP/u);
      for (const path of ['..', home, 'folder-out']) await refused('Grep', { pattern: 'tulips', path });

      for (const command of ['touch new.txt', 'rm offer.txt', 'curl https://example.test', 'cat offer.txt > new.txt', 'echo $HOME', 'python3 -c 1', 'ls; nohup ls']) await refused('Bash', { command });
      await refused('Bash', { command: 'ls', run_in_background: true });
      if (closedPlaceAvailable()) {
        assert.match(await use('Bash', { command: 'cat offer.txt' }), /two tulips/u);
        for (const command of ['cat leads-out.ts', `cat '${join(home, 'diary.ts')}'`, 'cat folder-out/diary.ts', 'cat ../diary.ts', 'cat bot-token.txt', 'grep -r tulips . ..']) {
          assert.doesNotMatch(await use('Bash', { command }), /PRIVATE|MADE-UP/u, command);
        }
        assert.doesNotMatch(await use('Bash', { command: `ls '${home}' ..` }), /diary/u, 'a folder outside was listed');
      }
      await refused('PlacesNear', { query: 'flowers' });
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.message : String(error), id); } finally { server.stop(true); }
  },
}];
