// OVERWRITING-NEEDS-THE-FINGER — what replaces or empties a file with something in it, asked on a phone. The real listener, key file, chat server, tools and disk.
// Made up: the files, the secure chip of the phone, and what the AI wants to run.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makePhoneInvite } from '../../../auth/phone-keys.js';
import { PHONE_CLAIM_PATH } from '../../../nexus/api/phone-claim.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { fingerPhone } from './finger-phone.js';
import { chat, chatWorld, until } from './PHONE-CHAT-YES-IS-REFUSED-HERE.js';

const id = 'OVERWRITING-NEEDS-THE-FINGER';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'A file with something in it is replaced or emptied from a phone only with the finger; adding to it and filling an empty one are not',
  async run(ctx) {
    const root = ctx.universeRoot, state = join(root, 'state'), home = join(root, 'home'), before = process.env.HOME, w = await chatWorld(state, home), open: { close(): void }[] = [];
    const at = (file: string) => join(home, file), read = (file: string) => existsSync(at(file)) ? readFileSync(at(file), 'utf8') : 'GONE';
    const fresh = () => { mkdirSync(at('box'), { recursive: true }); for (const file of ['full.txt', 'other.txt', 'box/other.txt']) writeFileSync(at(file), `kept ${file}`); writeFileSync(at('empty.txt'), ''); };
    try {
      process.env.HOME = home; fresh();
      const finger = fingerPhone(), claimed = await fetch(w.own + PHONE_CLAIM_PATH, { method: 'POST', body: JSON.stringify({ device: 'iPhone', code: makePhoneInvite({ dir: state }).code, finger: finger.given }) });
      const phone = await chat(w.own, (await claimed.json() as { token: string }).token); open.push(phone);
      const turn = async (tool: string, args: object) => {
        const { sessionId } = await phone.call('session/new', { cwd: home, mcpServers: [] }) as { sessionId: string }; w.nextCall(tool, args); const from = phone.asks.length;
        const done = phone.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'go' }], _meta: { elanous: { chatWidgets: true } } }); void done.catch(() => undefined);
        return { done, ask: (n: number) => until(() => phone.asks[from + n], `question ${n + 1}: ${JSON.stringify(args)}`) };
      };
      const sh = (command: string): [string, object] => ['Bash', { command }];
      const needs: [string, object][] = [sh('echo new > full.txt'), sh(`cp other.txt ${at('full.txt')}`), sh('mv other.txt full.txt'), sh('cp other.txt box'), sh(': > full.txt'), sh('truncate -s 1 full.txt'), sh('echo new | tee full.txt'),
        sh('cd box && echo new > other.txt'), sh('F=full.txt; echo new > "$F"'), sh(`python3 -c 'open("full.txt","w").write("new")'`), sh(`python3 -c 'import sys; open(sys.argv[1],"w").write("new")' full.txt`), sh(`sh -c 'echo new > full.txt'`),
        ['Write', { file_path: at('full.txt'), content: 'new' }], ['Write', { file_path: at('full.txt'), content: '' }]];
      for (const [tool, args] of needs) {
        const what = JSON.stringify(args), t = await turn(tool, args), first = await t.ask(0);
        assert.equal(first.needsFinger, true, `the finger is needed: ${what}`);
        phone.say(first, 'allow_once'); const again = await t.ask(1); assert.ok(again.finger, `a press alone is asked again: ${what}`);
        phone.say(again, 'reject_once'); await t.done;
        for (const file of ['full.txt', 'other.txt', 'box/other.txt']) assert.equal(read(file), `kept ${file}`, `unchanged: ${what}`);
      }
      const free: [string, object][] = [sh('echo more >> full.txt'), sh('echo more | tee -a full.txt'), sh('echo first > empty.txt'), sh('cp full.txt empty.txt'), ['Write', { file_path: at('empty.txt'), content: 'first' }], ['Edit', { file_path: at('full.txt'), old_string: 'kept', new_string: 'held' }]];
      for (const [tool, args] of free) {
        const what = JSON.stringify(args), t = await turn(tool, args), first = await t.ask(0);
        assert.equal(first.needsFinger, false, `no finger: ${what}`); phone.say(first, 'reject_once'); await t.done; assert.equal(read('full.txt'), 'kept full.txt', `unchanged: ${what}`);
      }
      // The signed yes does it, and a plain yes is enough where nothing is lost.
      const yes = await turn(...sh('echo new > full.txt')); phone.say(await yes.ask(0), 'allow_once'); const sign = (await yes.ask(1)).finger!; phone.say(await yes.ask(1), 'allow_once', finger.yes(sign)); await yes.done; assert.equal(read('full.txt'), 'new\n');
      const more = await turn(...sh('echo more >> full.txt')); phone.say(await more.ask(0), 'allow_once'); await more.done; assert.equal(read('full.txt'), 'new\nmore\n');
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error), id); }
    finally { if (before === undefined) delete process.env.HOME; else process.env.HOME = before; for (const one of open) one.close(); await w.stop(); }
  },
}];
